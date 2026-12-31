import { VoicePieces } from "./voicePieces";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ScientAnalyticsUiEvent } from "@t3tools/contracts/scientAnalytics";
import {
  cancelVoiceJob,
  finishVoiceJobWithOriginal,
  resetVoiceProcessingForTests,
  startVoiceJob,
  forgetVoiceDrafts,
  moveVoiceDraft,
  readFailedVoiceRecording,
  type VoiceJobInput,
} from "./voiceProcessing.ts";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const clip = {
  wavBytes: new Uint8Array(),
  base64: "synthetic",
  durationMs: 3000,
  sampleRateHz: 24_000 as const,
};
const fixture = (overrides: Partial<VoiceJobInput> = {}) => {
  const events: ScientAnalyticsUiEvent[] = [];
  const deliver = vi.fn();
  const fail = vi.fn();
  const input: VoiceJobInput = {
    ownerKey: "synthetic-owner",
    clip: Promise.resolve(clip),
    send: false,
    voiceBridge: {
      transcribe: async () => ({ text: "private synthetic transcript", engine: "local" }),
    },
    engineClass: "local-whisper",
    correction: null,
    language: undefined,
    recordAnalytics: (event) => events.push(event),
    // Shows which text went through the interface catalog.
    messages: ((message: string) => `[catalog] ${message}`) as VoiceJobInput["messages"],
    deliver,
    fail,
    ...overrides,
  };
  return { input, events, deliver, fail };
};

afterEach(() => {
  resetVoiceProcessingForTests();
  vi.restoreAllMocks();
});

it.each(["local-whisper", "chatgpt"] as const)(
  "uses server spelling in %s dictation and supplies correction context",
  async (engineClass) => {
    const transcribe = vi.fn(async () => ({ text: "C sharp and שלם." }));
    const correct = vi.fn(async () => ({
      text: "C sharp and שלם.",
      provider: ProviderDriverKind.make("codex"),
    }));
    const { input, deliver } = fixture({
      engineClass,
      voiceBridge: { transcribe },
      loadVocabulary: async () => ({
        words: [
          { term: "C#", variants: ["C sharp"], language: "und", source: "user" },
          { term: "שלום", variants: ["שלם"], language: "und", source: "user" },
        ],
        hints: ["C#"],
      }),
      correction: { environmentId: EnvironmentId.make("synthetic"), corrector: { correct } },
    });
    await startVoiceJob(input).done;
    if (engineClass !== "chatgpt") {
      expect(transcribe).toHaveBeenCalledWith(
        expect.objectContaining({ hints: ["C#"] }),
        expect.any(AbortSignal),
        expect.any(Function),
      );
    }
    expect(correct).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: "C# and שלום.", hints: ["C#"] }),
    );
    expect(deliver).toHaveBeenCalledWith("C# and שלום.", false);
  },
);

it("keeps earlier pieces for explicit retry when a final flush fails during Send", async () => {
  const transcribe = vi.fn();
  const pieces = new VoicePieces(clip);
  const f = fixture({
    pieces,
    send: true,
    voiceBridge: { transcribe },
    clip: Promise.reject(new Error("lost final audio")),
  });
  await startVoiceJob(f.input).done;
  expect(transcribe).not.toHaveBeenCalled();
  expect(f.deliver).not.toHaveBeenCalled();
  expect(f.fail).toHaveBeenCalledWith("[catalog] Voice recording was interrupted.", "other");
  expect(readFailedVoiceRecording(f.input.ownerKey)?.pieces).toBe(pieces);
});

