// A microphone and an engine for tests of the controls that dictate. Mock `./voiceRecorder.ts` and
// `./useDictationSetup.ts` with it; everything between them is the real code.
import { vi } from "vite-plus/test";

import type { VoiceJobTranscriber } from "./voiceProcessing";
import type { VoiceRecorderOptions } from "./voiceRecorder";

export const testMicrophone = {
  options: undefined as VoiceRecorderOptions | undefined,
  start: vi.fn(async () => true),
  stop: vi.fn(async () => ({ base64: "synthetic", sampleRateHz: 24_000, durationMs: 1_000 })),
  cancel: vi.fn(async () => {}),
  errorKind: null,
};

export const testTranscriber = {
  transcribe: vi.fn<VoiceJobTranscriber["transcribe"]>(),
};

/** Signed out, `chatGpt` is null, as in the app. */
export const testDictation = { signedIn: true };

export const createVoiceRecorder = (options: VoiceRecorderOptions) => {
  testMicrophone.options = options;
  return testMicrophone;
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- stands in for the hook of this name.
export const useDictationSetup = () => ({
  engine: "chatgpt",
  client: null,
  available: true,
  disconnected: false,
  controller: {
    client: null,
    engine: "chatgpt",
    chatGpt: testDictation.signedIn ? testTranscriber : null,
    cloud: null,
    apple: null,
    languagePreference: "auto",
  },
});

// oxlint-disable-next-line t3code/no-hookless-use-function -- stands in for the hook of this name.
export const useDictationReady = () => testDictation.signedIn;

let skipped = 0;
const now = performance.now.bind(performance);
/** A stop within a quarter second is taken for a double click and ends nothing; this moves past it. */
export function passDoubleClick(): void {
  skipped += 300;
  performance.now = () => now() + skipped;
}

export function resetTestDictation(): void {
  testDictation.signedIn = true;
  testMicrophone.options = undefined;
  testMicrophone.start.mockReset().mockResolvedValue(true);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a synthetic transcript
  testTranscriber.transcribe.mockReset().mockResolvedValue({ text: "dictated words" });
}
