import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { EnvironmentId, type EnvironmentSpeechStatus } from "@t3tools/contracts";
import { type ReactNode, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { DictationChoices } from "./DictationChoices";

const server = vi.hoisted(() => ({ selected: "model-a" }));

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

/** The chosen destination, removed when the test ends. */
function chosenLocalDestination(): Disposable {
  chooseAudioDestination({ kind: "environment", environmentId: LOCAL });
  return {
    [Symbol.dispose]() {
      window.localStorage.clear();
      server.selected = "model-a";
    },
  };
}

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
  using _destination = chosenLocalDestination();
  await using _screen = await render(
    <>
      <Choices models={[{ id: "model-a", name: "Model A", state: "available" }]} />
      <section id="voice-models" tabIndex={-1} aria-label="Speech models" />
    </>,
  );
  const menu = page.getByRole("combobox", { name: "Dictate with" });

  await menu.click();
  await expect.element(page.getByRole("option", { name: "Model A" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "This computer: download a model…" }).click();

  await expect.element(page.getByRole("region", { name: "Speech models" })).toHaveFocus();
  expect(server.selected).toBe("model-a");
});

it("lists installed models instead of the download entry", async () => {
  using _destination = chosenLocalDestination();
  await using _screen = await render(<Choices />);

  await page.getByRole("combobox", { name: "Dictate with" }).click();

  await expect.element(page.getByRole("option", { name: "Model B" })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "This computer: download a model…" }))
    .not.toBeInTheDocument();
});
