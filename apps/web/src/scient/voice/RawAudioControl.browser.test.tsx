import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { act, render } from "../../../test/render";
import type { createBrowserVoiceInputPlatform } from "../../speech/browserVoiceInput";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { RawAudioControl } from "./RawAudioControl";

const ENVIRONMENT = "env-a";

const mocks = vi.hoisted(() => ({
  onLevel: undefined as ((level: number) => void) | undefined,
  prepared: new Map<string, unknown>(),
}));

vi.mock("../../state/session", () => ({
  environmentSession: {},
  useEnvironmentScope: () => true,
  usePreparedConnection: (environmentId: string | null) => {
    if (environmentId !== ENVIRONMENT) return Option.none();
    let prepared = mocks.prepared.get(environmentId);
    if (!prepared) {
      prepared = { environmentId, label: environmentId };
      mocks.prepared.set(environmentId, prepared);
    }
    return Option.some(prepared);
  },
}));
vi.mock("../../state/clientHostEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { clientHostEnvironmentAtom: Atom.family(() => Atom.make(false)) };
});
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => ENVIRONMENT,
}));
vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationAtom: (environmentId: string) =>
        Atom.make(
          environmentId === ENVIRONMENT
            ? {
                connection: { phase: "connected" },
                entry: { target: { label: environmentId } },
                serverConfig: {
                  environment: {
                    capabilities: { voiceTranscription: true, cloudVoiceTranscription: false },
                  },
                },
              }
            : null,
        ),
    },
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
vi.mock("../transcription/readDictationWords", () => ({
  readDictationWords: async () => ({ words: [], hints: [] }),
}));
vi.mock("../../speech/runEnvironmentSpeech", () => ({ runEnvironmentSpeech: Effect.runPromise }));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../speech/appleSpeech", () => ({ useAppleSpeechLocales: () => [] }));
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
// The platform is the microphone: it reports levels through `onLevel` while recording.
vi.mock("../../speech/browserVoiceInput", () => {
  const platform = (
    input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
  ) => {
    mocks.onLevel = input.onLevel;
    return {
      recorder: {
        uri: "blob:recording",
        prepareToRecordAsync: async () => {},
        record() {},
        stop: async () => {},
      },
      transcriber: {
        prepare: async () => ({ locale: "en", transcribe: async () => "" }),
      },
      cancelRecording() {},
      deleteRecording() {},
    };
  };
  return {
    createAppleSpeechVoiceInputPlatform: platform,
    createBrowserVoiceInputPlatform: platform,
  };
});

function waveformBarHeights(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[role="status"] [aria-hidden="true"] > span'),
    (bar) => bar.getBoundingClientRect().height,
  );
}

it("draws the microphone level in the recording waveform", async () => {
  const rawAudioKey = "t3code:voice-raw-audio:v1";
  localStorage.setItem(rawAudioKey, "true");
  chooseAudioDestination({ kind: "environment", environmentId: ENVIRONMENT as EnvironmentId });
  try {
    await using screen = await render(
      <RawAudioControl
        environmentId={ENVIRONMENT as EnvironmentId}
        projectId={null}
        ownerKey="composer"
        disabled={false}
        presented
        shortcut={{ keybindings: [], terminalOpen: false, isModelPickerOpen: () => false }}
        onBusyChange={() => {}}
        attachAudio={async () => {}}
      />,
    );
    await screen.getByRole("button", { name: "Record audio" }).click();
    await expect.element(screen.getByRole("button", { name: "Finish voice input" })).toBeVisible();
    const silent = waveformBarHeights(screen.container);
    expect(silent.length).toBeGreaterThan(1);
    expect(new Set(silent).size).toBe(1);

    await act(() => mocks.onLevel?.(0.9));

    // The newest bar rises with the voice; the older ones still show the silence before it.
    await expect
      .poll(() => waveformBarHeights(screen.container).at(-1))
      .toBeGreaterThan(silent[0]! * 3);
  } finally {
    localStorage.removeItem(rawAudioKey);
    chooseAudioDestination(null);
  }
});
