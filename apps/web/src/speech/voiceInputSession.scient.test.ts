import type {
  PreparedVoiceTranscription,
  VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { DEFAULT_CLIENT_SETTINGS, DictationError, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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
const engine = vi.hoisted(() => ({ sent: [] as string[], refuse: new Set<string>() }));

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
  ) => {
    const seconds = (target.input.audioBase64.length * 0.75 - 44) / 48_000;
    const word = seconds < 5 ? "three" : seconds < 13.75 ? "one" : "two";
    engine.sent.push(word);
    return engine.refuse.has(word)
      ? AsyncResult.failure(Cause.fail(new DictationError({ reason: "rate-limited" })))
      : AsyncResult.success({ text: word });
  },
}));

vi.mock("../scient/voice/microphoneAccess", () => ({
  requestDesktopMicrophonePermission: async () => ({ granted: true, canAskAgain: true }),
}));
vi.mock("../scient/voice/dictationSession", () => ({
  cleanUpTranscript: vi.fn(),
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

function target(ownerKey: string): VoiceInputTarget {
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
      drafts.set(ownerKey, text);
      committed.resolve();
    },
    readContext: () => ({
      environmentId: ENVIRONMENT,
      projectName: null,
      projectId: null,
      scient: null,
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, speechLanguage: "en" },
      cleanup: false,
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

async function failedDictation(refused: string): Promise<VoiceInputSession> {
  drafts.set("draft", "");
  engine.refuse.add(refused);
  const session = dictation();
  await session.start(target("draft"));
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
  engine.sent = [];
  engine.refuse.clear();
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
});
