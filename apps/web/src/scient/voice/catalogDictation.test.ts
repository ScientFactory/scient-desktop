import type { EnvironmentSpeechStatus } from "@t3tools/contracts/speech";
import { describe, expect, it } from "vite-plus/test";
import {
  followsSpeech,
  legacyDictationCatalogModel,
  wholeRecordingMaxMs,
} from "./catalogDictation";

describe("legacy voice model selection", () => {
  it("maps Hebrew, including a Hebrew device preference with automatic language", () => {
    const model = "vladkens/ivrit-whisper-large-v3-turbo-gguf";
    expect(legacyDictationCatalogModel(true, "he", ["en"])).toBe(model);
    expect(legacyDictationCatalogModel(true, "auto", ["he", "en"])).toBe(model);
  });

  it("maps other languages to multilingual turbo and leaves fresh setup unpinned", () => {
    expect(legacyDictationCatalogModel(true, "fr", ["he"])).toBe(
      "handy-computer/whisper-large-v3-turbo-gguf",
    );
    expect(legacyDictationCatalogModel(false, "he", ["he"])).toBeNull();
  });
});

describe("what a local model can do on this computer", () => {
  const status = {
    supported: true,
    supportsStreamModel: true,
    benchmarkTier: "accelerated",
  } as EnvironmentSpeechStatus;
  const model = (supportsStreaming: boolean, seconds: number | null) =>
    ({
      supportsStreaming,
      benchmark: seconds === null ? null : { secondsPer30s: { accelerated: seconds } },
    }) as Parameters<typeof followsSpeech>[1];

  it("shows live text only for a streaming model that keeps up with speech", () => {
    expect(followsSpeech(status, model(true, 2))).toBe(true);
    expect(followsSpeech(status, model(true, 25))).toBe(false);
    expect(followsSpeech(status, model(false, 2))).toBe(false);
    // An older server cannot be asked for one model's stream.
    expect(followsSpeech({ ...status, supportsStreamModel: false } as never, model(true, 2))).toBe(
      false,
    );
    expect(followsSpeech({ supported: false } as never, model(true, 2))).toBe(false);
    // Unmeasured, only accelerated hardware is trusted to keep up.
    expect(followsSpeech(status, model(true, null))).toBe(true);
    expect(followsSpeech({ ...status, benchmarkTier: "cpu" } as never, model(true, null))).toBe(
      false,
    );
  });

  it("gives a model that hears whole recordings as much as it finishes in time", () => {
    // Ten minutes at most, and never more than 90 seconds of work.
    expect(wholeRecordingMaxMs(status, model(false, 1))).toBe(600_000);
    expect(wholeRecordingMaxMs(status, model(false, 9))).toBe(300_000);
    expect(wholeRecordingMaxMs(status, model(true, 1))).toBeNull();
    expect(wholeRecordingMaxMs(status, model(false, null))).toBeNull();
  });
});
