import type {
  PreparedVoiceTranscription,
  VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { DictationError } from "@t3tools/contracts/scient/chatGptDictation";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { deliverDictationRecoveries } from "../scient/voice/dictationRecovery";
import type { createScientDictationPlatform } from "../scient/voice/scientDictationPlatform";
import { VoiceInputSession, type VoiceInputTarget } from "./voiceInputSession";

type Prepare = (
  options: { readonly signal: AbortSignal },
  canStream: () => boolean,
  recording: Promise<void>,
) => Promise<
  PreparedVoiceTranscription & {
    readonly streaming?: PreparedVoiceTranscription["streaming"] & {
      readonly feed: (pcm: Float32Array) => void;
    };
  }
>;

const capture = vi.hoisted(() => ({
  feed: null as ((pcm: Float32Array) => void) | null,
  microphoneOpened: 0,
}));
const engine = vi.hoisted(() => ({
  sent: [] as string[],
  refuse: new Set<string>(),
  /** Words whose request waits until it is aborted. */
  hold: new Set<string>(),
  held: Promise.withResolvers<void>(),
}));
const platforms = vi.hoisted(() => [] as ReturnType<typeof createScientDictationPlatform>[]);
const cleanUp = vi.hoisted(() =>
  vi.fn(async () => ({ kind: "corrected" as const, text: "PROVIDER REWRITE" })),
);

// Like T3's capture while it streams: no recording file, every chunk goes to the pieces.
vi.mock("./browserPcmCapture", () => ({
  createBrowserPcmCapture: (_input: unknown, prepare: Prepare) => ({
    recorder: {
      uri: null,
      prepareToRecordAsync: async () => {
        capture.microphoneOpened += 1;
      },
      record: () => {},
      stop: async () => {},
    },
    cancelRecording: () => {},
    deleteRecording: () => {},
    transcriber: {
      prepare: async (options: { readonly signal: AbortSignal }) => {
        const prepared = await prepare(options, () => true, Promise.resolve());
        capture.feed = prepared.streaming?.feed ?? null;
        return {
          get locale() {
            return prepared.locale;
          },
          get streaming() {
            return prepared.streaming;
          },
          transcribe: prepared.transcribe,
        };
      },
    },
  }),
}));

// The engine names each piece by its length; a refused piece is turned down for good.
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (
    _registry: unknown,
    _command: unknown,
    target: { readonly input: { readonly audioBase64: string } },
    options?: { readonly signal?: AbortSignal },
  ) => {
    const seconds = (target.input.audioBase64.length * 0.75 - 44) / 48_000;
    const word = seconds < 5 ? "three" : seconds < 13.75 ? "one" : "two";
    engine.sent.push(word);
    if (engine.hold.has(word)) {
      engine.held.resolve();
      await new Promise((_resolve, reject) =>
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
          once: true,
        }),
      );
    }
    return engine.refuse.has(word)
      ? AsyncResult.failure(Cause.fail(new DictationError({ reason: "rate-limited" })))
      : AsyncResult.success({ text: word });
  },
}));

// The real platform, kept to read the audio it still holds.
vi.mock("../scient/voice/scientDictationPlatform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../scient/voice/scientDictationPlatform")>();
  return {
    ...actual,
    createScientDictationPlatform: (input: Parameters<typeof createScientDictationPlatform>[0]) => {
      const platform = actual.createScientDictationPlatform(input);
      platforms.push(platform);
      return platform;
    },
  };
});
vi.mock("../scient/voice/microphoneAccess", () => ({
  requestDesktopMicrophonePermission: async () => ({ granted: true, canAskAgain: true }),
}));
vi.mock("../scient/voice/dictationSession", () => ({
  cleanUpTranscript: cleanUp,
  readDictationVocabulary: async () => ({
    applySpelling: (text: string) => text,
    speechHints: [],
    hints: [],
  }),
  DictationAnalytics: class {
    begin() {}
    observe() {}
    corrected() {}
    draftCommitted() {}
    keptReport() {
      return () => {};
    }
  },
}));
vi.mock("./voiceConsent", () => ({
  bindAudioGrant: () => () => true,
  readCleanupGrant: () => null,
  readRawAudioChoice: () => null,
  useRawAudioChoice: () => [null],
}));
vi.mock("./browserMicrophones", () => ({ chooseRecordingMicrophone: async () => "" }));
vi.mock("./browserVoiceInput", () => ({}));
vi.mock("./runEnvironmentSpeech", () => ({}));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

