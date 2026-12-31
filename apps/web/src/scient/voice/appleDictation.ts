// Dictation with macOS's own speech recognition. The audio stays on this Mac.
import { getMessages, msg } from "gt-react";

import {
  readAppleSpeechLocales,
  resolveAppleSpeechLocale,
  useAppleSpeechLocales,
} from "../../speech/appleSpeech";
import { PcmResampler } from "../../speech/pcmResampler";
import { VOICE_CLIP_SAMPLE_RATE_HZ, decodeWavSamples } from "./voiceWavEncoder";
import type { VoiceJobTranscriber } from "./voiceProcessing";

const decodeBase64 = (base64: string) =>
  Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** Little-endian 16 kHz Float32, as the bridge takes it. */
function appleSpeechPcm(wavBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const resampler = new PcmResampler(VOICE_CLIP_SAMPLE_RATE_HZ);
  const spoken = resampler.push(decodeWavSamples(wavBytes));
  const tail = resampler.flush();
  const samples = new Float32Array(spoken.length + tail.length);
  samples.set(spoken);
  samples.set(tail, spoken.length);
  return new Uint8Array(samples.buffer);
}

export const appleTranscriber: VoiceJobTranscriber = {
  transcribe: async ({ audioBase64, language, hints }, signal, onComputer) => {
    const m = await getMessages();
    const bridge = window.desktopBridge?.appleSpeech;
    const unavailable = () =>
      new Error(m(msg("Apple Speech isn't available on this Mac.")), {
        cause: { reason: "model-not-found" },
      });
    if (!bridge) throw unavailable();
    onComputer?.({ transcribedOn: "local", switchedComputer: false });
    // The packaged app pins `navigator.language` to en-US, so "auto" asks macOS.
    const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
    const prepared = await bridge.prepare(
      language ??
        resolveAppleSpeechLocale(readAppleSpeechLocales(), "auto", system) ??
        navigator.language,
    );
    signal?.throwIfAborted();
    if (!prepared.ok) {
      if (prepared.code === "unsupported-locale")
        throw new Error(m(msg("Apple Speech does not support this language.")), {
          cause: { reason: "unsupported-language" },
        });
      throw unavailable();
    }
    const result = await bridge.transcribe({
      locale: prepared.value,
      pcm: appleSpeechPcm(decodeBase64(audioBase64)),
      ...(hints?.length ? { hints } : {}),
    });
    signal?.throwIfAborted();
    if (!result.ok) throw new Error(m(msg("Apple Speech couldn't transcribe this recording.")));
    return { text: result.value };
  },
};

/** Null where this computer has no Apple Speech: it needs macOS 26 and the desktop app. */
export const useAppleDictation = (): VoiceJobTranscriber | null =>
  useAppleSpeechLocales().length > 0 ? appleTranscriber : null;
