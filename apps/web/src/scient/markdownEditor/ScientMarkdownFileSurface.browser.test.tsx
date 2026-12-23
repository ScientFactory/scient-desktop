import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import * as localApi from "~/localApi";

import { render } from "../../../test/render";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { StrictMode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

type WorkspaceLinks = {
  onOpenLink: (target: string, anchor: HTMLElement) => Promise<void> | void;
  onOpenWikiLink: (target: string, anchor: HTMLElement) => void;
  onLocalHeadingOpened: () => void;
};

const mocks = vi.hoisted(() => ({
  anchoredAdd: vi.fn(),
  anchoredClose: vi.fn(),
  createAssetUrl: vi.fn(),
  copyText: vi.fn(),
  listDirectory: vi.fn(),
  openExternal: vi.fn(),
  resolveFileLink: vi.fn(),
  resolveFileLinkQuery: Symbol("resolve-file-link"),
  setRecentWikiLinks: vi.fn(),
  toastAdd: vi.fn(),
  workspaceProps: null as WorkspaceLinks | null,
  writeFile: vi.fn(),
  listDirectoryCommand: Symbol("list-directory"),
  writeFileCommand: Symbol("write-file"),
}));

vi.mock("~/components/files/projectFilesQueryState", () => ({
  confirmProjectFileQueryData: vi.fn(),
  refreshProjectEntriesQuery: vi.fn(),
  setProjectFileQueryData: vi.fn(),
  useProjectEntriesQuery: () => ({
    data: { entries: [], truncated: false },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("~/components/ui/toast", () => ({
  stackedThreadToast: (options: unknown) => options,
  anchoredToastManager: { add: mocks.anchoredAdd, close: mocks.anchoredClose },
  toastManager: { add: mocks.toastAdd },
}));
vi.mock("~/hooks/useLocalStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useLocalStorage")>()),
  useLocalStorage: () => [[], mocks.setRecentWikiLinks],
}));
vi.mock("~/hooks/useCopyToClipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useCopyToClipboard")>()),
  writeTextToClipboard: mocks.copyText,
}));
vi.mock("~/localApi", { spy: true });
vi.mock("~/state/assets", () => ({ assetEnvironment: { createUrl: Symbol("create-url") } }));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  useEnvironmentHttpBaseUrl: () => null,
}));
vi.mock("~/state/projects", () => ({
  projectEnvironment: {
    listDirectory: mocks.listDirectoryCommand,
    writeFile: mocks.writeFileCommand,
  },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: symbol) =>
    command === mocks.listDirectoryCommand ? mocks.listDirectory : mocks.writeFile,
}));
vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: (query: unknown) =>
    query === mocks.resolveFileLinkQuery ? mocks.resolveFileLink : mocks.createAssetUrl,
}));
vi.mock("~/scient/fileOpening/environmentFileState", () => ({
  environmentFileLinkResolution: mocks.resolveFileLinkQuery,
}));
vi.mock("./ScientMarkdownWorkspaceSurface", () => ({
  ScientMarkdownWorkspaceSurface: (props: WorkspaceLinks) => {
    mocks.workspaceProps = props;
    return null;
  },
}));
vi.mock("./assets/client", () => ({ uploadMarkdownImage: vi.fn() }));
vi.mock("../wordExport/WordFileExportDialog", () => ({
  WordFileExportDialog: () => null,
}));

import { ScientMarkdownFileSurface } from "./ScientMarkdownFileSurface";
import { coordinatorHistoryLeaseMembers } from "./persistence/markdownPersistenceRegistry";

const environmentId = EnvironmentId.make("environment-1");
const threadRef = {
  environmentId,
  threadId: ThreadId.make("thread-1"),
};

function success(
  ...entries: ReadonlyArray<{
    readonly kind: "file" | "directory" | "symlink";
    readonly name: string;
    readonly relativePath: string;
  }>
) {
  return {
    _tag: "Success" as const,
    value: {
      complete: true,
      entries: entries.map((entry) => ({ ...entry, readOnly: entry.kind === "symlink" })),
    },
  };
}

