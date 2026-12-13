import "../../index.css";

import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EpisodeNarrationSelect } from "../voice/PodcastNarrationSettings";
import { ThreadPodcastComposer } from "./ThreadPodcastComposer";
import { PodcastScriptText } from "./PodcastScriptText";
import { formatPodcastDocument, readPodcastDocument } from "./podcastDocument";
import { defaultEpisode } from "./podcastVersions";
import { updatePodcastDraft } from "./threadPodcastDraft";

const project = {
  id: ProjectId.make("podcast-layout"),
  environmentId: EnvironmentId.make("podcast-layout"),
  title: "Sample project",
  workspaceRoot: "/sample-project",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

function sampleComposer(id: string) {
  const threadRef = scopeThreadRef(project.environmentId, ThreadId.make(id));
  updatePodcastDraft(scopedThreadKey(threadRef), {
    title: "Explain how the study measured soil moisture.",
    // A cloud engine shows its two voices as native selects.
    narration: {
      podcastNarrationEngine: "cloud",
      podcastCloudSelection: {
        environmentId: project.environmentId,
        provider: "openai",
        engineId: "sample-key",
      },
    },
  });
  return (
    <ThreadPodcastComposer
      project={project}
      threadRef={threadRef}
      sourceRoot={project.workspaceRoot}
      chatModel={null}
      onDraftPrompt={() => {}}
      onOpenFile={() => {}}
    />
  );
}

it("shows Automatic for a stale Kokoro choice in the browser without saving it", async () => {
  const onChange = vi.fn();
  await using screen = await render(
    <EpisodeNarrationSelect
      environmentId={project.environmentId}
      choice={{ podcastNarrationEngine: "local", podcastSpeechModel: "q8" }}
      onChange={onChange}
      cloudChoices={[]}
    />,
  );
  const narrator = screen.getByRole("combobox", { name: "Narrate with" });
  await expect.element(narrator).toHaveTextContent("Automatic");
  await narrator.click();
  await expect.element(page.getByRole("option", { name: "Automatic" })).toBeVisible();
  await expect
    .element(
      page.getByRole("option", { name: /Kokoro|Chatterbox|Supertonic|Pocket TTS|KittenTTS/u }),
    )
    .not.toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps the listening-time row and disabled second speaker visible at desktop panel widths", async () => {
  await using viewport = new AsyncDisposableStack();
  const root = document.documentElement;
  const prior = { width: innerWidth, height: innerHeight, dark: root.classList.contains("dark") };
  viewport.defer(async () => {
    root.classList.toggle("dark", prior.dark);
    await page.viewport(prior.width, prior.height);
  });
  await page.viewport(1200, 920);
  const container = document.createElement("div");
  container.className = "flex bg-background text-foreground";
  await using screen = await render(sampleComposer("podcast-sizes"), { container });
  const mode = screen.getByRole("combobox", { name: "Listening time" });
  const minutes = screen.getByRole("spinbutton", { name: /Minutes/ });
  const second = screen.getByRole("combobox", { name: "Speaker 2 voice" });
  const screenshots = import.meta.env.VITE_PODCAST_POLISH_CAPTURES;
  const layout = [];
  for (const width of [300, 1000]) {
    container.style.width = `${width}px`;
    for (const theme of ["light", "dark"]) {
      root.classList.toggle("dark", theme === "dark");
      await expect.element(minutes).toBeDisabled();
      await expect.element(second).toBeVisible();
      await expect.element(second).toBeDisabled();
      await expect.element(second).toHaveValue("");
      const modeBounds = mode.element().getBoundingClientRect();
      const minuteBounds = minutes.element().getBoundingClientRect();
      const secondBounds = second.element().getBoundingClientRect();
      layout.push({
        width,
        theme,
        readableMode: modeBounds.width >= 110,
        minutesBesideMode:
          minuteBounds.left > modeBounds.right && Math.abs(minuteBounds.y - modeBounds.y) <= 2,
        secondInPanel: secondBounds.right <= container.getBoundingClientRect().right,
        secondVisuallyDisabled: Number(getComputedStyle(second.element()).opacity) < 1,
        noHorizontalOverflow: container.scrollWidth <= width,
      });
      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/podcast-${width}-${theme}.png`,
          element: container,
        });
      }
    }
  }
  expect(layout).toEqual(
    [300, 1000].flatMap((width) =>
      ["light", "dark"].map((theme) => ({
        width,
        theme,
        readableMode: true,
        minutesBesideMode: true,
        secondInPanel: true,
        secondVisuallyDisabled: true,
        noHorizontalOverflow: true,
      })),
    ),
  );
});

it("keeps minutes and the second voice in keyboard order when enabled", async () => {
  await using screen = await render(sampleComposer("podcast-keyboard"));
  const mode = screen.getByRole("combobox", { name: "Listening time" });
  const minutes = screen.getByRole("spinbutton", { name: /Minutes/ });
  const language = screen.getByRole("combobox", { name: "Language" });
  const format = screen.getByRole("combobox", { name: "Episode format" });
  const prompt = screen.getByRole("textbox", { name: "Podcast prompt" });
  const second = screen.getByRole("combobox", { name: "Speaker 2 voice" });

  (mode.element() as HTMLElement).focus();
  await userEvent.tab();
  await expect.element(language).toHaveFocus();
  // Native select shortcut keys vary by platform. Choose the value, then test tab order.
  await mode.selectOptions("manual");
  await expect.element(mode).toHaveValue("manual");
  (mode.element() as HTMLElement).focus();
  await userEvent.tab();
  await expect.element(minutes).toHaveFocus();
  await expect.element(minutes).toHaveValue(10);
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(minutes).toHaveValue(11);
  const screenshots = import.meta.env.VITE_PODCAST_POLISH_CAPTURES;
  if (screenshots)
    await page.screenshot({
      path: `${screenshots}/minutes-focus.png`,
      element: minutes.element().parentElement!.parentElement!,
    });

  (format.element() as HTMLElement).focus();
  await userEvent.tab();
  await userEvent.tab();
  await expect.element(prompt).toHaveFocus();
  const disabledBounds = second.element().getBoundingClientRect();
  await format.selectOptions("two");
  await expect.element(format).toHaveValue("two");
  (format.element() as HTMLElement).focus();
  await userEvent.tab();
  await userEvent.tab();
  await expect.element(second).toHaveFocus();
  await expect.element(second).toHaveValue("second");
  expect(second.element().getBoundingClientRect().toJSON()).toEqual(disabledBounds.toJSON());
});

it("lays out Hebrew prompt and transcript text right-to-left within English controls", async () => {
  const script = "Host 1: מדדנו 12 דגימות.\nHost 2: נכון, והשווינו את התוצאות.";
  const saved = formatPodcastDocument({
    focus: "",
    sources: [],
    library: [],
    settings: { ...defaultEpisode, language: "he", hosts: 2 },
    script,
  });
  const episode = readPodcastDocument(saved)!;
  await using screen = await render(
    <div dir="ltr">
      {sampleComposer("podcast-hebrew")}
      <section aria-label="Sample transcript">
        <PodcastScriptText language={episode.settings.language}>{episode.script}</PodcastScriptText>
        <PodcastScriptText>{episode.script}</PodcastScriptText>
      </section>
    </div>,
  );
  const prompt = screen.getByRole("textbox", { name: "Podcast prompt" });
  await prompt.fill("הסבירו את התוצאות.");
  expect(getComputedStyle(prompt.element()).direction).toBe("rtl");
  expect(
    getComputedStyle(screen.getByRole("combobox", { name: "Language" }).element()).direction,
  ).toBe("ltr");
  const [withLanguage, legacyWithoutLanguage] = screen
    .getByRole("region", { name: "Sample transcript" })
    .element()
    .querySelectorAll("p");
  expect(withLanguage!.textContent).toBe(script);
  expect(getComputedStyle(withLanguage!).direction).toBe("rtl");
  expect(getComputedStyle(legacyWithoutLanguage!).direction).toBe("ltr");
  const captures = import.meta.env.VITE_PODCAST_POLISH_CAPTURES;
  if (captures)
    await page.screenshot({ path: `${captures}/hebrew-transcript.png`, element: screen.container });
});
