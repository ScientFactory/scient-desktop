import { PHONON_VOICE_CATALOGUE } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import type { PhononPodcastVoice } from "@t3tools/contracts/scient/chatGptDictation";
import { KOKORO_ASSET_PREFIX } from "@t3tools/shared/kokoroAssets";
import { PhononTTS } from "phonon-tts";
import workerUrl from "phonon-tts/worker.js?worker&url";
import wasmUrl from "phonon-tts/wasm/phonon_tts_bg.wasm?url";
import simdWasmUrl from "phonon-tts/wasm/phonon_tts_simd_bg.wasm?url";

const checkpoint = KOKORO_ASSET_PREFIX + "phonon/";

export async function openPhononCatalogue(
  voices: readonly PhononPodcastVoice[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const pending = PhononTTS.load({
    lang: "en",
    quant: "q8",
    threads: 1,
    cache: false,
    workerUrl,
    wasmUrl,
    simdWasmUrl,
    voices: [...voices],
    model: {
      config: checkpoint + "config.json",
      tokenizer: checkpoint + "tokenizer.json",
      weights: { q8: checkpoint + "model.q8.gguf" },
      voices: Object.fromEntries(
        PHONON_VOICE_CATALOGUE.map(([id, , file]) => [
          id,
          checkpoint + "voices/" + file + ".safetensors",
        ]),
      ),
      defaultVoice: "maeve",
    },
  });
  let rejectAbort: (reason?: unknown) => void = () => {};
  const aborted = () => rejectAbort(signal.reason);
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
        signal.addEventListener("abort", aborted, { once: true });
      }),
    ]);
  } catch (cause) {
    void pending.then(
      (model) => model.dispose(),
      () => {},
    );
    throw cause;
  } finally {
    signal.removeEventListener("abort", aborted);
  }
}
