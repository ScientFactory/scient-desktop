// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- The test fetches pinned public fixtures.
import * as NodeCrypto from "node:crypto";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, it } from "@effect/vitest";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import { assignSpeakers } from "../transcription/speakerAssignment.ts";
import { SPEAKER_MODEL_FILES, PYANNOTE_CLUSTER_THRESHOLD } from "./diarizer.ts";
import { loadNativeSpeakerFinder } from "./native.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";

// Two LibriSpeech readers (CC BY 4.0): speaker 1089, then 1221, then 1089 again.
const clips = {
  first: {
    url: "https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-en-2023-06-26/resolve/11a70a47ec5fd969c17b8d0818681d222a147781/test_wavs/0.wav",
    sha256: "6bc58a4efdf20daac252b6b1502632601a71efe0308f6757dc1eda34891a7e4f",
  },
  second: {
    url: "https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-en-2023-06-26/resolve/11a70a47ec5fd969c17b8d0818681d222a147781/test_wavs/1.wav",
    sha256: "5143a6ba93c4b274e2c4ac22deb75c2c48936c853f0519add1de828b6c79cc5a",
  },
};

async function samples({ url, sha256 }: { url: string; sha256: string }) {
  const wav = Buffer.from(
    await (await fetch(url, { signal: AbortSignal.timeout(60_000) })).bytes(),
  );
  expect(NodeCrypto.createHash("sha256").update(wav).digest("hex")).toBe(sha256);
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    if (wav.toString("ascii", offset, offset + 4) === "data")
      return Float32Array.from(
        { length: size / 2 },
        (_, index) => wav.readInt16LE(offset + 8 + index * 2) / 32768,
      );
    offset += 8 + size + (size % 2);
  }
  throw new Error("No samples in the fixture.");
}

function stitched(first: Float32Array, second: Float32Array) {
  const silence = new Float32Array(8_000);
  const parts = [first, silence, second, silence, first];
  const recording = new Float32Array(parts.reduce((size, part) => size + part.length, 0));
  const bounds: { start: number; end: number }[] = [];
  let at = 0;
  for (const part of parts) {
    recording.set(part, at);
    if (part !== silence) bounds.push({ start: at / 16_000, end: (at + part.length) / 16_000 });
    at += part.length;
  }
  return { recording, bounds };
}

// Keep Windows model files inside the scoped test directory as well.
const layer = SpeechModelStore.layer.pipe(
  Layer.provide(
    Layer.effect(
      HostProcess.Environment,
      Effect.map(ServerConfig.ServerConfig, (config) => ({ LOCALAPPDATA: config.baseDir })),
    ),
  ),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "scient-diarize-" })),
  Layer.provideMerge(
    Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer, FetchHttpClient.layer),
  ),
);

it.effect.each(["nemotron", "pyannote"] as const)(
  "%s finds the two readers of a stitched clip, fed in pieces",
  (engine) =>
    Effect.gen(function* () {
      const { recording, bounds } = stitched(
        yield* Effect.promise(() => samples(clips.first)),
        yield* Effect.promise(() => samples(clips.second)),
      );
      const store = yield* SpeechModelStore.SpeechModelStore;
      // A Hugging Face cache that already holds a pinned file is linked rather than downloaded.
      const paths = yield* Effect.forEach(SPEAKER_MODEL_FILES[engine], (file) =>
        store.download(file),
      );
      const finder = yield* Effect.acquireRelease(
        Effect.promise(() =>
          loadNativeSpeakerFinder(
            engine,
            paths[0]!,
            new AbortController().signal,
            "cpu",
            engine === "pyannote"
              ? { embeddingPath: paths[1]!, threshold: PYANNOTE_CLUSTER_THRESHOLD }
              : undefined,
          ),
        ),
        (finder) => Effect.promise(() => finder.dispose()),
      );
      const turns = yield* Effect.promise(async () => {
        await finder.beginSpeakers();
        // Uneven pieces: the result must not depend on where the audio is cut.
        const piece = 7 * 16_000 + 123;
        for (let offset = 0; offset < recording.length; offset += piece)
          await finder.feedSpeakers(recording.slice(offset, offset + piece));
        return finder.flushSpeakers();
      });
      if (engine === "nemotron") expect(finder.maxSpeakers).toBe(8);
      expect(new Set(turns.map(({ speaker }) => speaker)).size).toBe(2);
      const lines = assignSpeakers(
        bounds.map((bound, index) => ({ ...bound, id: String(index), speaker: null })),
        turns,
      );
      expect(lines.map(({ speaker }) => speaker)).toEqual(["Speaker 1", "Speaker 2", "Speaker 1"]);
    }).pipe(Effect.provide(layer)),
);
