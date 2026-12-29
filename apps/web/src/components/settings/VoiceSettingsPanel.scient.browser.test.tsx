import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentSpeechModel } from "@t3tools/contracts/speech";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { RecordingDefaultsSettings } from "~/scient/voice/RecordingDefaultsSettings";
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

it("keeps voice settings compact without overlapping controls or overflowing the panel", async () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  const root = document.documentElement;
  const fontSize = root.style.fontSize;
  await using _viewport = {
    [Symbol.asyncDispose]: () => {
      root.style.fontSize = fontSize;
      return page.viewport(original.width, original.height);
    },
  };
  const prepared = { ...target, target, socketUrl: target.wsBaseUrl, httpAuthorization: null };
  const catalog = {
    models: [
      model,
      { ...model, id: "long", name: "TranscriptionModelWithALongName" },
      {
        ...model,
        id: "downloading",
        name: "Whisper Small",
        recommended: false,
        state: "downloading",
        downloaded: 400_000_000,
      },
    ],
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
  } as const;
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <RecordingDefaultsSettings prepared={prepared} catalog={catalog} />
      <DictationEngineCatalog
        prepared={prepared}
        language="en"
        selectionPending={false}
        catalog={catalog}
      />
      <PodcastSpeechModelCatalog environmentId={undefined} />
    </SettingsScopeProvider>,
  );
  await document.fonts.ready;
  for (const [width, content, desktop] of [
    [360, 256, true],
    [400, 296, true],
    [780, 452, false],
    [780, 452, true],
    [860, 532, true],
    [1100, 800, true],
  ] as const) {
    // Reproduce the desktop's default text size (15px) as well as the browser default.
    root.style.fontSize = desktop ? "15px" : fontSize;
    await page.viewport(width, 720);
    // Match the SettingsRow outer width inside the settings dialog (SettingsRow adds px-3/sm:px-4).
    screen.container.style.width = `${content}px`;
    if (desktop && width >= 400) {
      for (const control of [
        screen.getByRole("combobox", { name: "Correction", exact: true }),
        screen.getByRole("switch", { name: "Notify when a transcription finishes" }),
      ]) {
        const element = control.element();
        const row = element.closest<HTMLElement>('[data-slot="settings-row"]')!;
        const heading = row.querySelector("h3")!;
        expect(element.getBoundingClientRect().left, `${width}`).toBeGreaterThan(
          heading.getBoundingClientRect().right,
        );
        expect(row.scrollWidth, `row overflow at ${width}`).toBeLessThanOrEqual(row.clientWidth);
      }
    }
    for (const button of screen.container.querySelectorAll<HTMLElement>(
      "[data-speech-model-body]",
    )) {
      const card = button.closest<HTMLElement>("div.relative")!;
      const nameEl = button.firstElementChild as HTMLElement;
      const infoBtn = card.querySelector<HTMLElement>('button[aria-label^="Details for "]')!;
      expect
        .soft(card.scrollWidth, `${button.ariaLabel} card at ${width}`)
        .toBeLessThanOrEqual(card.clientWidth);
      expect
        .soft(button.scrollWidth, `${button.ariaLabel} body at ${width}`)
        .toBeLessThanOrEqual(button.clientWidth);
      const nameBox = nameEl.getBoundingClientRect();
      const infoBox = infoBtn.getBoundingClientRect();
      expect
        .soft(nameBox.right, `${button.ariaLabel} name vs info at ${width}`)
        .toBeLessThanOrEqual(infoBox.left);
      const progress = card.querySelector<HTMLElement>('[role="progressbar"]');
      if (progress) {
        expect
          .soft(
            Math.abs(progress.getBoundingClientRect().left - nameBox.left),
            `progress left alignment at ${width}`,
          )
          .toBeLessThanOrEqual(1);
      }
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
      const box = badge.getBoundingClientRect();
      const control = info.element().getBoundingClientRect();
      expect.soft(box.right <= control.left || box.top >= control.bottom, name).toBe(true);
      if (desktop && width >= 860) {
        // Every recommendation badge fits on one line at ordinary desktop widths.
        expect.soft(box.height, `${name} at ${width}`).toBeLessThanOrEqual(20);
      } else if (desktop && width === 780) {
        // Standard recommendations stay single-line; the longest badge wraps at most to two lines.
        expect
          .soft(box.height, `${name} at ${width}`)
          .toBeLessThanOrEqual(name === "Phonon 31M" ? 20 : 28);
      }
    }
  }
});