const ENVIRONMENT = EnvironmentId.make("environment-primary");
const RATE = 16_000;

function tone(seconds: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = 0.2 * Math.sin((2 * Math.PI * 220 * index) / RATE);
  return samples;
}

/** Three stretches of speech with pauses between: pieces of about 12.5, 15 and 3.5 seconds. */
function speak() {
  for (const part of [tone(12), new Float32Array(RATE), tone(14), new Float32Array(RATE), tone(3)])
    capture.feed!(part);
}

const drafts = new Map<string, string>();
let committed = Promise.withResolvers<void>();
/** Like a disabled composer: it shows the draft but takes no text. */
const disabled = new Set<string>();

function target(ownerKey: string, options: { readonly cleanup?: boolean } = {}): VoiceInputTarget {
  return {
    ownerKey,
    label: null,
    persistent: true,
    open: null,
    readDraft: () => {
      const text = drafts.get(ownerKey);
      return text === undefined ? null : { text, selection: { start: 0, end: 0 } };
    },
    commitDraft: (text) => {
      if (disabled.has(ownerKey)) return;
      drafts.set(ownerKey, text);
      committed.resolve();
    },
    accepts: () => !disabled.has(ownerKey),
    readContext: () => ({
      environmentId: ENVIRONMENT,
      projectName: null,
      projectId: null,
      scient: null,
      clientSettings: {
        ...DEFAULT_CLIENT_SETTINGS,
        speechLanguage: "en",
        voiceTranscriptCorrectionEnabled: options.cleanup === true,
      },
      cleanup: options.cleanup === true,
      cleanupPrepared: null,
      partialText: false,
    }),
  };
}

function reaches(session: VoiceInputSession, phase: VoiceInputState["phase"]): Promise<void> {
  return new Promise((resolve) => {
    const stop = session.subscribe(() => {
      if (session.state.phase !== phase) return;
      stop();
      resolve();
    });
  });
}

const sessions: VoiceInputSession[] = [];

function dictation(): VoiceInputSession {
  const session = new VoiceInputSession({
    prepared: null,
    grantId: "grant",
    cloudProvider: undefined,
    cloudModel: undefined,
    scient: { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
  });
  sessions.push(session);
  return session;
}

async function failedDictation(
  refused: string,
  options: { readonly cleanup?: boolean } = {},
): Promise<VoiceInputSession> {
  drafts.set("draft", "");
  engine.refuse.add(refused);
  const session = dictation();
  await session.start(target("draft", options));
  expect(session.state.phase).toBe("recording");
  speak();
  await session.stop();
  expect(session.state).toMatchObject({
    phase: "error",
    errorCode: "transcription-failed",
    errorAction: "retry",
  });
  expect(drafts.get("draft")).toBe("");
  engine.refuse.clear();
  return session;
}

const count = (word: string) => engine.sent.filter((sent) => sent === word).length;

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.cancel();
    session.dispose();
  }
  drafts.clear();
  disabled.clear();
  platforms.length = 0;
  cleanUp.mockClear();
  engine.sent = [];
  engine.refuse.clear();
  engine.hold.clear();
  engine.held = Promise.withResolvers<void>();
  capture.microphoneOpened = 0;
  committed = Promise.withResolvers<void>();
});

