import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId, type EnvironmentSpeechModel } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { PodcastSpeechModelCatalog } from "~/scient/voice/PodcastNarrationSettings";
import { render } from "../../../test/render";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { DictationEngineCatalog } from "./VoiceSettingsPanel";

const target = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("local"),
  label: "Local",
  httpBaseUrl: window.location.origin,
  wsBaseUrl: "ws://localhost",
});
const model: EnvironmentSpeechModel = {
  id: "handy-computer/whisper-large-v3-turbo-gguf",
  name: "Whisper Large v3 Turbo",
  description: "",
  size: 886381760,
  languages: ["en", "fr"],
  accuracy: 0,
  speed: 0,
  recommended: true,
  supportsStreaming: false,
  supportsLanguageDetection: true,
  supportsTranslation: true,
  state: "downloadable",
  active: false,
};

it("keeps speech model recommendations clear of the controls in narrow settings", async () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(original.width, original.height),
  };
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <DictationEngineCatalog
        prepared={{ ...target, target, socketUrl: target.wsBaseUrl, httpAuthorization: null }}
        language="en"
        selectionPending={false}
        catalog={{
          models: [model, { ...model, id: "long", name: "TranscriptionModelWithALongName" }],
          status: {
            supported: true,
            state: "missing-model",
            modelId: model.id,
            model: model.name,
            size: model.size,
            supportsStreaming: false,
            supportsTranslation: true,
            acceleration: "auto",
            modelUnloadTimeout: "never",
            gpuDevices: [],
            benchmarkTier: "cpu",
          },
          loading: false,
          controlsDisabled: false,
          canCancel: true,
          requestedDownload: null,
          run: async () => {},
        }}
      />
      <PodcastSpeechModelCatalog environmentId={undefined} />
    </SettingsScopeProvider>,
  );
  await document.fonts.ready;
  for (const [width, content] of [
    [400, 296],
    [360, 256],
    [780, 452],
    [1100, 800],
  ] as const) {
    await page.viewport(width, 720);
    // Leave room for the settings navigation, gutters and page padding.
    screen.container.style.width = `${content}px`;
    for (const button of screen.container.querySelectorAll<HTMLElement>(
      "[data-speech-model-body]",
    )) {
      expect
        .soft(button.scrollWidth, `${button.ariaLabel} at ${width}`)
        .toBeLessThanOrEqual(button.clientWidth);
    }
    for (const [name, label] of [
      [model.name, "Recommended for mixed languages"],
      ["Phonon 31M", "Recommended for English"],
    ] as const) {
      const body = screen.getByRole("button", { name: `Open details for ${name}` });
      const info = screen.getByRole("button", { name: `Details for ${name}`, exact: true });
      const badge = body.getByText(label, { exact: true }).element();
      const row = body.element().closest<HTMLElement>('[data-slot="settings-row"]')!;
      expect.soft(row.scrollWidth, `${name} at ${width}`).toBeLessThanOrEqual(row.clientWidth);
      expect.soft(badge.scrollWidth).toBeLessThanOrEqual(badge.clientWidth);
      expect.soft(badge.scrollHeight).toBeLessThanOrEqual(badge.clientHeight);
      expect
        .soft(badge.getBoundingClientRect().right)
        .toBeLessThan(info.element().getBoundingClientRect().left);
    }
  }
});
