import type { EnvironmentId, ProjectDirectoryEntry } from "@t3tools/contracts";
import { useLayoutEffect } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { OpenPodcastContext } from "~/scient/podcast/podcastEntryPoint";
import type { PodcastStart } from "~/scient/podcast/threadPodcastDraft";
import { render } from "../../../test/render";

const createNewDocument = vi.hoisted(() => vi.fn());
vi.mock("~/scient/documents/useCreateNewDocument", () => ({
  useCreateNewDocument: () => createNewDocument,
}));
const openConnect = vi.hoisted(() => vi.fn());
vi.mock("~/scient/overleaf/useOverleafFolderConnect", () => ({
  useOverleafConnectDialog: () => ({ openConnect, dialog: null }),
}));
const transcribe = vi.hoisted(() => vi.fn());
vi.mock("~/scient/recordings/useTranscribeFile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/scient/recordings/useTranscribeFile")>()),
  useTranscribeFile: () => ({ available: true, transcribe, dialog: null }),
}));

import { useScientFolderActions } from "./useScientFolderActions";

const kinds = new Map<string, ProjectDirectoryEntry["kind"]>([
  ["paper", "directory"],
  ["paper/main.tex", "file"],
  ["notes.md", "file"],
]);

async function folderActions(options: {
  readonly hostFolder?: boolean;
  readonly selectedPath?: string | null;
  readonly onPodcast?: (start?: PodcastStart) => void;
}) {
  createNewDocument.mockClear();
  const onOpenFileSource = vi.fn();
  let actions!: ReturnType<typeof useScientFolderActions>;
  function Probe() {
    const result = useScientFolderActions({
      environmentId: "env-1" as EnvironmentId,
      cwd: "/work",
      selectedPath: options.selectedPath ?? null,
      entryKinds: { current: kinds },
      hostFolder: options.hostFolder ?? false,
      onOpenFileSource,
    });
    useLayoutEffect(() => {
      actions = result;
    });
    return <div>{result.toolbarButtons}</div>;
  }
  const screen = await render(
    <OpenPodcastContext value={options.onPodcast ?? null}>
      <Probe />
    </OpenPodcastContext>,
    { router: false },
  );
  return { screen, actions: () => actions, onOpenFileSource };
}

async function chooseNew(
  screen: Awaited<ReturnType<typeof folderActions>>["screen"],
  format: string,
) {
  await userEvent.click(screen.getByRole("button", { name: "New", exact: true }));
  await userEvent.click(page.getByRole("menuitem", { name: new RegExp(format) }));
}

it("uses the selected file or folder when starting a podcast from New", async () => {
  const onPodcast = vi.fn();
  const probe = await folderActions({ selectedPath: "paper/main.tex", onPodcast });
  await using screen = probe.screen;
  await chooseNew(screen, "^Podcast$");
  probe.actions().rememberSelection("paper");
  await chooseNew(screen, "^Podcast$");
  expect(onPodcast.mock.calls).toEqual([[{ files: ["paper/main.tex"] }], ["paper"]]);
});
