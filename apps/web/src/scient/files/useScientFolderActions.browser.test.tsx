import { FileMetadataThreadContext } from "~/hooks/FileMetadataThreadProvider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectDirectoryEntry } from "@t3tools/contracts/project";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLayoutEffect } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { OpenPodcastContext } from "~/scient/podcast/podcastEntryPoint";
import type { PodcastStart } from "~/scient/podcast/threadPodcastDraft";
import { render } from "../../../test/render";

const openDraft = vi.hoisted(() => vi.fn());
const setAgentOnly = vi.hoisted(() => vi.fn());
vi.mock("~/hooks/useThreadRouteTarget", () => ({ useThreadRouteTarget: () => null }));
vi.mock("~/hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => openDraft }));
vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: { getState: () => ({ setAgentOnly }) },
}));
vi.mock("~/state/entities", () => ({
  readThreadShell: () => ({
    environmentId: "env-1",
    projectId: "from-popout",
    worktreePath: "/checkout",
    branch: "feature",
  }),
  readProjects: () => [
    { id: "other", environmentId: "other", workspaceRoot: "/work" },
    { id: "project", environmentId: "env-1", workspaceRoot: "/work" },
  ],
}));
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
  readonly popout?: boolean;
  readonly selectedPath?: string | null;
  readonly onPodcast?: (start?: PodcastStart) => void;
}) {
  createNewDocument.mockClear();
  const onOpenFileSource = vi.fn();
  let actions!: ReturnType<typeof useScientFolderActions>;
  function Probe() {
    const result = useScientFolderActions({
      environmentId: "env-1" as EnvironmentId,
      cwd: options.popout ? "/checkout" : "/work",
      selectedPath: options.selectedPath ?? null,
      entryKinds: { current: kinds },
      treeEntries: {
        current: new Map([
          [
            "Intake",
            {
              name: "Intake",
              relativePath: "Intake",
              kind: "directory",
              readOnly: false,
              inboxCount: 0,
            },
          ],
        ]),
      },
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
      <FileMetadataThreadContext
        value={
          options.popout
            ? ({ environmentId: "env-1", threadId: "popout" } as ScopedThreadRef)
            : null
        }
      >
        <Probe />
      </FileMetadataThreadContext>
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

it("targets only the marked folder, opens its local rules and prepares a fresh agent draft", async () => {
  openDraft.mockClear();
  setAgentOnly.mockClear();
  const probe = await folderActions({});
  await using _screen = probe.screen;
  const actions = probe.actions();
  expect(actions.inboxItems("Inbox - Fake").some((item) => item.id.startsWith("inbox:"))).toBe(
    false,
  );
  expect(actions.inboxItems("Intake").map((item) => item.id)).toEqual(
    expect.arrayContaining(["inbox:organize", "inbox:edit"]),
  );
  actions.handleMenuChoice("inbox:edit", "Intake");
  expect(probe.onOpenFileSource).toHaveBeenCalledWith("Intake/AGENTS.md");
  openDraft.mockResolvedValueOnce({ draftId: "draft" });
  actions.handleMenuChoice("inbox:organize", "Intake");
  await expect.poll(() => setAgentOnly.mock.calls).toEqual([["draft", true]]);
  expect(openDraft).toHaveBeenCalledWith(
    { environmentId: "env-1", projectId: "project" },
    expect.objectContaining({
      freshDraft: true,
      worktreePath: null,
      prompt: expect.stringContaining("Inbox"),
    }),
  );
});

it("keeps the pop-out thread's worktree and branch in an Inbox draft", async () => {
  const probe = await folderActions({ popout: true });
  await using _screen = probe.screen;
  openDraft.mockResolvedValueOnce({ draftId: "checkout-draft" });
  probe.actions().handleMenuChoice("inbox:organize", "Intake");
  await expect
    .poll(() => openDraft.mock.calls.at(-1))
    .toMatchObject([
      { projectId: "from-popout", environmentId: "env-1" },
      { envMode: "worktree", worktreePath: "/checkout", branch: "feature" },
    ]);
});
