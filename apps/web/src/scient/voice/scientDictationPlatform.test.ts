import { ChatGptDictationError } from "@t3tools/contracts/scient/chatGptDictation";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { type ChatGptDictationTarget, SIGN_IN_TO_DICTATE_MESSAGE } from "./chatGptDictation";
import type { ScientDictationContext, ScientDictationDestination } from "./dictationDestination";
import type { DictationRecoveryDraft } from "./dictationRecovery";
import {
  createScientDictationPlatform,
  dictationRequestLanguage,
  dictationSelection,
} from "./scientDictationPlatform";

type CapturePrepare = (
  options: { readonly signal: AbortSignal },
  canStream: () => boolean,
  recording: Promise<void>,
) => Promise<{
  readonly streaming?: {
    readonly feed: (pcm: Float32Array) => void;
    readonly finish: (options: { readonly signal: AbortSignal }) => Promise<string>;
  };
}>;

const capture = vi.hoisted(() => ({ prepare: null as CapturePrepare | null }));
const engine = vi.hoisted(() => ({
  requests: 0,
  first: Promise.withResolvers<void>(),
  selections: [] as unknown[],
  /** A refusal every request gets instead of a transcript. */
  refusal: null as Error | null,
}));
/** The environment's providers as the app lists them now; undefined while not listed yet. */
const listed = vi.hoisted(() => ({ providers: undefined as unknown[] | undefined, reads: 0 }));

vi.mock("../../speech/browserPcmCapture", () => ({
  createBrowserPcmCapture: (_input: unknown, prepare: CapturePrepare) => {
    capture.prepare = prepare;
    return {};
  },
}));

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_registry: unknown, _command: unknown, target: { input?: unknown }) => {
    engine.selections.push((target.input as { readonly selection?: unknown }).selection);
    engine.requests += 1;
    engine.first.resolve();
    if (engine.refusal) return AsyncResult.failure(Cause.fail(engine.refusal));
    return { _tag: "Success", value: { text: `piece${engine.requests}` } };
  },
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  readEnvironmentProviders: () => {
    listed.reads += 1;
    return listed.providers;
  },
}));

const ENVIRONMENT = EnvironmentId.make("environment-primary");
const CODEX = ProviderInstanceId.make("codex");
const RATE = 16_000;
const STILL_CHECKING = "ChatGPT is still checking its sign-in. Try again in a moment.";

function codex(id: string, auth: "unknown" | "authenticated" | "unauthenticated"): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "0.169.0",
    status: "ready",
    auth: auth === "authenticated" ? { status: auth, type: "chatgpt" } : { status: auth },
    checkedAt: "2026-12-18T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as ServerProvider;
}

/**
 * What the editor says when the mic is pressed while these sign-ins are still being checked: the
 * pinned connection, or those automatic could pick (`pinned` null). The earlier shape's
 * `instanceId` rides along, so older code reads the same press.
 */
function checking(
  eligible: readonly string[] | null,
  pinned: string | null,
): ScientDictationContext {
  return {
    chatGptInstanceId: null,
    chatGptUnavailableMessage: SIGN_IN_TO_DICTATE_MESSAGE,
    chatGptWait: "pending",
    chatGptTarget: {
      eligible: eligible === null ? null : eligible.map((id) => ProviderInstanceId.make(id)),
      active: null,
      instanceId: pinned === null ? null : ProviderInstanceId.make(pinned),
    } as ChatGptDictationTarget,
  };
}

/** What the editor says with this connection signed in. */
function signedIn(instanceId: string): ScientDictationContext {
  const id = ProviderInstanceId.make(instanceId);
  return {
    chatGptInstanceId: id,
    chatGptUnavailableMessage: "",
    chatGptTarget: { eligible: [id], active: null, instanceId: id } as ChatGptDictationTarget,
  };
}

const SIGNED_OUT: ScientDictationContext = {
  chatGptInstanceId: null,
  chatGptUnavailableMessage: SIGN_IN_TO_DICTATE_MESSAGE,
  chatGptWait: null,
};

