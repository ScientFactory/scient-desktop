import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { VOICE_AUDIO_GRANT_STORAGE_KEY } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type EnvironmentSpeechStatus } from "@t3tools/contracts/speech";
import { type ReactNode, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { DictationChoices, SpeechModelsSection } from "./DictationChoices";

const server = vi.hoisted(() => ({
  selected: "model-a",
  // The environment on the machine this browser runs on; null when the primary is remote.
  host: "environment-local" as string | null,
}));

vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  selectEnvironmentSpeechModel: (_prepared: unknown, modelId: string) => ({ select: modelId }),
}));
vi.mock("../../speech/runEnvironmentSpeech", () => ({
  runEnvironmentSpeech: async (request: { readonly select?: string }) => {
    if (request.select) server.selected = request.select;
    return null;
  },
}));
vi.mock("../../speech/appleSpeech", () => ({ useAppleSpeechLocales: () => [] }));
vi.mock("../../speech/useEnvironmentSpeechInput", () => ({ APPLE_SPEECH_LABEL: "Apple Speech" }));
vi.mock("./cloudDictation", () => ({
  useCloudRecordingChoices: () => ({ choices: [], choose: vi.fn(), loading: false }),
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/clientHostEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    clientHostEnvironmentAtom: (environmentId: string | null) =>
      Atom.make(environmentId !== null && environmentId === server.host),
  };
});
// A plain row: the real one reads settings scopes from a live environment.
vi.mock("../../components/settings/settingsLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../components/settings/settingsLayout")>()),
  SettingsRow: ({ control }: { readonly control: ReactNode }) => <div>{control}</div>,
}));
vi.mock("../../components/settings/CloudVoiceConfiguration", () => ({
  CloudVoiceConfiguration: () => null,
}));

const LOCAL = EnvironmentId.make("environment-local");
const PREPARED = { environmentId: LOCAL } as PreparedConnection;

function statusFor(modelId: string) {
  return { supported: true, modelId } as EnvironmentSpeechStatus;
}

const INSTALLED = [
  { id: "model-a", name: "Model A", state: "installed" },
  { id: "model-b", name: "Model B", state: "installed" },
];

/** The catalog the settings panel passes: `run` refreshes the environment's status after work. */
function Choices({ models = INSTALLED }: { readonly models?: readonly object[] }) {
  const [status, setStatus] = useState(statusFor(server.selected));
  const [pending, setPending] = useState(false);
  const catalog = {
    models,
    status,
    loading: false,
    run: async (_label: string, work: () => Promise<unknown>) => {
      await work().catch(() => undefined);
      setStatus(statusFor(server.selected));
    },
    controlsDisabled: false,
    canCancel: true,
    requestedDownload: null,
  } as unknown as ReturnType<typeof useVoiceModels>;
  return (
    <DictationChoices
      catalog={catalog}
      localPrepared={PREPARED}
      chatGptSignedIn={false}
      environmentId={LOCAL}
      pending={pending}
      onPendingChange={setPending}
    />
  );
}

/** Undoes what a test saved or changed on the fake server. */
function cleanUp(): Disposable {
  return {
    [Symbol.dispose]() {
      window.localStorage.clear();
      server.selected = "model-a";
      server.host = LOCAL;
    },
  };
}

/** The chosen destination, removed when the test ends. */
function chosenLocalDestination(): Disposable {
  chooseAudioDestination({ kind: "environment", environmentId: LOCAL });
  return cleanUp();
}

const AVAILABLE_ONLY = [{ id: "model-a", name: "Model A", state: "available" }];
const DOWNLOAD_ENTRY = "This computer: download a model…";

it("shows the local model just chosen, not the one selected before", async () => {
  using _destination = chosenLocalDestination();
  await using _screen = await render(<Choices />);
  const menu = page.getByRole("combobox", { name: "Dictate with" });
  await expect.element(menu).toHaveTextContent("Model A");

  await menu.click();
  await page.getByRole("option", { name: "Model B" }).click();

  await expect.element(menu).toHaveTextContent("Model B");
  expect(server.selected).toBe("model-b");
});

it("offers this computer with a model download while no local model is installed", async () => {
  using _cleanUp = cleanUp();
  await using _screen = await render(
    <>
      <Choices models={AVAILABLE_ONLY} />
      <SpeechModelsSection>
        <p>Model A</p>
      </SpeechModelsSection>
    </>,
  );
  const menu = page.getByRole("combobox", { name: "Dictate with" });
  const savedChoice = window.localStorage.getItem(VOICE_AUDIO_GRANT_STORAGE_KEY);

  await menu.click();
  await expect.element(page.getByRole("option", { name: "Model A" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: DOWNLOAD_ENTRY }).click();

  await expect.element(page.getByRole("region", { name: "Speech models" })).toHaveFocus();
  await expect.element(menu).toHaveTextContent("Automatic");
  expect(window.localStorage.getItem(VOICE_AUDIO_GRANT_STORAGE_KEY)).toBe(savedChoice);
  expect(server.selected).toBe("model-a");
});

it("does not offer this computer's download when the primary environment is another machine", async () => {
  using _cleanUp = cleanUp();
  server.host = null;
  await using _screen = await render(<Choices models={AVAILABLE_ONLY} />);

  await page.getByRole("combobox", { name: "Dictate with" }).click();

  await expect.element(page.getByRole("option", { name: "Automatic" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: DOWNLOAD_ENTRY })).not.toBeInTheDocument();
});

it("lists installed models instead of the download entry", async () => {
  using _destination = chosenLocalDestination();
  await using _screen = await render(<Choices />);

  await page.getByRole("combobox", { name: "Dictate with" }).click();

  await expect.element(page.getByRole("option", { name: "Model B" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: DOWNLOAD_ENTRY })).not.toBeInTheDocument();
});
