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

describe("a failed dictation's recovery", () => {
  function failedDictation() {
    const analytics = new DictationAnalytics("chatgpt");
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("preparing"));
    analytics.observe(state("recording"));
    analytics.observe(state("transcribing"));
    analytics.observe(state("error", "transcription-failed"));
    return analytics;
  }

  /** T3's Retry: the session starts again, and the saved recording is transcribed again. */
  function retry(analytics: InstanceType<typeof DictationAnalytics>) {
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("preparing"));
    analytics.observe(state("transcribing"));
  }

  it("reports a Retry that succeeds as a job of its own, marked as a retry", async () => {
    const analytics = failedDictation();
    retry(analytics);
    analytics.draftCommitted();
    analytics.observe(state("idle"));

    expect(await names()).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
      "voice.transcription.started",
      "voice.transcription.completed",
    ]);
    expect(properties(0)).not.toHaveProperty("recovery");
    expect(properties(1)).not.toHaveProperty("recovery");
    expect(properties(2)).toMatchObject({ recovery: "retry", engineClass: "chatgpt" });
    expect(properties(3)).toMatchObject({ recovery: "retry" });
  });

  it("reports a Retry that fails again", async () => {
    const analytics = failedDictation();
    retry(analytics);
    analytics.observe(state("error", "transcription-failed"));

    expect(await names()).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
      "voice.transcription.started",
      "voice.transcription.failed",
    ]);
    expect(properties(3)).toMatchObject({ recovery: "retry", failureClass: "engine" });
  });

  it("reports heard text kept on Dismiss as partial, never as a whole transcription", async () => {
    const analytics = failedDictation();
    analytics.keptHeard();
    analytics.observe(state("idle"));

    expect(await names()).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
      "voice.transcription.started",
      "voice.transcription.cancelled",
    ]);
    expect(properties(2)).toMatchObject({ recovery: "partial" });
    expect(properties(3)).toMatchObject({ recovery: "partial", stage: "transcribing" });
  });

  it("reports a Retry closed before it finished, then the heard text it kept", async () => {
    const analytics = failedDictation();
    retry(analytics);
    analytics.observe(state("idle"));
    analytics.keptHeard();

    expect(await names()).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
      "voice.transcription.started",
      "voice.transcription.cancelled",
      "voice.transcription.started",
      "voice.transcription.cancelled",
    ]);
    expect(properties(3)).toMatchObject({ recovery: "retry", stage: "transcribing" });
    expect(properties(5)).toMatchObject({ recovery: "partial" });
  });

  it("starts the next dictation without a recovery mark", async () => {
    const analytics = failedDictation();
    retry(analytics);
    analytics.draftCommitted();
    analytics.observe(state("idle"));
    analytics.begin(ENVIRONMENT, "auto");
    analytics.observe(state("preparing"));
    analytics.observe(state("recording"));
    analytics.observe(state("transcribing"));

    await names();
    expect(properties(4)).not.toHaveProperty("recovery");
  });
});
