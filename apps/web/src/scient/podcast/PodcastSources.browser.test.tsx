import "../../index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { includedPodcastSources, PodcastSources, type EpisodeSources } from "./PodcastSources";
import { PodcastSourceList } from "./PodcastSourceList";
import { readPodcastPdfExcerpt } from "./readPodcastPdfExcerpt";
import { usePodcastSourceOpening } from "./usePodcastSourceOpening";

it("reports just the PDF pages that contribute text within the excerpt limit", async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText("First", { font });
  pdf.addPage().drawText("Second", { font });
  pdf.addPage();
  pdf.addPage().drawText("Fourth", { font });
  pdf.addPage().drawText("Not reached", { font });
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(await pdf.save())], { type: "application/pdf" }),
  );
  try {
    expect(await readPodcastPdfExcerpt(url, 14)).toEqual({
      text: "First\nSecond\n\n",
      pages: [{ first: 1, last: 2 }],
    });
    expect(await readPodcastPdfExcerpt(url, 17)).toEqual({
      text: "First\nSecond\n\nFou",
      pages: [
        { first: 1, last: 2 },
        { first: 4, last: 4 },
      ],
    });
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("links used project and Library material while keeping unreadable sources visible", async () => {
  const onOpen = vi.fn();
  await using screen = await render(
    <PodcastSourceList
      entries={[
        {
          name: "Methods.pdf",
          status: "ready",
          path: "papers/Methods.pdf",
          pdfPages: [
            { first: 1, last: 2 },
            { first: 4, last: 4 },
          ],
        },
        { name: "Review paper", status: "abstract", sourceId: "review-123" },
        {
          name: "Locked.pdf",
          status: "unreadable",
          path: "papers/Locked.pdf",
          reason: "Could not extract text",
        },
      ]}
      onOpen={onOpen}
      finished
    />,
  );
  await expect.element(screen.getByText("Text from PDF pages 1–2, 4")).toBeVisible();
  await expect.element(screen.getByText("Abstract only")).toBeVisible();
  await expect.element(screen.getByText("Could not extract text")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Locked.pdf" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Methods.pdf" }).click();
  await screen.getByRole("button", { name: "Review paper" }).click();
  expect(onOpen.mock.calls.map(([entry]) => entry.path ?? entry.sourceId)).toEqual([
    "papers/Methods.pdf",
    "review-123",
  ]);
  const captures = import.meta.env.VITE_PODCAST_POLISH_CAPTURES;
  if (captures)
    await page.screenshot({ path: `${captures}/source-report.png`, element: screen.container });
});

it("opens a used file or Library record in the podcast source workspace", async () => {
  const environmentId = EnvironmentId.make("podcast-sources-fixture");
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("podcast-source-reader"));
  const projectId = ProjectId.make("podcast-project");
  const root = "/project-worktree";
  const onOpenFile = vi.fn();
  function LinkedSources() {
    const open = usePodcastSourceOpening({
      environmentId,
      projectId,
      root,
      context: { threadRef, root, onOpenFile },
    });
    return (
      <PodcastSourceList
        entries={[
          { name: "Methods.pdf", path: "papers/Methods.pdf", status: "ready" },
          { name: "Review paper", sourceId: "review-123", status: "abstract" },
        ]}
        onOpen={(entry) => void open(entry)}
        finished
      />
    );
  }
  await using screen = await render(<LinkedSources />);
  await screen.getByRole("button", { name: "Methods.pdf" }).click();
  expect(onOpenFile).toHaveBeenCalledWith("papers/Methods.pdf");
  await screen.getByRole("button", { name: "Review paper" }).click();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
  ).toMatchObject({ kind: "scient", module: "sources" });
});

function DraftSources() {
  const [sources, setSources] = useState<EpisodeSources>({
    paths: ["papers/Methods.pdf"],
    files: [],
    library: [{ id: "review", title: "Review paper" }],
  });
  const [text, setText] = useState("");
  const included = includedPodcastSources(sources);
  return (
    <>
      <PodcastSources
        environmentId={EnvironmentId.make("test")}
        cwd="/project"
        value={sources}
        change={setSources}
        text={text}
        changeText={setText}
      />
      <output aria-label="Files used for generation">{included.paths.join(", ")}</output>
    </>
  );
}

it("lets a user exclude and re-include a source without removing it from the draft", async () => {
  const container = document.createElement("div");
  container.style.width = "280px";
  await using screen = await render(<DraftSources />, { container });
  const source = screen.getByRole("checkbox", { name: "Methods.pdf" });
  const included = screen.getByLabelText("Files used for generation");
  await expect.element(source).toBeChecked();
  await source.click();
  await expect.element(source).not.toBeChecked();
  await expect.element(included).toBeEmptyDOMElement();
  await source.click();
  await expect.element(included).toHaveTextContent("papers/Methods.pdf");
});