/** A dictation into one draft, with the editor's context as `context` says when read. */
async function startDictation(
  destination: ScientDictationDestination,
  context: () => ScientDictationContext | null,
  options: {
    /** Holds the recording's vocabulary back until it resolves. */
    readonly vocabulary?: Promise<void>;
    readonly consent?: () => boolean;
  } = {},
) {
  const draft = {
    ownerKey: "draft",
    readContext: () => ({ environmentId: ENVIRONMENT }),
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: () => {},
  } as unknown as DictationRecoveryDraft;
  const platform = createScientDictationPlatform({
    destination,
    hasAudioConsent: options.consent ?? (() => true),
    getTranscriptionOptions: async () => {
      await options.vocabulary;
      return { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" };
    },
    getContext: context,
    getMicrophoneId: () => "",
    onLevel: () => {},
    onError: () => {},
    getDraft: () => draft,
    keptReport: () => () => {},
    retryDelaysMs: [0, 0],
  });
  const signal = new AbortController().signal;
  const prepared = await capture.prepare!({ signal }, () => true, Promise.resolve());
  engine.selections = [];
  engine.refusal = null;
  return {
    platform,
    feed: (seconds: number) => prepared.streaming!.feed(tone(seconds)),
    pause: (seconds: number) => prepared.streaming!.feed(new Float32Array(seconds * RATE)),
    finish: () => prepared.streaming!.finish({ signal }),
    // The recording T3's Retry names: this platform's first.
    retry: () =>
      (
        prepared as {
          transcribe: (uri: string, options: { signal: AbortSignal }) => Promise<string>;
        }
      ).transcribe("scient-dictation:1", { signal }),
  };
}

function tone(seconds: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = 0.2 * Math.sin((2 * Math.PI * 220 * index) / RATE);
  return samples;
}

describe("long dictation", () => {
  it("sends finished pieces while the recording continues, instead of keeping it all", async () => {
    createScientDictationPlatform({
      destination: { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
      hasAudioConsent: () => true,
      getTranscriptionOptions: () => ({
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "en",
      }),
      getContext: () => null,
      getMicrophoneId: () => "",
      onLevel: () => {},
      onError: () => {},
      getDraft: () => null,
      keptReport: () => () => {},
    });
    const signal = new AbortController().signal;
    const prepared = await capture.prepare!({ signal }, () => true, Promise.resolve());
    const streaming = prepared.streaming;
    expect(streaming).toBeDefined();

    streaming!.feed(tone(12));
    streaming!.feed(new Float32Array(RATE));
    // The first piece ends at that pause and is sent before the recording stops.
    await engine.first.promise;
    streaming!.feed(tone(2));

    await expect(streaming!.finish({ signal })).resolves.toBe("piece1 piece2");
    expect(engine.requests).toBe(2);
  });
});

describe("a ChatGPT sign-in still being checked", () => {
  it("records at once, and a piece cut while recording goes out once the sign-in is known", async () => {
    listed.providers = [codex("codex", "unknown")];
    const dictation = await startDictation({ kind: "chatgpt", environmentId: ENVIRONMENT }, () =>
      checking(["codex"], "codex"),
    );
    engine.first = Promise.withResolvers<void>();

    dictation.feed(12);
    // A second of silence ends the first piece, which waits for the sign-in while recording goes on.
    listed.reads = 0;
    dictation.pause(1);
    await vi.waitFor(() => expect(listed.reads).toBeGreaterThan(1));
    expect(engine.selections).toEqual([]);
    listed.providers = [codex("codex", "authenticated")];
    await engine.first.promise;
    dictation.feed(2);

    await expect(dictation.finish()).resolves.toMatch(/^piece\d+ piece\d+$/u);
    expect(engine.selections).toEqual([
      { kind: "chatgpt", instanceId: CODEX },
      { kind: "chatgpt", instanceId: CODEX },
    ]);
  });

  it("sends to the connection pinned when recording started, even once the pin changes", async () => {
    // Both are pinned in turn while their sign-ins are still being checked.
    let context = checking(["codex-a"], "codex-a");
    listed.providers = [codex("codex-a", "unknown"), codex("codex-b", "unknown")];
    const dictation = await startDictation(
      { kind: "chatgpt", environmentId: ENVIRONMENT },
      () => context,
    );

    context = signedIn("codex-b");
    listed.providers = [codex("codex-a", "authenticated"), codex("codex-b", "authenticated")];
    dictation.feed(1);

    await expect(dictation.finish()).resolves.toMatch(/^piece\d+$/u);
    expect(engine.selections).toEqual([
      { kind: "chatgpt", instanceId: ProviderInstanceId.make("codex-a") },
    ]);
  });

  it("leaves an Accounts engine dictating", async () => {
    listed.providers = [codex("codex", "unknown")];
    const starting = startDictation(
      { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
      () => checking(["codex"], null),
    );
    await expect(starting).resolves.toBeDefined();
    const dictation = await starting;

    dictation.feed(1);

    await expect(dictation.finish()).resolves.toMatch(/^piece\d+$/u);
    expect(engine.selections).toEqual([{ kind: "cloud", engineId: "deepgram" }]);
  });

  it("says the sign-in is still being checked, not to sign in, when it is unknown after the recording", async () => {
    listed.providers = [codex("codex", "unknown")];
    const dictation = await startDictation({ kind: "chatgpt", environmentId: ENVIRONMENT }, () =>
      checking(["codex"], "codex"),
    );

    dictation.feed(1);

    await expect(dictation.finish()).rejects.toMatchObject({
      code: "transcription-failed",
      message: STILL_CHECKING,
    });
    expect(dictation.platform.signInNeeded()).toBe(false);
    expect(dictation.platform.recovery()?.open).toBe(true);
    expect(engine.selections).toEqual([]);
  });

  it("keeps the recording when its connection turns out signed out, and Retry sends it once signed in", async () => {
    let context = checking(["codex"], "codex");
    listed.providers = [codex("codex", "unknown")];
    const dictation = await startDictation(
      { kind: "chatgpt", environmentId: ENVIRONMENT },
      () => context,
    );
    dictation.feed(1);
    context = SIGNED_OUT;
    listed.providers = [codex("codex", "unauthenticated")];

    const failed = { code: "transcription-failed", message: SIGN_IN_TO_DICTATE_MESSAGE };
    await expect(dictation.finish()).rejects.toMatchObject(failed);
    expect(dictation.platform.signInNeeded()).toBe(true);
    expect(dictation.platform.recovery()?.open).toBe(true);
    // Retry before signing in fails the same way and still keeps it.
    await expect(dictation.retry()).rejects.toMatchObject(failed);
    expect(dictation.platform.recovery()?.open).toBe(true);
    expect(engine.selections).toEqual([]);

    context = signedIn("codex");
    listed.providers = [codex("codex", "authenticated")];

    await expect(dictation.retry()).resolves.toMatch(/^piece\d+$/u);
    expect(engine.selections).toEqual([{ kind: "chatgpt", instanceId: CODEX }]);
  });
});

describe("what a press was for, frozen before anything is awaited", () => {
  it("sends to the connection pinned at the press, though the pin changed while its vocabulary loaded", async () => {
    let context = checking(["codex-a"], "codex-a");
    listed.providers = [codex("codex-a", "unknown"), codex("codex-b", "unknown")];
    const vocabulary = Promise.withResolvers<void>();
    const starting = startDictation(
      { kind: "chatgpt", environmentId: ENVIRONMENT },
      () => context,
      { vocabulary: vocabulary.promise },
    );
    context = signedIn("codex-b");
    listed.providers = [codex("codex-a", "authenticated"), codex("codex-b", "authenticated")];
    vocabulary.resolve();
    const dictation = await starting;

    dictation.feed(1);

    await expect(dictation.finish()).resolves.toMatch(/^piece\d+$/u);
    expect(engine.selections).toEqual([
      { kind: "chatgpt", instanceId: ProviderInstanceId.make("codex-a") },
    ]);
  });

  it("keeps the audio when the sign-out lands while its vocabulary loads", async () => {
    let context = checking(["codex"], "codex");
    listed.providers = [codex("codex", "unknown")];
    const vocabulary = Promise.withResolvers<void>();
    const starting = startDictation(
      { kind: "chatgpt", environmentId: ENVIRONMENT },
      () => context,
      { vocabulary: vocabulary.promise },
    );
    context = SIGNED_OUT;
    listed.providers = [codex("codex", "unauthenticated")];
    vocabulary.resolve();

    await expect(starting).resolves.toBeDefined();
    const dictation = await starting;
    dictation.feed(1);
    await expect(dictation.finish()).rejects.toMatchObject({
      code: "transcription-failed",
      message: SIGN_IN_TO_DICTATE_MESSAGE,
    });
    expect(dictation.platform.signInNeeded()).toBe(true);
    expect(dictation.platform.retainedAudioBytes).toBeGreaterThan(0);
  });

  it("retries only among the connections automatic could pick at the press, never one added since", async () => {
    listed.providers = [codex("codex-a", "unknown"), codex("codex-b", "unknown")];
    const dictation = await startDictation({ kind: "chatgpt", environmentId: ENVIRONMENT }, () =>
      checking(["codex-a", "codex-b"], null),
    );
    dictation.feed(1);
    await expect(dictation.finish()).rejects.toMatchObject({ message: STILL_CHECKING });

    // A and B are gone; C, signed in, took their place.
    listed.providers = [codex("codex-c", "authenticated")];

    await expect(dictation.retry()).rejects.toMatchObject({
      code: "transcription-failed",
      message: SIGN_IN_TO_DICTATE_MESSAGE,
    });
    expect(engine.selections).toEqual([]);
    expect(dictation.platform.signInNeeded()).toBe(true);
    expect(dictation.platform.recovery()?.open).toBe(true);
  });
});

describe("one connection decides readiness and the send", () => {
  it("sends a Retry to the frozen connection that can take it now, not the one an earlier try used", async () => {
    listed.providers = [codex("codex-a", "unknown"), codex("codex-b", "unknown")];
    const dictation = await startDictation({ kind: "chatgpt", environmentId: ENVIRONMENT }, () =>
      checking(["codex-a", "codex-b"], null),
    );
    // A signs in first and takes every try; each fails on the way.
    listed.providers = [codex("codex-a", "authenticated"), codex("codex-b", "unknown")];
    engine.refusal = new Error("The connection dropped.");
    dictation.feed(1);
    await expect(dictation.finish()).rejects.toBeDefined();
    expect(engine.selections).toEqual([
      { kind: "chatgpt", instanceId: "codex-a" },
      { kind: "chatgpt", instanceId: "codex-a" },
      { kind: "chatgpt", instanceId: "codex-a" },
    ]);

    // A is gone and B, frozen at the press too, is signed in.
    listed.providers = [codex("codex-b", "authenticated")];
    engine.refusal = null;
    engine.selections = [];

    await expect(dictation.retry()).resolves.toMatch(/^piece/);
    expect(engine.selections).toEqual([{ kind: "chatgpt", instanceId: "codex-b" }]);
  });
});

describe("one rule for a refusal that needs a sign-in", () => {
  it("offers a sign-in when the engine refuses a connection that was ready at the press", async () => {
    listed.providers = [codex("codex", "authenticated")];
    const dictation = await startDictation({ kind: "chatgpt", environmentId: ENVIRONMENT }, () =>
      signedIn("codex"),
    );
    engine.refusal = new ChatGptDictationError({ reason: "signed-out" });

    dictation.feed(1);

    await expect(dictation.finish()).rejects.toMatchObject({ code: "transcription-failed" });
    expect(dictation.platform.signInNeeded()).toBe(true);
    expect(dictation.platform.recovery()?.open).toBe(true);
  });
});

describe("audio consent", () => {
  it("sends nothing once consent is withdrawn while a piece waits for the sign-in", async () => {
    let consent = true;
    listed.providers = [codex("codex", "unknown")];
    const dictation = await startDictation(
      { kind: "chatgpt", environmentId: ENVIRONMENT },
      () => checking(["codex"], "codex"),
      { consent: () => consent },
    );
    dictation.feed(12);
    listed.reads = 0;
    dictation.pause(1);
    await vi.waitFor(() => expect(listed.reads).toBeGreaterThan(1));

    consent = false;
    listed.providers = [codex("codex", "authenticated")];

    await expect(dictation.finish()).rejects.toMatchObject({ code: "cancelled" });
    expect(engine.selections).toEqual([]);
  });
});

describe("dictation engine routes", () => {
  it("sends a cloud engine choice to that engine, whatever ChatGPT sign-in exists", () => {
    expect(
      dictationSelection(
        { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "cloud", engineId: "deepgram" });
    expect(
      dictationSelection({ kind: "engine", environmentId: ENVIRONMENT, engineId: "openai" }, null),
    ).toEqual({ kind: "cloud", engineId: "openai" });
  });

  it("sends ChatGPT to the signed-in provider", () => {
    expect(
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "chatgpt", instanceId: CODEX });
  });

  it("explains why ChatGPT cannot transcribe without a sign-in", () => {
    expect(() =>
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: null, chatGptUnavailableMessage: "Sign in to ChatGPT in Codex." },
      ),
    ).toThrow(
      expect.objectContaining({ code: "unavailable", message: "Sign in to ChatGPT in Codex." }),
    );
    expect(() => dictationSelection({ kind: "chatgpt", environmentId: ENVIRONMENT }, null)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );
  });

  it("names a supported language and leaves the rest to automatic detection", () => {
    expect(dictationRequestLanguage("he-IL")).toBe("he");
    expect(dictationRequestLanguage("en_US")).toBe("en");
    expect(dictationRequestLanguage("auto")).toBeUndefined();
  });
});