describe("ScientMarkdownFileSurface", () => {
  function setup(resources: AsyncDisposableStack) {
    const api = localApi.createLocalApi();
    const readApi = vi.mocked(localApi.readLocalApi);
    readApi.mockReturnValue({ ...api, shell: { ...api.shell, openExternal: mocks.openExternal } });
    resources.defer(() => {
      readApi.mockReset();
    });
    let toast = 0;
    mocks.anchoredAdd.mockReset().mockImplementation(() => `link-toast-${++toast}`);
    mocks.anchoredClose.mockReset();
    mocks.createAssetUrl.mockReset();
    mocks.copyText.mockReset().mockResolvedValue(true);
    mocks.listDirectory.mockReset();
    mocks.resolveFileLink.mockReset().mockResolvedValue({
      _tag: "Success",
      value: { _tag: "none", missingPath: "/workspace/missing" },
    });
    mocks.openExternal.mockReset().mockResolvedValue(undefined);
    mocks.setRecentWikiLinks.mockReset();
    mocks.toastAdd.mockReset();
    mocks.workspaceProps = null;
    mocks.writeFile.mockReset();
  }

  async function mount(resources: AsyncDisposableStack) {
    const relativePath = "notes/current.md";
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "Body",
      revision: "r0",
      write: async () => ({ revision: "r1" }),
      read: async () => ({ source: "Body", revision: "r0" }),
      classifyFailure: () => "terminal",
    });
    const persistence = {
      target: { environmentId, cwd: "/workspace", relativePath },
      documentId: "fixture-document",
      owner: undefined,
      beginMove: () => null,
      getSnapshot: coordinator.getSnapshot,
      getPendingInput: () => null,
      getRenameIntent: () => null,
      canEditPendingInput: () => true,
      claimPendingInput: () => true,
      releasePendingInputClaim: () => {},
      retainPendingInput: () => true,
      subscribe: coordinator.subscribe,
      change: (source: string, version: number) => coordinator.change(source, version),
      applyEdit: coordinator.applyEdit.bind(coordinator),
      ...coordinatorHistoryLeaseMembers(coordinator),
      noteFreshnessHint: (reason?: string) => coordinator.noteFreshnessHint(reason),
      flushNow: () => coordinator.flushNow(),
      retry: () => coordinator.retry(),
      refresh: () => coordinator.refresh(),
      resolveWithLocal: (revision: string) => coordinator.resolveWithLocal(revision),
      resolveWithDisk: () => coordinator.resolveWithDisk(),
      resolveRestoredDraft: async () => false,
      restoreRecovery: () => coordinator.restoreRecovery(),
      recreateMissingCurrent: () => coordinator.recreateMissingCurrent(),
      noteMutationFailure: (error: unknown, mutationId?: string) =>
        coordinator.noteMutationFailure(error, mutationId),
      resolveRetainedAttention: (recoveryId: string, currentRevision: string | null) =>
        coordinator.resolveRetainedAttention(recoveryId, currentRevision),
      reviewRetainedCurrent: (recoveryId: string) => coordinator.reviewRetainedCurrent(recoveryId),
      reviewUnchangedRefusal: (currentRevision: string | null) =>
        coordinator.reviewUnchangedRefusal(currentRevision),
      holdForRename: () => coordinator.holdForRename(),
      registerExternalProjection: () => () => {},
      resumeExternalUpdates: () => coordinator.resumeExternalUpdates(),
      release: () => {},
    };
    const onOpenFile = vi.fn();
    // File navigation goes through onOpenFile, independent of the router.
    const root = resources.use(
      await render(
        <StrictMode>
          <ScientMarkdownFileSurface
            environmentId={environmentId}
            cwd="/workspace"
            relativePath={relativePath}
            threadRef={threadRef}
            persistence={persistence}
            resolvedTheme="light"
            onOpenFile={onOpenFile}
          />
        </StrictMode>,
        { router: false },
      ),
    );
    return { onOpenFile, root };
  }

  function attachedAnchor(resources: AsyncDisposableStack): HTMLAnchorElement {
    const anchor = document.createElement("a");
    document.body.append(anchor);
    resources.defer(() => anchor.remove());
    return anchor;
  }

  function openLink(target: string, anchor: HTMLElement) {
    return mocks.workspaceProps!.onOpenLink(target, anchor);
  }

  it("opens an exactly verified workspace file and preserves binary and symlink targets", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    const { onOpenFile } = await mount(resources);
    const anchor = attachedAnchor(resources);
    mocks.listDirectory
      .mockResolvedValueOnce(
        success({ kind: "file", name: "guide.pdf", relativePath: "guide.pdf" }),
      )
      .mockResolvedValueOnce(
        success({
          kind: "symlink",
          name: "Protocol.md",
          relativePath: "notes/Methods/Protocol.md",
        }),
      );

    openLink("../guide.pdf#page=2", anchor);
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("guide.pdf"));
    expect(mocks.listDirectory).toHaveBeenNthCalledWith(1, {
      environmentId,
      input: { cwd: "/workspace", relativeDirectory: "", view: "with-internals" },
    });

    mocks.workspaceProps!.onOpenWikiLink("Methods/Protocol#setup", anchor);
    await vi.waitFor(() =>
      expect(onOpenFile).toHaveBeenLastCalledWith("notes/Methods/Protocol.md"),
    );
    expect(mocks.listDirectory).toHaveBeenNthCalledWith(2, {
      environmentId,
      input: {
        cwd: "/workspace",
        relativeDirectory: "notes/Methods",
        view: "with-internals",
      },
    });
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("repairs a link to a missing location the way a chat link is repaired", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    const { onOpenFile } = await mount(resources);
    const anchor = attachedAnchor(resources);
    mocks.listDirectory.mockResolvedValue(success());
    const answer = (value: unknown) => ({ _tag: "Success" as const, value });

    // One workspace file is what the link meant: it opens instead.
    mocks.resolveFileLink.mockResolvedValueOnce(
      answer({
        _tag: "recovered",
        path: "archive/guide.md",
        missingPath: "/workspace/notes/guide.md",
      }),
    );
    openLink("guide.md", anchor);
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("archive/guide.md"));
    expect(mocks.resolveFileLink).toHaveBeenLastCalledWith({
      environmentId,
      input: { workspaceRoot: "/workspace", path: "notes/guide.md", changedPaths: [] },
    });

    // Several candidates: the link opens as written and the panel offers them.
    mocks.resolveFileLink.mockResolvedValueOnce(
      answer({
        _tag: "tie",
        paths: ["a/guide.md", "b/guide.md"],
        missingPath: "/workspace/notes/guide.md",
      }),
    );
    openLink("guide.md", anchor);
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenLastCalledWith("notes/guide.md"));

    // No candidate, or an environment that could not answer: the reader stays here.
    mocks.resolveFileLink.mockResolvedValueOnce(
      answer({ _tag: "none", missingPath: "/workspace/notes/guide.md" }),
    );
    openLink("guide.md", anchor);
    await vi.waitFor(() =>
      expect(mocks.anchoredAdd).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: "Linked file isn't available." }),
      ),
    );
    mocks.resolveFileLink.mockResolvedValueOnce({ _tag: "Failure" });
    openLink("guide.md", anchor);
    await vi.waitFor(() => expect(mocks.anchoredAdd).toHaveBeenCalledTimes(2));
    expect(onOpenFile).toHaveBeenCalledTimes(2);
  });

  it("opens a home-relative link where the environment says its home folder is", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    const { onOpenFile } = await mount(resources);
    const anchor = attachedAnchor(resources);
    mocks.resolveFileLink.mockResolvedValueOnce({
      _tag: "Success",
      value: { _tag: "literal", path: "/home/ada/notes/today.md" },
    });

    openLink("~/notes/today.md", anchor);

    await vi.waitFor(() =>
      expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/home/ada/notes/today.md"),
    );
    expect(mocks.resolveFileLink).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { workspaceRoot: "/workspace", path: "~/notes/today.md", changedPaths: [] },
    });
    // The client never guessed: no directory was listed under the document.
    expect(mocks.listDirectory).not.toHaveBeenCalled();
  });

  it("asks about a workspace folder named ~ as that folder, not as the home folder", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    // From notes/current.md, `../~/guide.md` is the workspace location ~/guide.md.
    const { onOpenFile } = await mount(resources);
    const anchor = attachedAnchor(resources);
    mocks.listDirectory.mockResolvedValue(success());

    openLink("../~/guide.md", anchor);

    await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
    expect(mocks.resolveFileLink).toHaveBeenCalledWith({
      environmentId,
      input: { workspaceRoot: "/workspace", path: "/workspace/~/guide.md", changedPaths: [] },
    });
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  describe("a slow answer about what a link means", () => {
    const recovered = {
      _tag: "Success" as const,
      value: {
        _tag: "recovered" as const,
        path: "archive/guide.md",
        missingPath: "/workspace/notes/guide.md",
      },
    };
    it.each([
      {
        caseTitle: "never acts for a missing workspace link after the editor is gone",
        action: "unmount",
      },
      {
        caseTitle: "never acts for a missing workspace link once its link has left the document",
        action: "detach",
      },
      {
        caseTitle: "never lets a missing workspace link override a newer click",
        action: "replace",
      },
    ] as const)("$caseTitle", async ({ action }) => {
      await using resources = new AsyncDisposableStack();
      setup(resources);
      const pending = Promise.withResolvers<typeof recovered>();
      mocks.listDirectory.mockResolvedValue(success());
      if (action === "replace") mocks.resolveFileLink.mockReturnValueOnce(pending.promise);
      else mocks.resolveFileLink.mockReturnValue(pending.promise);
      const { onOpenFile, root } = await mount(resources);
      const anchor = attachedAnchor(resources);
      const opening = openLink("guide.md", anchor);
      await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());

      if (action === "unmount") await root.unmount();
      else if (action === "detach") anchor.remove();
      else {
        openLink("/outside.md", anchor);
        expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/outside.md");
      }

      pending.resolve(recovered);
      await opening;
      if (action === "replace") expect(onOpenFile).toHaveBeenCalledOnce();
      else {
        expect(onOpenFile).not.toHaveBeenCalled();
        expect(mocks.anchoredAdd).not.toHaveBeenCalled();
      }
    });
  });

  it("keeps only the latest overlapping navigation request", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    const first = Promise.withResolvers<ReturnType<typeof success>>();
    const second = Promise.withResolvers<ReturnType<typeof success>>();
    mocks.listDirectory.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { onOpenFile } = await mount(resources);
    const firstAnchor = attachedAnchor(resources);
    const secondAnchor = attachedAnchor(resources);

    const opening = openLink("first.md", firstAnchor);
    openLink("second.md", secondAnchor);
    second.resolve(success({ kind: "file", name: "second.md", relativePath: "notes/second.md" }));
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("notes/second.md"));
    first.resolve(success());
    await opening;

    expect(onOpenFile).toHaveBeenCalledOnce();
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("cancels a pending file open when a same-document heading opens", async () => {
    await using resources = new AsyncDisposableStack();
    setup(resources);

    const pending = Promise.withResolvers<ReturnType<typeof success>>();
    mocks.listDirectory.mockReturnValue(pending.promise);
    const { onOpenFile } = await mount(resources);
    const anchor = attachedAnchor(resources);

    const opening = openLink("other.md", anchor);
    mocks.workspaceProps!.onLocalHeadingOpened();
    pending.resolve(success({ kind: "file", name: "other.md", relativePath: "notes/other.md" }));
    await opening;

    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });
});
