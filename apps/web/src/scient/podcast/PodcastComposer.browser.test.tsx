import "../../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EpisodeNarrationSelect } from "../voice/PodcastNarrationSettings";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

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
