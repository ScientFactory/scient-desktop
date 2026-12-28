import type { PodcastLanguage } from "@t3tools/contracts/scient/chatGptDictation";
import { desktopVoiceSupportsLanguage } from "@t3tools/shared/desktopPodcastVoices";
import { KOKORO_ASSET_PREFIX } from "@t3tools/shared/kokoroAssets";
import espeakWasm from "espeak-ng/dist/espeak-ng.wasm?url";
import { Engine, encodeWavBlob } from "pocket-tts-onnx/browser";
import PocketWorker from "./pocketPodcast.worker?worker";

export async function openPocketPodcastNarrator(signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new PocketWorker();
  let abort: () => void = () => {};
  let fail: (event: ErrorEvent) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    fail = (event) => reject(new Error(event.message || "Pocket TTS stopped."));
    signal.addEventListener("abort", abort, { once: true });
    worker.addEventListener("error", fail, { once: true });
  });
  const release = () => {
    signal.removeEventListener("abort", abort);
    worker.removeEventListener("error", fail);
  };
  try {
    const model = await Promise.race([
      stopped,
      Engine.load({
        worker,
        modelsUrl: new URL(KOKORO_ASSET_PREFIX + "pocket/", location.href).href,
        espeakWasmUrl: new URL(espeakWasm, location.href).href,
      }),
    ]);
    return {
      dispose() {
        model.dispose();
        release();
      },
      async synthesize(text: string, language: PodcastLanguage, voice: string) {
        signal.throwIfAborted();
        if (!desktopVoiceSupportsLanguage("pocket", voice, language)) {
          throw new Error("This Pocket TTS voice does not support the episode language.");
        }
        const render = async () => {
          const frames: Float32Array[] = [];
          let length = 0;
          for await (const frame of model.speak(text, voice)) {
            frames.push(frame);
            length += frame.length;
          }
          if (!length) throw new Error("Pocket TTS returned no audio.");
          const samples = new Float32Array(length);
          let offset = 0;
          for (const frame of frames) {
            samples.set(frame, offset);
            offset += frame.length;
          }
          return encodeWavBlob(samples, model.sampleRate).arrayBuffer();
        };
        return Promise.race([stopped, render()]);
      },
    };
  } catch (error) {
    release();
    worker.terminate();
    throw error;
  }
}