describe("a dictation piece that fails", () => {
  it("Retry sends only the failed piece again, from the saved audio, and joins the text in order", async () => {
    const session = await failedDictation("two");

    await session.start(target("draft"));

    expect(session.state.phase).toBe("idle");
    expect(drafts.get("draft")).toBe("one two three");
    expect([count("one"), count("two"), count("three")]).toEqual([1, 2, 1]);
    expect(capture.microphoneOpened).toBe(1);
  });

  it("Dismiss puts what was heard in the draft, sends nothing again and drops the queued Send", async () => {
    drafts.set("draft", "");
    engine.refuse.add("three");
    const session = dictation();
    await session.start(target("draft"));
    speak();
    const submit = vi.fn();
    const failed = reaches(session, "error");
    expect(session.queueSubmission("draft", submit)).toBe(true);
    await failed;
    engine.refuse.clear();

    const idle = reaches(session, "idle");
    session.cancel();
    await idle;

    expect(drafts.get("draft")).toBe("one two");
    expect(engine.sent).toEqual(["one", "two", "three"]);
    expect(submit).not.toHaveBeenCalled();
    // The saved audio is gone: another start records afresh.
    await session.start(target("draft"));
    expect(session.state.phase).toBe("recording");
    expect(capture.microphoneOpened).toBe(2);
  });

  it("dictating into another draft first leaves what was heard in the failed one", async () => {
    const session = await failedDictation("three");
    drafts.set("other", "");

    await session.start(target("other"));

    expect(drafts.get("draft")).toBe("one two");
    expect(session.state.phase).toBe("recording");
    expect(session.ownerKey).toBe("other");
  });

  it("keeps what was heard when its session goes away", async () => {
    const session = await failedDictation("three");

    session.dispose();
    await committed.promise;

    expect(drafts.get("draft")).toBe("one two");
  });

  it.each(["closed", "disposed"] as const)(
    "keeps what was heard when a Retry is %s before it finishes",
    async (ending) => {
      const session = await failedDictation("three");
      engine.hold.add("three");
      const retry = session.start(target("draft"));
      await engine.held.promise;
      expect(session.state.phase).toBe("transcribing");

      if (ending === "closed") session.cancel();
      else session.dispose();
      await retry;
      await committed.promise;

      expect(drafts.get("draft")).toBe("one two");
      expect(count("three")).toBe(2);
    },
  );

  it.each(["closed", "disposed"] as const)(
    "keeps what was heard when a Retry is %s while it waits to start, and the next press records afresh",
    async (ending) => {
      drafts.set("draft", "");
      engine.refuse.add("three");
      const session = dictation();
      await session.start(target("draft"));
      speak();
      // Retry is pressed as the failure is reported, while the failed recording's session is
      // still being released, and closed before it can start.
      let retried = false;
      let retry: Promise<void> | undefined;
      const stop = session.subscribe(() => {
        if (session.state.phase === "error" && !retried) {
          retried = true;
          engine.refuse.clear();
          retry = session.start(target("draft"));
        } else if (session.state.phase === "preparing" && retried) {
          stop();
          if (ending === "closed") session.cancel();
          else session.dispose();
        }
      });
      await session.stop();
      await retry;

      const platform = platforms[0]!;
      expect(drafts.get("draft")).toBe("one two");
      expect(platform.retainedAudioBytes).toBe(0);
      expect(platform.recovery()).toBeNull();
      if (ending === "disposed") return;
      expect(session.state.phase).toBe("idle");
      await session.start(target("draft"));
      expect(session.state.phase).toBe("recording");
      expect(capture.microphoneOpened).toBe(2);
      expect(count("three")).toBe(1);
    },
  );

  it("keeps what was heard when its editor moves to another draft before a Retry can start", async () => {
    drafts.set("draft", "");
    engine.refuse.add("three");
    const session = dictation();
    await session.start(target("draft"));
    speak();
    let retried = false;
    let retry: Promise<void> | undefined;
    const stop = session.subscribe(() => {
      if (session.state.phase === "error" && !retried) {
        retried = true;
        engine.refuse.clear();
        retry = session.start(target("draft"));
      } else if (session.state.phase === "preparing" && retried) {
        stop();
        // The editor shows another draft, and this one is no longer shown or stored.
        drafts.delete("draft");
        session.ownerChanged("draft");
      }
    });
    await session.stop();
    await retry;

    const platform = platforms[0]!;
    expect(platform.retainedAudioBytes).toBe(0);
    expect(platform.recovery()).toBeNull();
    drafts.set("draft", "");
    deliverDictationRecoveries(target("draft"));
    expect(drafts.get("draft")).toBe("one two");
    await session.start(target("draft"));
    expect(session.state.phase).toBe("recording");
    expect(count("three")).toBe(1);
  });

  it("Dismiss twice keeps what was heard once", async () => {
    const session = await failedDictation("three");

    session.cancel();
    session.cancel();
    await committed.promise;

    expect(drafts.get("draft")).toBe("one two");
    expect(session.state.phase).toBe("idle");
    expect(engine.sent).toEqual(["one", "two", "three"]);
  });

  it("holds what was heard while the composer is disabled and adds it once it can take text", async () => {
    const session = await failedDictation("three");
    disabled.add("draft");

    // A composer that turns disabled cancels the dictation, as useEnvironmentSpeechInput does.
    session.cancel();
    expect(session.state.phase).toBe("idle");
    expect(drafts.get("draft")).toBe("");
    deliverDictationRecoveries(target("draft"));
    expect(drafts.get("draft")).toBe("");

    disabled.delete("draft");
    deliverDictationRecoveries(target("other"));
    expect(drafts.get("draft")).toBe("");
    deliverDictationRecoveries(target("draft"));
    deliverDictationRecoveries(target("draft"));

    expect(drafts.get("draft")).toBe("one two");
    expect(engine.sent).toEqual(["one", "two", "three"]);
  });

  it("never sends incomplete text through the provider's clean-up", async () => {
    const session = await failedDictation("three", { cleanup: true });

    session.cancel();
    await committed.promise;

    expect(drafts.get("draft")).toBe("one two");
    expect(cleanUp).not.toHaveBeenCalled();
  });

  it("cleans up a Retry's whole transcript, as any finished dictation", async () => {
    const session = await failedDictation("three", { cleanup: true });

    await session.start(target("draft", { cleanup: true }));

    expect(drafts.get("draft")).toBe("PROVIDER REWRITE");
    expect(cleanUp).toHaveBeenCalledWith("one two three", expect.anything(), expect.anything());
  });

  it.each(["dismissed", "disposed"] as const)(
    "releases the audio kept for Retry once an early failure in a long recording is %s",
    async (ending) => {
      drafts.set("draft", "");
      engine.refuse.add("one");
      const session = dictation();
      await session.start(target("draft"));
      // The first piece fails for good; the recording goes on and its pieces wait for Retry.
      for (let piece = 0; piece < 4; piece += 1) {
        capture.feed!(tone(12));
        capture.feed!(new Float32Array(RATE));
      }
      await session.stop();
      expect(session.state.phase).toBe("error");
      const platform = platforms[0]!;
      // Four pieces of about 12.5 s at 16 kHz, four bytes a sample.
      expect(platform.retainedAudioBytes).toBeGreaterThan(4 * 12 * RATE * 4);

      if (ending === "dismissed") session.cancel();
      else session.dispose();

      expect(platform.retainedAudioBytes).toBe(0);
      expect(platform.recovery()).toBeNull();
    },
  );

  it.each(["closed", "disposed"] as const)(
    "releases the audio of a recording %s while its pieces are still being sent",
    async (ending) => {
      drafts.set("draft", "");
      engine.hold.add("one");
      const session = dictation();
      await session.start(target("draft"));
      for (let piece = 0; piece < 4; piece += 1) {
        capture.feed!(tone(12));
        capture.feed!(new Float32Array(RATE));
      }
      await engine.held.promise;
      const platform = platforms[0]!;
      // Four pieces of about 12.5 s at 16 kHz, four bytes a sample, none transcribed yet.
      expect(platform.retainedAudioBytes).toBeGreaterThan(4 * 12 * RATE * 4);

      if (ending === "closed") session.cancel();
      else session.dispose();

      await vi.waitFor(() => expect(platform.retainedAudioBytes).toBe(0));
      expect(drafts.get("draft")).toBe("");
    },
  );
});
