import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, type ScientAnalyticsUiEvent } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const recorded = vi.hoisted(() => [] as ScientAnalyticsUiEvent[]);
const settings = vi.hoisted(() => ({ voiceCatalogDictated: false, unavailable: false }));
const updateClientSettings = vi.hoisted(() => vi.fn(() => Promise.resolve()));

// The real consent gate; only the connection lookup and the server request are stand-ins.
vi.mock("../analytics/client", async () => {
  const { createAnalyticsClientGate } = await import("../analytics/clientGate");
  const gate = createAnalyticsClientGate<object>({
    status: async () => ({
      available: true,
      consent: "product",
      collectionContext: "context",
      voiceLifecycleVersion: 2,
    }),
    record: async (_connection, event) => {
      recorded.push(event);
    },
  });
  const connection = {};
  await gate.readStatus(connection);
  return {
    beginVoiceAnalytics: () => gate.beginVoiceOperation(connection),
    recordVoiceRecordingAnalytics: (_environmentId: unknown, event: ScientAnalyticsUiEvent) =>
      gate.record(connection, event),
  };
});
vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => {
    if (settings.unavailable) throw new Error("Settings are not loaded.");
    return settings;
  },
  updateClientSettings,
}));

const { DictationAnalytics } = await import("./dictationSession");

const ENVIRONMENT = EnvironmentId.make("environment-local");

function state(phase: VoiceInputState["phase"], errorCode?: VoiceInputState["errorCode"]) {
  return {
    phase,
    error: phase === "error" ? "failed" : null,
    errorAction: null,
    ...(errorCode ? { errorCode } : {}),
  } satisfies VoiceInputState;
}

async function names() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
  return recorded.map((event) => event.name);
}

function properties(index: number) {
  return recorded[index]?.properties as Record<string, unknown>;
}

beforeEach(() => {
  recorded.length = 0;
  settings.voiceCatalogDictated = false;
  settings.unavailable = false;
  updateClientSettings.mockClear();
});

describe("DictationAnalytics", () => {
  it("reports a committed dictation with its engine, language mode and clean-up", async () => {
    const analytics = new DictationAnalytics("local-whisper");
    analytics.begin(ENVIRONMENT, "he");
    analytics.observe(state("preparing"));
    analytics.observe(state("recording"));
    analytics.observe(state("transcribing"));
    analytics.observe(state("post-processing"));
    analytics.corrected("corrected");
    analytics.draftCommitted();
    analytics.observe(state("idle"));

    expect(await names()).toEqual(["voice.transcription.started", "voice.transcription.completed"]);
    expect(properties(0)).toMatchObject({
      voiceSchemaVersion: 2,
      engineClass: "local-whisper",
      languageMode: "explicit",
    });
    expect(properties(1)).toMatchObject({
      engineClass: "local-whisper",
      correctionOutcome: "corrected",
    });
    expect(properties(1)).toHaveProperty("correctionDurationMs");
    expect(properties(1)).toHaveProperty("audioDurationMs");
    expect(updateClientSettings).toHaveBeenCalledWith({ voiceCatalogDictated: true });
  });

  it("reports a recording cancelled before transcription", async () => {
    const analytics = new DictationAnalytics("chatgpt");
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("recording"));
    analytics.observe(state("idle"));

    expect(await names()).toEqual(["voice.recording.cancelled"]);
    expect(properties(0)).toMatchObject({ stage: "recording" });
  });

  it("reports a transcription cancelled during clean-up", async () => {
    const analytics = new DictationAnalytics("chatgpt");
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("recording"));
    analytics.observe(state("transcribing"));
    analytics.observe(state("post-processing"));
    analytics.observe(state("idle"));

    expect(await names()).toEqual(["voice.transcription.started", "voice.transcription.cancelled"]);
    expect(properties(0)).toMatchObject({ languageMode: "automatic" });
    expect(properties(1)).toMatchObject({ stage: "correcting", correctionOutcome: "cancelled" });
    expect(updateClientSettings).not.toHaveBeenCalled();
  });

  it("tells audio failures from engine failures", async () => {
    const silent = new DictationAnalytics("other");
    silent.begin(ENVIRONMENT, "auto");
    silent.observe(state("recording"));
    silent.observe(state("transcribing"));
    silent.observe(state("error", "no-speech"));

    const failed = new DictationAnalytics("other");
    failed.begin(ENVIRONMENT, "auto");
    failed.observe(state("recording"));
    failed.observe(state("transcribing"));
    failed.observe(state("error", "transcription-failed"));

    expect(await names()).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
      "voice.transcription.started",
      "voice.transcription.failed",
    ]);
    expect(properties(1)).toMatchObject({ failureClass: "audio" });
    expect(properties(3)).toMatchObject({ failureClass: "engine" });
  });

  it("reports a blocked microphone as a permission failure", async () => {
    const analytics = new DictationAnalytics("system");
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("preparing"));
    analytics.observe(state("error", "microphone-blocked"));

    expect(await names()).toEqual(["voice.recording.failed"]);
    expect(properties(0)).toMatchObject({ failureClass: "permission", stage: "recording" });
  });

  it("never lets a failure reach the dictation", async () => {
    settings.unavailable = true;
    const analytics = new DictationAnalytics("local-whisper");
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("recording"));
    analytics.observe(state("transcribing"));
    analytics.draftCommitted();
    expect(() => analytics.observe(state("idle"))).not.toThrow();
    expect(await names()).toEqual(["voice.transcription.started", "voice.transcription.completed"]);
  });
});
