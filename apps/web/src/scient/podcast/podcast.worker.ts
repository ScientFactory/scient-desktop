import { env } from "@huggingface/transformers";
import { Mp3Encoder } from "@breezystack/lamejs";
import { env as kokoroEnv, KokoroTTS } from "kokoro-js";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";

import {
  PODCAST_MP3_KBPS,
  type PodcastRequest,
  type PodcastVoice,
  type PodcastWorkerMessage,
} from "./podcastModels";

import ortModuleUrl from "../../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs?url";
import ortBinaryUrl from "../../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url";

const wasm = env.backends.onnx.wasm;
if (wasm) {
  // The Electron renderer can load runtime code from the app origin.
  wasm.wasmPaths = { mjs: ortModuleUrl, wasm: ortBinaryUrl };
  wasm.numThreads = 1;
  kokoroEnv.wasmPaths = wasm.wasmPaths;
}

const fetchAsset = globalThis.fetch.bind(globalThis);
const kokoroPath = "/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/";
const desktopProtocol = [
  SCIENT_DESKTOP_IDENTITY.productionScheme,
  SCIENT_DESKTOP_IDENTITY.developmentScheme,
].some((scheme) => self.location.protocol === `${scheme}:`);
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const modelAsset =
    url.origin === "https://huggingface.co" && url.pathname.startsWith("/onnx-community/");
  const runtimeAsset =
    url.href === new URL(ortBinaryUrl, self.location.href).href ||
    url.href === new URL(ortModuleUrl, self.location.href).href;
  if (request.method !== "GET" || (!modelAsset && !runtimeAsset)) return fetchAsset(request);
  const assetRequest =
    desktopProtocol && modelAsset && url.pathname.startsWith(kokoroPath)
      ? new Request(
          new URL(
            `/_scient/podcast-assets/${url.pathname.slice(kokoroPath.length)}`,
            self.location.href,
          ),
          {
            signal: request.signal,
            cache: request.cache,
          },
        )
      : request;

  let reason = "";
  for (const cache of [request.cache, "reload"] as const) {
    try {
      const response = await fetchAsset(assetRequest, { cache });
      if (response.status < 500 && response.status !== 429 && response.status !== 408)
        return response;
      reason = `HTTP ${response.status}`;
      void response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (request.signal.aborted) throw error;
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`Could not fetch ${url.hostname}${url.pathname} after retrying (${reason}).`);
};

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated workers post directly to their owner.
const report = (message: PodcastWorkerMessage) => self.postMessage(message);

const invalidDialogue = 'Two-host narration needs lines beginning with "Host 1:" and "Host 2:".';

function speechTurns(script: string, voice: PodcastVoice, secondVoice?: PodcastVoice) {
  if (!secondVoice) return [{ voice, text: script }];

  const host = /^[\t ]*(?:\*\*)?Host\s*([12])(?:\*\*)?:\s*(?:\*\*)?[\t ]*/gimu;
  const markers = Array.from(script.matchAll(host));
  const turns = markers.flatMap((marker, index) => {
    const start = marker.index + marker[0].length;
    const end = markers[index + 1]?.index;
    const text = script.slice(start, end).trim();
    return text ? [{ voice: marker[1] === "1" ? voice : secondVoice, text }] : [];
  });
  if (new Set(turns.map((turn) => turn.voice)).size !== 2) {
    throw new Error(invalidDialogue);
  }
  return turns;
}

function speechSegments(text: string) {
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" }).segment(text);
  const segments: string[] = [];
  for (const { segment } of sentences) {
    const pieces = segment
      .trim()
      .replace(/\s+/gu, " ")
      .match(/.{1,240}(?:\s+|$)|.{1,240}/gu);
    for (const piece of pieces ?? []) {
      const previous = segments.at(-1);
      const trimmed = piece.trim();
      if (previous && previous.length + trimmed.length + 1 <= 240) {
        segments[segments.length - 1] = `${previous} ${trimmed}`;
      } else if (trimmed) {
        segments.push(trimmed);
      }
    }
  }
  return segments;
}

async function generate({ input, speech, voice, secondVoice }: PodcastRequest) {
  const script = input.script.trim();
  const turns = speechTurns(script, voice, secondVoice).map((turn) => ({
    voice: turn.voice,
    segments: speechSegments(turn.text),
  }));
  const total = turns.reduce((count, turn) => count + turn.segments.length, 0);
  if (!total) throw new Error("The script contains no spoken text.");

  report({ stage: "voice-download" });
  const narrator = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
    dtype: speech,
    device: "wasm",
  });
  const encoder = new Mp3Encoder(1, 24_000, PODCAST_MP3_KBPS);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const encode = (pcm: Int16Array) => {
    for (let offset = 0; offset < pcm.length; offset += 1152) {
      const chunk = encoder.encodeBuffer(pcm.subarray(offset, offset + 1152));
      if (chunk.length) chunks.push(Uint8Array.from(chunk));
    }
  };
  const pause = new Int16Array(7_200);
  let current = 0;
  for (const turn of turns) {
    for (const segment of turn.segments) {
      report({ stage: "narrating", current: ++current, total });
      const audio = await narrator.generate(segment, { voice: turn.voice });
      if (audio.sampling_rate !== 24_000 || !audio.audio.length) {
        throw new Error("Kokoro returned no usable narration for a segment.");
      }
      encode(
        Int16Array.from(audio.audio, (sample) =>
          Math.round(Math.max(-1, Math.min(1, sample)) * 32767),
        ),
      );
    }
    if (secondVoice && current < total) encode(pause);
  }
  chunks.push(Uint8Array.from(encoder.flush()));

  const mp3 = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  if (!mp3.length) throw new Error("The narration model produced no audio.");
  let offset = 0;
  for (const chunk of chunks) {
    mp3.set(chunk, offset);
    offset += chunk.length;
  }
  self.postMessage({ stage: "complete", script, mp3 } satisfies PodcastWorkerMessage, {
    transfer: [mp3.buffer],
  });
}

self.onmessage = (event: MessageEvent<PodcastRequest>) => {
  void generate(event.data).catch((error: unknown) =>
    report({
      stage: "failed",
      invalidScript: error instanceof Error && error.message === invalidDialogue,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
};
