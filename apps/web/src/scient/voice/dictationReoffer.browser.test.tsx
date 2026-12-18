import type { PreparedVoiceTranscription } from "@t3tools/client-runtime/voice-input";
import {
  type CloudDictationChoice,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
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

const PRIMARY = EnvironmentId.make("primary-env");

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as ReturnType<typeof useEnvironmentSpeechInput>,
  /** The Accounts engines the environment lists. */
  engines: [] as CloudDictationChoice[],
  /** Microphones opened: by the ChatGPT or engine capture, or by this computer's model. */
  opened: [] as string[],
  draft: "",
}));

// The ChatGPT and engine recording, without a real microphone.
vi.mock("../../speech/browserPcmCapture", () => ({
  createBrowserPcmCapture: (
    _input: unknown,
    prepare: (
      options: { readonly signal: AbortSignal },
      canStream: () => boolean,
      recording: Promise<void>,
    ) => Promise<PreparedVoiceTranscription>,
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
      prepare: (options: { readonly signal: AbortSignal }) =>
        prepare(options, () => true, Promise.resolve()),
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
  runAtomCommand: async (_registry: unknown, _command: unknown, target: { input?: unknown }) =>
    target.input === undefined
      ? AsyncResult.success(mocks.engines)
      : AsyncResult.success({ text: "dictated" }),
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
// This computer runs the primary environment, which dictates; no agent is signed in to ChatGPT.
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "primary-env",
  useEnvironmentProviders: () => new Map(),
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
}));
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
  useClientSettings: (selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
}));
vi.mock("../../components/sidebar/mainAppLocation", () => ({
  useCloseAppModal: () => () => Promise.resolve(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

/** A composer's mic and the pill it shows for a failed dictation. */
function Composer() {
  const voice = useEnvironmentSpeechInput({
    environmentId: PRIMARY,
    ownerKey: "draft",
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

/** Starts each test with this saved choice and nothing recorded. */
function choose(destination: Parameters<typeof chooseAudioDestination>[0]) {
  mocks.engines = [];
  mocks.opened = [];
  mocks.draft = "";
  chooseAudioDestination(destination);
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
  choose({ kind: "engine", environmentId: PRIMARY, engineId: "speech" });
  mocks.engines = [
    { id: "speech", model: "whisper-1", origin: "https://api.openai.com", uploadConsent: true },
  ];
  await using _screen = await render(
    <>
      <Composer />
      <DictationOffer />
    </>,
  );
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
