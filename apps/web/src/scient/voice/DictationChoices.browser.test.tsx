/* oxlint-disable t3code/no-mock-soup-in-tests -- this computer's speech engines and router are the only fakes. */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";

const world = vi.hoisted(() => ({ navigate: vi.fn(), apple: [] as string[] }));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => world.navigate,
}));
vi.mock(import("../../speech/appleSpeech"), async (original) => ({
  ...(await original()),
  useAppleSpeechLocales: () => world.apple,
}));
vi.mock(import("./cloudDictation"), async (original) => ({
  ...(await original()),
  useCloudRecordingChoices: (() => ({ choices: [], choose: vi.fn(), loading: false })) as never,
}));
// A plain row: the real one reads settings scopes from a live environment.
vi.mock(import("../../components/settings/settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: (({ control }: { readonly control: ReactNode }) => <div>{control}</div>) as never,
}));

import type { ChatGptDictation } from "./chatGptDictation";
import { DictationChoices, SPEECH_MODELS_SECTION_ID } from "./DictationChoices";
import { chosenDictationEngine } from "./dictationEngine";

const INSTALLED = [
  { id: "catalog/a", name: "Model A", state: "installed" },
  { id: "catalog/b", name: "Model B", state: "installed" },
];
const menu = page.getByRole("combobox", { name: "Dictate with" });
const DOWNLOAD = { name: "This computer: download a model…" };

async function open(input: {
  readonly settings?: Partial<ClientSettings>;
  readonly models?: readonly object[];
  readonly signedIn?: boolean;
  readonly apple?: boolean;
}) {
  world.navigate.mockClear();
  world.apple = input.apple ? ["en-US"] : [];
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...input.settings });
  const chatGpt = {
    transcriber: input.signedIn ? { transcribe: vi.fn() } : null,
    connection: { signInNeeded: !input.signedIn },
  } as unknown as ChatGptDictation;
  const catalog = {
    models: input.models ?? INSTALLED,
    status: { supported: true },
    loading: false,
  } as unknown as ReturnType<typeof useVoiceModels>;
  const screen = await render(
    <>
      <DictationChoices
        catalog={catalog}
        chatGpt={chatGpt}
        environmentId={EnvironmentId.make("environment-local")}
        pending={false}
        onPendingChange={() => {}}
      />
      <section id={SPEECH_MODELS_SECTION_ID} aria-label="Speech models" tabIndex={-1} />
    </>,
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
    },
  };
}
const pick = async (name: string) => {
  await menu.click();
  await page.getByRole("option", { name }).click();
};

it.each([
  ["Model B", "local"],
  ["Apple Speech", "apple"],
] as const)("selects %s immediately from the available on-device engines", async (name, engine) => {
  const apple = engine === "apple";
  await using _view = await open({ apple });
  await menu.click();
  await expect.element(page.getByRole("option", { name: "Model A" })).toBeVisible();
  await expect.element(page.getByRole("option", DOWNLOAD)).not.toBeInTheDocument();
  const appleOption = page.getByRole("option", { name: "Apple Speech" });
  if (apple) await expect.element(appleOption).toBeVisible();
  else await expect.element(appleOption).not.toBeInTheDocument();
  await page.getByRole("option", { name }).click();
  await expect.element(menu).toHaveTextContent(name);
  expect(chosenDictationEngine(getClientSettings())).toBe(engine);
  if (!apple) expect(getClientSettings().voiceCatalogModelId).toBe("catalog/b");
});

it("leads to Speech models without changing the engine while none is installed", async () => {
  await using _view = await open({
    models: [{ id: "catalog/a", name: "Model A", state: "available" }],
  });
  await pick(DOWNLOAD.name);
  await expect.element(page.getByRole("region", { name: "Speech models" })).toHaveFocus();
  await expect.element(menu).toHaveTextContent("Automatic");
  expect(getClientSettings().voiceDictationEngine).toBe("auto");
});

it("offers the sign-in ChatGPT needs, and keeps the engine until it works", async () => {
  await using _view = await open({
    settings: { voiceDictationEngine: "local", voiceCatalogModelId: "catalog/a" as never },
  });
  await pick("ChatGPT: sign in…");
  expect(world.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/settings/providers" });
  expect(getClientSettings().voiceDictationEngine).toBe("local");
});

it("shows Sign in beside a chosen ChatGPT that lost its sign-in", async () => {
  await using _view = await open({ settings: { voiceDictationEngine: "chatgpt" } });
  await expect.element(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});
