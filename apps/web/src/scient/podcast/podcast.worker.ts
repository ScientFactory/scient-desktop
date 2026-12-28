import { AutoTokenizer, env, StyleTextToSpeech2Model } from "@huggingface/transformers";
import { env as kokoroEnv, KokoroTTS } from "kokoro-js";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import { generateKokoroPassage, guardKokoroTokenizer, kokoroPassages } from "./kokoroNarration";
import { isPodcastScriptError, parsePodcastDialogue } from "@t3tools/shared/podcastDialogue";
import {
  KOKORO_ASSET_PREFIX,
  KOKORO_REPOSITORY,
  KOKORO_REVISION,
} from "@t3tools/shared/kokoroAssets";
import { fetchKokoroAsset, kokoroAssetName, openKokoroAssetCache } from "./kokoroAssetFetch";
import { loadMp3Encoder } from "./mp3Encoder";

import {
  PODCAST_MP3_KBPS,
  type PodcastRequest,
  type PodcastWorkerRequest,
  type PodcastWorkerMessage,
} from "./podcastModels";

import ortModuleUrl from "../../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs?url";
import ortBinaryUrl from "../../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url";

const wasm = env.backends.onnx.wasm;
if (wasm) {
  // The Electron renderer can load runtime code from the app origin.
  wasm.wasmPaths = { mjs: ortModuleUrl, wasm: ortBinaryUrl };
  wasm.numThreads = self.crossOriginIsolated && navigator.hardwareConcurrency >= 4 ? 2 : 1;
  kokoroEnv.wasmPaths = wasm.wasmPaths;
}

const fetchAsset = globalThis.fetch.bind(globalThis);
const desktopProtocol = [
  SCIENT_DESKTOP_IDENTITY.productionScheme,
  SCIENT_DESKTOP_IDENTITY.developmentScheme,
].some((scheme) => self.location.protocol === `${scheme}:`);
env.allowLocalModels = false;
env.useBrowserCache = false;
env.useFSCache = false;

let storage: CacheStorage | undefined;
try {
  storage = globalThis.caches;
} catch {
  // CacheStorage can be unavailable in a worker in a private or embedded context.
}
const modelCache = storage ? openKokoroAssetCache(storage, desktopProtocol) : undefined;

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const modelAsset = kokoroAssetName(url);
  const runtimeAsset =
    url.href === new URL(ortBinaryUrl, self.location.href).href ||
    url.href === new URL(ortModuleUrl, self.location.href).href;
  if (request.method !== "GET" || (!modelAsset && !runtimeAsset)) return fetchAsset(request);
  if (modelAsset && !desktopProtocol)
    return fetchKokoroAsset(modelAsset, withFetchRetry, await modelCache, request.signal);
  if (modelAsset) {
    const response = await withFetchRetry(
      new Request(
        new URL(KOKORO_ASSET_PREFIX + KOKORO_REVISION + "/" + modelAsset, self.location.href),
        {
          signal: request.signal,
          cache: "no-store",
          ...(modelAsset.startsWith("voices/") && {
            headers: { "X-Scient-Podcast-Download": "1" },
          }),
        },
      ),
    );
    if (!response.ok)
      throw new Error(
        `Kokoro asset ${modelAsset} is unavailable. Check the model download and retry.`,
      );
    return response;
  }
  return withFetchRetry(request);
};

async function withFetchRetry(request: Request): Promise<Response> {
  const url = new URL(request.url);
  let reason = "";
  for (const cache of [
    request.cache,
    request.cache === "no-store" ? "no-store" : "reload",
  ] as const) {
    try {
      const response = await fetchAsset(request, { cache });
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
}

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated workers post directly to their owner.
const report = (message: PodcastWorkerMessage) => self.postMessage(message);

async function generate(
  { input, speech, language, voice, secondVoice }: PodcastRequest,
  continuation?: Promise<string>,
) {
  const opening = input.script;
  if (language !== "en") {
    throw new Error(
      "Kokoro only narrates English. Choose a narrator that supports this episode's language.",
    );
  }
  const prepare = (part: string, requireBoth: boolean) => {
    const turns = secondVoice
      ? parsePodcastDialogue(part, requireBoth)
      : [{ speaker: "first" as const, text: part }];
    return turns.map((turn) => ({
      voice: turn.speaker === "second" && secondVoice ? secondVoice : voice,
      passages: kokoroPassages(turn.text, language),
    }));
  };
  const openingTurns = prepare(opening, !continuation);

  report({ stage: "voice-download" });
  const [model, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(KOKORO_REPOSITORY, {
      revision: KOKORO_REVISION,
      dtype: speech,
      device: "wasm",
    }),
    AutoTokenizer.from_pretrained(KOKORO_REPOSITORY, { revision: KOKORO_REVISION }),
  ]);
  const narrator = new KokoroTTS(model, tokenizer);
  narrator.tokenizer = guardKokoroTokenizer(narrator.tokenizer);
  const Mp3Encoder = await loadMp3Encoder();
  const encoder = new Mp3Encoder(1, 24_000, PODCAST_MP3_KBPS);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const appendFrame = (chunk: Uint8Array) => {
    size += chunk.length;
    if (size > MAX_PODCAST_AUDIO_BYTES)
      throw new Error("Narration exceeds the project's audio size limit.");
    if (chunk.length) chunks.push(Uint8Array.from(chunk));
  };
  const encode = (pcm: Int16Array) => {
    for (let offset = 0; offset < pcm.length; offset += 1152) {
      appendFrame(encoder.encodeBuffer(pcm.subarray(offset, offset + 1152)));
    }
  };
  const pause = new Int16Array(7_200);
  let current = 0;
  const renderPart = async (turns: ReturnType<typeof prepare>, final: boolean) => {
    const total = current + turns.reduce((count, turn) => count + turn.passages.length, 0);
    if (total === current) throw new Error("The script contains no spoken text.");
    report({ stage: "narrating", current, ...(final ? { total } : {}) });
    for (const turn of turns) {
      for (const passage of turn.passages) {
        await generateKokoroPassage(narrator, passage, turn.voice, (audio) => {
          if (
            audio.sampling_rate !== 24_000 ||
            !audio.audio.some((sample) => sample !== 0 && Number.isFinite(sample))
          ) {
            throw new Error("Kokoro returned no usable narration for a segment.");
          }
          encode(
            Int16Array.from(audio.audio, (sample) =>
              Math.round(Math.max(-1, Math.min(1, sample)) * 32767),
            ),
          );
        });
        report({ stage: "narrating", current: ++current, ...(final ? { total } : {}) });
      }
      if (secondVoice && (current < total || !final)) encode(pause);
    }
  };
  await renderPart(openingTurns, !continuation);
  let script = opening;
  if (continuation) {
    const remainder = await continuation;
    script += "\n\n" + remainder;
    const remainingTurns = prepare(remainder, false);
    if (secondVoice) parsePodcastDialogue(script, true);
    await renderPart(remainingTurns, true);
  }
  appendFrame(encoder.flush());

  const mp3 = new Uint8Array(size);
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

let append: ((text: string) => void) | undefined;
self.onmessage = (event: MessageEvent<PodcastWorkerRequest>) => {
  const request = event.data;
  if ("append" in request) {
    append?.(request.append);
    append = undefined;
    return;
  }
  const continuation = request.input.continued
    ? new Promise<string>((resolve) => {
        append = resolve;
      })
    : undefined;
  void generate(request, continuation).catch((error: unknown) =>
    report({
      stage: "failed",
      invalidScript: isPodcastScriptError(error),
      error: error instanceof Error ? error.message : String(error),
    }),
  );
};