describe("voice job analytics lifecycle", () => {
  it("closes cancellation during the final audio flush as preparing, without starting the engine", async () => {
    const pending = deferred<typeof clip | null>();
    const transcribe = vi.fn<VoiceJobInput["voiceBridge"]["transcribe"]>();
    const f = fixture({ clip: pending.promise, voiceBridge: { transcribe } });
    const job = startVoiceJob(f.input);
    await cancelVoiceJob(job.id);
    pending.resolve(null);
    await job.done;
    expect(f.events.map((event) => event.name)).toEqual([
      "voice.transcription.started",
      "voice.transcription.cancelled",
    ]);
    expect(f.events[1]?.properties.stage).toBe("preparing");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("does not let an analytics defect prevent delivery", async () => {
    const f = fixture({
      recordAnalytics: () => {
        throw new Error("synthetic analytics defect");
      },
    });
    await startVoiceJob(f.input).done;
    expect(f.deliver).toHaveBeenCalledOnce();
    expect(f.fail).not.toHaveBeenCalled();
  });

  it("records a delivery failure instead of losing the terminal outcome", async () => {
    const f = fixture({
      deliver: () => {
        throw new Error("private delivery failure");
      },
    });
    await startVoiceJob(f.input).done;
    expect(f.events.map((event) => event.name)).toEqual([
      "voice.transcription.started",
      "voice.transcription.failed",
    ]);
    expect(f.events[1]?.properties).toMatchObject({
      failureClass: "delivery",
      stage: "delivering",
    });
    expect(JSON.stringify(f.events)).not.toContain("private");
  });

  it("reports silence in the interface language", async () => {
    const f = fixture({
      voiceBridge: { transcribe: async () => ({ engine: "local", text: "  " }) },
    });
    await startVoiceJob(f.input).done;
    expect(f.fail).toHaveBeenCalledWith("[catalog] No speech heard", "no-speech");
  });

  it("cancels only its own in-flight transcription and ignores the late result", async () => {
    const result = deferred<{ text: string; engine: "local" }>();
    const started = deferred<void>();
    const cancel = vi.fn(async () => undefined);
    const f = fixture({
      voiceBridge: {
        transcribe: () => {
          started.resolve();
          return result.promise;
        },
        cancelTranscriptionRequest: cancel,
      },
    });
    const job = startVoiceJob(f.input);
    await started.promise;
    await cancelVoiceJob(job.id);
    result.resolve({ text: "private late result", engine: "local" });
    await job.done;
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.events.map((event) => event.name)).toEqual([
      "voice.transcription.started",
      "voice.transcription.cancelled",
    ]);
    expect(f.deliver).not.toHaveBeenCalled();
  });

  it.each(["cancel", "bypass"] as const)(
    "closes correction exactly once on %s and ignores its late result",
    async (action) => {
      const result = deferred<{ text: string; provider: ProviderDriverKind }>();
      const started = deferred<void>();
      const f = fixture({
        correction: {
          environmentId: EnvironmentId.make("synthetic"),
          corrector: {
            correct: () => {
              started.resolve();
              return result.promise;
            },
          },
        },
      });
      const job = startVoiceJob(f.input);
      await started.promise;
      if (action === "cancel") await cancelVoiceJob(job.id);
      else finishVoiceJobWithOriginal(job.id);
      result.resolve({
        text: "private late correction",
        provider: ProviderDriverKind.make("codex"),
      });
      await job.done;
      expect(f.events.map((event) => event.name)).toEqual([
        "voice.transcription.started",
        action === "cancel" ? "voice.transcription.cancelled" : "voice.transcription.completed",
      ]);
      expect(f.events[1]?.properties).toMatchObject({
        correctionOutcome: action === "cancel" ? "cancelled" : "bypassed",
      });
      if (action === "cancel") {
        expect(f.events[1]?.properties.stage).toBe("correcting");
        expect(f.deliver).not.toHaveBeenCalled();
      } else expect(f.deliver).toHaveBeenCalledWith("private synthetic transcript", false);
    },
  );
});

it("measures committed stages independently of transcript delivery without copying content", async () => {
  const observe = vi.fn();
  const { input, deliver } = fixture({
    measure: { observe, fields: { engineClass: "local-whisper" }, start: 0 },
  });
  await startVoiceJob(input).done;
  expect(deliver).toHaveBeenCalled();
  expect(observe).toHaveBeenCalledWith(
    "transcribed",
    expect.objectContaining({
      recognitionMs: expect.any(Number),
      flushMs: expect.any(Number),
      audioMs: 3000,
      spellingChanged: false,
    }),
  );
  expect(JSON.stringify(observe.mock.calls)).not.toMatch(/private|synthetic|transcript"/);
});
it("distinguishes an empty recognition from a recording that never flushed", async () => {
  const observe = vi.fn();
  const measure = { observe, fields: {}, start: 0 };
  await startVoiceJob(fixture({ measure, clip: Promise.resolve(null) }).input).done;
  await startVoiceJob(
    fixture({ measure, voiceBridge: { transcribe: async () => ({ text: "" }) } }).input,
  ).done;
  expect(observe.mock.calls.map(([step, fields]) => [step, fields.reason])).toEqual([
    ["failed", "preparing"],
    ["failed", "empty"],
  ]);
});

it("hands a closing draft's recordings on, and drops them when that draft is discarded", async () => {
  const pending = deferred<{ text: string }>();
  const f = fixture({
    ownerKey: "draft:edit",
    voiceBridge: {
      transcribe: () => pending.promise.then(() => Promise.reject(new Error("x"))),
    },
  });
  const failed = { ...f.input, voiceBridge: { transcribe: () => Promise.reject(new Error("x")) } };
  await startVoiceJob(failed).done;
  expect(readFailedVoiceRecording("draft:edit")).not.toBeNull();
  moveVoiceDraft("edit", "thread");
  expect(readFailedVoiceRecording("draft:edit")).toBeNull();
  expect(readFailedVoiceRecording("draft:thread")).not.toBeNull();
  forgetVoiceDrafts((key) => key === "thread");
  expect(readFailedVoiceRecording("draft:thread")).toBeNull();

  const { done } = startVoiceJob(f.input);
  moveVoiceDraft("edit", "thread");
  pending.resolve({ text: "" });
  await done;
  expect(f.fail).toHaveBeenCalledTimes(2);
  expect(readFailedVoiceRecording("draft:edit")).toBeNull();
  expect(readFailedVoiceRecording("draft:thread")).not.toBeNull();
});

it("does not write a running dictation back into a draft the user discarded", async () => {
  const pending = deferred<{ text: string }>();
  const signals: (AbortSignal | undefined)[] = [];
  const f = fixture({
    ownerKey: "draft:thread",
    voiceBridge: {
      transcribe: (_request, signal) => {
        signals.push(signal);
        return pending.promise;
      },
    },
  });
  const { done } = startVoiceJob(f.input);
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  forgetVoiceDrafts((key) => key === "thread");
  pending.resolve({ text: "too late" });
  await done;
  expect(signals[0]!.aborted).toBe(true);
  expect(f.deliver).not.toHaveBeenCalled();
  expect(f.fail).not.toHaveBeenCalled();
});
