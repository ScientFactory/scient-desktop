import type { PreparedVoiceTranscription } from "@t3tools/client-runtime/voice-input";
import {
  type CloudDictationChoice,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { VoiceInputErrorPill } from "../../components/chat/VoiceInputErrorPill";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { DictationOffer } from "./DictationOffer";
import { refreshDictationEngines } from "./scientDictationPlatform";

const PRIMARY = EnvironmentId.make("primary-env");

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as ReturnType<typeof useEnvironmentSpeechInput>,
  /** The Accounts engines the environment lists, once `listed` resolves. */
  engines: [] as CloudDictationChoice[],
  listed: Promise.resolve(),
  /** Microphones opened: by the ChatGPT or engine capture, or by this computer's model. */
  opened: [] as string[],
  /** The engine each dictated piece was sent to. */
  dictated: [] as unknown[],
  /** The ChatGPT or engine recording, which a test feeds audio. */
  streaming: null as { readonly feed: (pcm: Float32Array) => void } | null,
  draft: "",
  /** Each environment's providers; one missing from the map has not been listed yet. */
  providers: new Map<string, unknown[]>() as ReadonlyMap<string, unknown[]>,
  providerListeners: new Set<() => void>(),
  pinned: null as string | null,
}));

// The ChatGPT and engine recording, without a real microphone.
vi.mock("../../speech/browserPcmCapture", () => ({
  createBrowserPcmCapture: (
    _input: unknown,
    prepare: (
      options: { readonly signal: AbortSignal },
      canStream: () => boolean,
      recording: Promise<void>,
    ) => Promise<
      PreparedVoiceTranscription & {
        readonly streaming?: { readonly feed: (pcm: Float32Array) => void };
      }
    >,
  ) => ({
    recorder: {
      uri: null,
      prepareToRecordAsync: async () => {
        mocks.opened.push("scient");
      },
      record: () => {},
      stop: async () => {},
    },
    cancelRecording: () => {},
    deleteRecording: () => {},
    transcriber: {
      prepare: async (options: { readonly signal: AbortSignal }) => {
        const prepared = await prepare(options, () => true, Promise.resolve());
        mocks.streaming = prepared.streaming ?? null;
        return prepared;
      },
    },
  }),
}));
// This computer's model.
vi.mock("../../speech/browserVoiceInput", () => ({
  createAppleSpeechVoiceInputPlatform: () => ({}),
  createBrowserVoiceInputPlatform: (input: {
    readonly prepared: { readonly environmentId: string };
  }) => ({
    recorder: {
      uri: "blob:local",
      prepareToRecordAsync: async () => {
        mocks.opened.push(input.prepared.environmentId);
      },
      record: () => {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({ locale: "en", transcribe: async () => "dictated" }),
    },
    cancelRecording: () => {},
    deleteRecording: () => {},
  }),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_registry: unknown, _command: unknown, target: { input?: unknown }) => {
    if (target.input !== undefined) {
      mocks.dictated.push((target.input as { readonly selection: unknown }).selection);
      return AsyncResult.success({ text: "dictated" });
    }
    const engines = mocks.engines;
    await mocks.listed;
    return AsyncResult.success(engines);
  },
}));
vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  getEnvironmentSpeechStatus: () =>
    Effect.succeed({
      supported: true,
      state: "ready",
      modelId: "test-model",
      model: "Test",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "auto",
      benchmarkTier: "accelerated",
      modelUnloadTimeout: "min_15",
      gpuDevices: [],
    }),
}));
vi.mock("../../speech/runEnvironmentSpeech", () => ({ runEnvironmentSpeech: Effect.runPromise }));
vi.mock("./microphoneAccess", () => ({
  requestDesktopMicrophonePermission: async () => ({ granted: true, canAskAgain: true }),
}));
vi.mock("./dictationSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./dictationSession")>()),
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
vi.mock("../../state/session", () => {
  const prepared = new Map<string, unknown>();
  return {
    useEnvironmentScope: () => true,
    usePreparedConnection: (environmentId: string | null) => {
      if (!environmentId) return Option.none();
      if (!prepared.has(environmentId))
        prepared.set(environmentId, { environmentId, label: environmentId });
      return Option.some(prepared.get(environmentId));
    },
  };
});
// This computer runs the primary environment, which dictates.
vi.mock("../../state/environments", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.providerListeners.add(listener);
    return () => mocks.providerListeners.delete(listener);
  };
  return {
    usePrimaryEnvironmentId: () => "primary-env",
    useEnvironmentProviders: () => useSyncExternalStore(subscribe, () => mocks.providers),
    readEnvironmentProviders: (environmentId: string) => mocks.providers.get(environmentId),
    useEnvironment: (environmentId: string | null) =>
      environmentId === "primary-env"
        ? {
            environmentId,
            serverConfig: {
              environment: {
                capabilities: {
                  voiceTranscription: true,
                  cloudVoiceTranscription: false,
                  catalogDictation: {},
                },
              },
            },
          }
        : null,
  };
});
vi.mock("../../state/clientHostEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    clientHostEnvironmentAtom: Atom.family(() => Atom.make(false)),
    useIsClientHostEnvironment: (environmentId: string | null) => environmentId === "primary-env",
  };
});
vi.mock("../../hooks/useSettings", () => ({
  updateClientSettings: vi.fn(),
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useClientSettings: (selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) => {
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      voiceChatGptInstanceId: mocks.pinned === null ? null : ProviderInstanceId.make(mocks.pinned),
    };
    return selector ? selector(settings) : settings;
  },
}));
vi.mock("../../components/sidebar/mainAppLocation", () => ({
  useCloseAppModal: () => () => Promise.resolve(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

/** A composer's mic and the pill it shows for a failed dictation. */
function Composer({ ownerKey = "draft" }: { readonly ownerKey?: string }) {
  const voice = useEnvironmentSpeechInput({
    environmentId: PRIMARY,
    ownerKey,
    offerSetup: true,
    readDraft: () => ({
      text: mocks.draft,
      selection: { start: mocks.draft.length, end: mocks.draft.length },
    }),
    commitDraft: (text) => {
      mocks.draft = text;
    },
  });
  useLayoutEffect(() => {
    mocks.voice = voice;
  });
  return (
    <div className="pt-64">
      <button type="button" onClick={() => void voice.start()}>
        Dictate
      </button>
      {voice.state.phase === "error" ? (
        <VoiceInputErrorPill
          error={voice.state.error}
          errorAction={voice.state.errorAction}
          errorCode={voice.state.errorCode}
          onRetry={() => void voice.start()}
          onDismiss={voice.cancel}
        />
      ) : null}
    </div>
  );
}

/** Starts each test with this saved choice and nothing recorded; no agent is signed in to ChatGPT. */
function choose(destination: Parameters<typeof chooseAudioDestination>[0]) {
  mocks.engines = [];
  mocks.listed = Promise.resolve();
  mocks.opened = [];
  mocks.dictated = [];
  mocks.streaming = null;
  mocks.draft = "";
  mocks.pinned = null;
  setProviders([]);
  chooseAudioDestination(destination);
}

/** Lists the primary environment's providers; undefined while they are not listed yet. */
function setProviders(providers: readonly ServerProvider[] | undefined) {
  mocks.providers = providers ? new Map([["primary-env", [...providers]]]) : new Map();
  for (const listener of mocks.providerListeners) listener();
}

function codex(auth: ServerProvider["auth"]["status"], instanceId = "codex"): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: "codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: auth === "authenticated" ? { status: auth, type: "chatgpt" } : { status: auth },
    checkedAt: "2026-12-18T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
}

const ENGINE = { kind: "engine", environmentId: PRIMARY, engineId: "speech" } as const;
const READY_ENGINE: CloudDictationChoice = {
  id: "speech",
  model: "whisper-1",
  origin: "https://api.openai.com",
  uploadConsent: true,
};

function savedChoice(): unknown {
  return JSON.parse(localStorage.getItem("t3code:voice-audio-grant:v1") ?? "null")?.destination;
}

it.each([
  ["ChatGPT has no sign-in", { kind: "chatgpt", environmentId: PRIMARY }],
  ["its Accounts engine is gone", { kind: "engine", environmentId: PRIMARY, engineId: "gone" }],
] as const)(
  "asks where to dictate when the saved choice cannot run because %s, then records on this computer",
  async (_, destination) => {
    choose(destination);
    await using _screen = await render(
      <>
        <Composer />
        <DictationOffer />
      </>,
    );
    // The engines were listed when the composer showed, before the press.
    await act(() => refreshDictationEngines(PRIMARY));
    await page.getByRole("button", { name: "Dictate", exact: true }).click();

    await expect.element(page.getByRole("dialog", { name: "Dictate with" })).toBeVisible();
    expect(mocks.opened).toEqual([]);
    await page.getByRole("button", { name: "This computer" }).click();

    await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
    expect(mocks.opened).toEqual(["primary-env"]);
    expect(mocks.voice.transcriptionEnvironmentId).toBe("primary-env");
    expect(page.getByRole("status").elements()).toEqual([]);
    await act(() => mocks.voice.cancel());
  },
);

it("records with a working Accounts engine without asking", async () => {
  choose(ENGINE);
  mocks.engines = [READY_ENGINE];
  await using _screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await act(() => refreshDictationEngines(PRIMARY));
  await act(() => mocks.voice.start());

  expect(mocks.voice.state.phase).toBe("recording");
  expect(mocks.opened).toEqual(["scient"]);
  expect(page.getByRole("dialog", { name: "Dictate with" }).elements()).toEqual([]);
  await act(() => mocks.voice.cancel());
});

it("names a destination that cannot run and leads to Transcription settings, not Record again", async () => {
  choose({ kind: "chatgpt", environmentId: PRIMARY });
  // No window layer here can show the offer, so the press fails where the person can see why.
  await using screen = await render(<Composer />);
  await act(() => mocks.voice.start());

  await expect.element(page.getByText("Voice input unavailable")).toBeVisible();
  expect(page.getByRole("button", { name: "Record again" }).elements()).toEqual([]);
  expect(mocks.opened).toEqual([]);
  await page.getByRole("button", { name: "Open voice settings" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/transcription"),
  );
});

it("opens the mic at once when the engines take a while to list, so a held shortcut keeps its speech", async () => {
  choose(ENGINE);
  mocks.engines = [READY_ENGINE];
  await using _screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await act(() => refreshDictationEngines(PRIMARY));
  const listing = Promise.withResolvers<void>();
  mocks.listed = listing.promise;

  // Held as the dictation shortcut does, and released while the engines are still being listed.
  const starting = mocks.voice.start();
  const held = mocks.voice.bindRecording();
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
  expect(mocks.opened).toEqual(["scient"]);
  await act(() => starting.then(() => held.stop()));

  expect(mocks.voice.state.phase).not.toBe("recording");
  listing.resolve();
  await act(() => refreshDictationEngines(PRIMARY));
});

it.each(["before", "after"] as const)(
  "keeps recording a choice made in the offer when a held shortcut is released %s it",
  async (release) => {
    choose({ kind: "chatgpt", environmentId: PRIMARY });
    await using _screen = await render(
      <>
        <Composer />
        <DictationOffer />
      </>,
    );
    // The shortcut acts on the focused editor, beside which the offer shows.
    page.getByRole("button", { name: "Dictate", exact: true }).element().focus();
    const starting = mocks.voice.start();
    const held = mocks.voice.bindRecording();
    // Its release stops what the press started, once the press is done.
    const releaseHold = () => starting.then(() => held.stop());
    await expect.element(page.getByRole("dialog", { name: "Dictate with" })).toBeVisible();

    const released = release === "before" ? releaseHold() : null;
    await page.getByRole("button", { name: "This computer" }).click();
    await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
    await act(() => released ?? releaseHold());

    expect(mocks.voice.state.phase).toBe("recording");
    expect(mocks.opened).toEqual(["primary-env"]);
    await act(() => mocks.voice.cancel());
  },
);

it("records while the ChatGPT sign-in is still being checked and sends to it once known", async () => {
  choose({ kind: "chatgpt", environmentId: PRIMARY });
  setProviders([codex("unknown")]);
  await using _screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await page.getByRole("button", { name: "Dictate", exact: true }).click();

  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
  expect(page.getByRole("dialog", { name: "Dictate with" }).elements()).toEqual([]);
  mocks.streaming?.feed(new Float32Array(16_000).fill(0.1));
  await act(() => setProviders([codex("authenticated")]));
  await act(() => mocks.voice.stop());

  await vi.waitFor(() => expect(mocks.draft).toBe("dictated"));
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
});

it("keeps a recording whose ChatGPT sign-in turns out signed out, for Retry once signed in", async () => {
  choose({ kind: "chatgpt", environmentId: PRIMARY });
  setProviders([codex("unknown")]);
  await using screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
  mocks.streaming?.feed(new Float32Array(16_000).fill(0.1));
  await act(() => setProviders([codex("unauthenticated")]));
  await act(() => mocks.voice.stop());

  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("error"));
  expect(mocks.voice.state.errorCode).toBe("transcription-failed");
  await expect.element(page.getByText("Transcription failed")).toBeVisible();
  // Retry before signing in fails the same way and still keeps the recording.
  await page.getByRole("button", { name: "Retry transcription" }).click();
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("error"));
  expect(mocks.voice.state.errorCode).toBe("transcription-failed");
  await page.getByRole("button", { name: "Sign in to ChatGPT" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/providers"),
  );
  expect(mocks.dictated).toEqual([]);

  await act(() => setProviders([codex("authenticated")]));
  await page.getByRole("button", { name: "Retry transcription" }).click();

  await vi.waitFor(() => expect(mocks.draft).toBe("dictated"));
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
  expect(mocks.opened).toEqual(["scient"]);
});

it("shows ChatGPT in an open offer once its sign-in turns out ready", async () => {
  choose({ kind: "engine", environmentId: PRIMARY, engineId: "gone" });
  setProviders([codex("unauthenticated")]);
  await using _screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await act(() => refreshDictationEngines(PRIMARY));
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Sign in to ChatGPT" })).toBeVisible();

  await act(() => setProviders([codex("authenticated")]));

  await expect.element(page.getByRole("button", { name: "ChatGPT", exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "Sign in to ChatGPT" }).elements()).toEqual([]);
  await page.getByRole("button", { name: "ChatGPT", exact: true }).click();
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("recording"));
  expect(savedChoice()).toEqual({ kind: "chatgpt", environmentId: PRIMARY });
  await act(() => mocks.voice.cancel());
});

it("leads a ChatGPT connection pinned in Transcription settings, and since removed, back there", async () => {
  choose({ kind: "chatgpt", environmentId: PRIMARY });
  mocks.pinned = "codex-removed";
  setProviders([codex("authenticated")]);
  await using screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await page.getByRole("button", { name: "Dictate", exact: true }).click();

  await expect.element(page.getByRole("button", { name: "ChatGPT connection" })).toBeVisible();
  expect(page.getByRole("button", { name: "Sign in to ChatGPT" }).elements()).toEqual([]);
  await page.getByRole("button", { name: "ChatGPT connection" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/transcription"),
  );
  expect(screen.router?.state.location.hash).toBe("voice-cloud");
  expect(mocks.opened).toEqual([]);
});

it.each([
  ["shows another draft", <Composer key="other" ownerKey="other" />],
  ["unmounts", null],
])("closes the offer, saving nothing, when its editor %s", async (_, next) => {
  choose({ kind: "chatgpt", environmentId: PRIMARY });
  await using screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect.element(page.getByRole("dialog", { name: "Dictate with" })).toBeVisible();

  await screen.rerender(
    <>
      {next}
      <DictationOffer />
    </>,
  );

  await expect.element(page.getByRole("dialog", { name: "Dictate with" })).not.toBeInTheDocument();
  expect(savedChoice()).toEqual({ kind: "chatgpt", environmentId: PRIMARY });
  expect(mocks.opened).toEqual([]);
});
