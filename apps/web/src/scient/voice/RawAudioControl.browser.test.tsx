import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DEFAULT_CLIENT_SETTINGS, type EnvironmentId } from "@t3tools/contracts";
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

function inkedLevel(container: HTMLElement) {
  const canvas = container.querySelector("canvas");
  if (!canvas) return null;
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  let alpha = 0;
  for (let index = 3; index < data.length; index += 4) alpha += data[index]!;
  return alpha;
}

it("draws the microphone level while it records", async () => {
  const rawAudioKey = "t3code:voice-raw-audio:v1";
  localStorage.setItem(rawAudioKey, "true");
  chooseAudioDestination({ kind: "environment", environmentId: ENVIRONMENT as EnvironmentId });
  try {
    await using screen = await render(
      <div className="flex w-96 items-center">
        <RawAudioControl
          environmentId={ENVIRONMENT as EnvironmentId}
          projectId={null}
          ownerKey="composer"
          disabled={false}
          presented
          shortcut={{ keybindings: [], terminalOpen: false, modelPickerOpen: false }}
          onBusyChange={() => {}}
          attachAudio={async () => {}}
        />
      </div>,
    );
    await screen.getByRole("button", { name: "Record audio" }).click();
    await expect.element(screen.getByRole("button", { name: "Stop voice input" })).toBeVisible();
    await expect.poll(() => inkedLevel(screen.container)).toBeGreaterThan(0);
    const silent = inkedLevel(screen.container)!;

    await act(() => {
      for (let index = 0; index < 12; index += 1) mocks.onLevel?.(0.9);
    });

    // The bars rise with the voice.
    await expect.poll(() => inkedLevel(screen.container)).toBeGreaterThan(silent);
  } finally {
    localStorage.removeItem(rawAudioKey);
    chooseAudioDestination(null);
  }
});
