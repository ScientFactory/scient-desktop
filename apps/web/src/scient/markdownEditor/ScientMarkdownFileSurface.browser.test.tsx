import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import * as localApi from "~/localApi";

import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { Children, isValidElement, StrictMode, type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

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
  workspaceProps: null as Record<string, unknown> | null,
  wordDialogProps: null as Record<string, unknown> | null,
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
  ScientMarkdownWorkspaceSurface: (props: Record<string, unknown>) => {
    mocks.workspaceProps = props;
    return null;
  },
}));
vi.mock("./assets/client", () => ({ uploadMarkdownImage: vi.fn() }));
vi.mock("../wordExport/WordFileExportDialog", () => ({
  WordFileExportDialog: (props: Record<string, unknown>) => {
    mocks.wordDialogProps = props;
    return null;
  },
}));

import { ScientMarkdownFileSurface } from "./ScientMarkdownFileSurface";

const environmentId = EnvironmentId.make("environment-1");
const threadRef = {
  environmentId,
  threadId: ThreadId.make("thread-1"),
};

function deferred<A>() {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

interface LinkCopyRequest {
  readonly format: "link" | "full-path";
  readonly value: string;
}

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
  async function _setupFixture0(_fixture: _Fixture) {
    const api = localApi.createLocalApi();
    const readApi = vi.mocked(localApi.readLocalApi);
    readApi.mockReturnValue({ ...api, shell: { ...api.shell, openExternal: mocks.openExternal } });
    _fixture.stack.defer(() => {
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
    mocks.wordDialogProps = null;
    mocks.writeFile.mockReset();
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    while (_fixture.root0.length > 0) {
      const root = _fixture.root0.pop();
      if (root) await act(async () => await root.unmount());
    }
    _clearOwnedDOM(_fixture);
    vi.unstubAllGlobals();
  }

  async function mount(_fixture: _Fixture, relativePath = "notes/current.md") {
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
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    await act(
      async () =>
        await root.rerender(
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
        ),
    );
    return { host, onOpenFile, root };
  }

  function attachedAnchor(_fixture: _Fixture): HTMLAnchorElement {
    const anchor = document.createElement("a");
    document.body.append(_ownDOM(_fixture, anchor));
    return anchor;
  }

  function openLink(target: string, anchor: HTMLElement): Promise<void> | void {
    const callback = mocks.workspaceProps?.onOpenLink as
      | ((target: string, anchor: HTMLElement) => Promise<void> | void)
      | undefined;
    expect(callback).toBeTypeOf("function");
    return callback?.(target, anchor);
  }

  function openWikiLink(target: string, anchor: HTMLElement): void {
    const callback = mocks.workspaceProps?.onOpenWikiLink as
      | ((target: string, anchor: HTMLElement) => void)
      | undefined;
    expect(callback).toBeTypeOf("function");
    callback?.(target, anchor);
  }

  function localHeadingOpened(): void {
    const callback = mocks.workspaceProps?.onLocalHeadingOpened as (() => void) | undefined;
    expect(callback).toBeTypeOf("function");
    callback?.();
  }

  function resolveLinkFullPath(kind: "link" | "wiki-link", target: string): string | null {
    const callback = mocks.workspaceProps?.resolveLinkFullPath as
      | ((kind: "link" | "wiki-link", target: string) => string | null)
      | undefined;
    expect(callback).toBeTypeOf("function");
    return callback?.(kind, target) ?? null;
  }

  function copyLink(request: LinkCopyRequest, anchor: HTMLElement): void {
    const callback = mocks.workspaceProps?.onCopyLink as
      | ((request: LinkCopyRequest, anchor: HTMLElement) => void)
      | undefined;
    expect(callback).toBeTypeOf("function");
    callback?.(request, anchor);
  }

  it("opens Word export from the Markdown document actions outside the menu", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture);
    const menu = mocks.workspaceProps?.documentActions;
    expect(isValidElement(menu)).toBe(true);
    if (!isValidElement(menu)) return;
    const actions = Children.toArray((menu.props as { children: ReactNode }).children).find(
      (child) => isValidElement(child) && "onWordExport" in (child.props as object),
    );
    if (!isValidElement(actions)) throw new Error("The menu has no Export item.");
    const { onWordExport } = actions.props as { onWordExport: () => void };

    await act(async () => onWordExport());
    expect(mocks.wordDialogProps).toMatchObject({
      environmentId,
      cwd: "/workspace",
      relativePath: "notes/current.md",
    });
    const savedRevision = mocks.wordDialogProps?.savedRevision as () => Promise<string | null>;
    expect(await savedRevision()).toBeNull();
  });

  it("opens an exactly verified workspace file and preserves binary and symlink targets", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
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

    openWikiLink("Methods/Protocol#setup", anchor);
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

  it("keeps the current file and anchors compact feedback for missing and malformed links", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.listDirectory.mockResolvedValue(success());

    openWikiLink("Missing note", anchor);
    await vi.waitFor(() =>
      expect(mocks.anchoredAdd).toHaveBeenCalledWith({
        data: { tooltipStyle: true },
        positionerProps: { anchor, side: "top" },
        timeout: 1_800,
        title: "Linked file isn't available.",
      }),
    );
    expect(onOpenFile).not.toHaveBeenCalled();

    openLink("zotero://select/items/ABC", anchor);
    expect(mocks.anchoredClose).toHaveBeenCalledWith("link-toast-1");
    expect(mocks.anchoredAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        positionerProps: { anchor, side: "top" },
        title: "This link isn't available.",
      }),
    );
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.listDirectory).toHaveBeenCalledOnce();
  });

  it("repairs a link to a missing location the way a chat link is repaired", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // From notes/current.md, `../~/guide.md` is the workspace location ~/guide.md.
    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.listDirectory.mockResolvedValue(success());

    openLink("../~/guide.md", anchor);

    await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
    expect(mocks.resolveFileLink).toHaveBeenCalledWith({
      environmentId,
      input: { workspaceRoot: "/workspace", path: "/workspace/~/guide.md", changedPaths: [] },
    });
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("opens a link that leaves the project as the host file it names", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    openLink("/outside.md", anchor);
    openLink("../../shared/notes.md", anchor);

    expect(onOpenFile.mock.calls).toEqual([["/outside.md"], ["/shared/notes.md"]]);
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
    expect(mocks.listDirectory).not.toHaveBeenCalled();
  });

  it("reports a missing local heading without checking or opening a directory", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    openLink("#missing-section", anchor);

    expect(mocks.anchoredAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        positionerProps: { anchor, side: "top" },
        title: "Linked section wasn't found.",
      }),
    );
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("distinguishes an unavailable target from a failed availability check", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.listDirectory.mockResolvedValue({
      _tag: "Failure",
      cause: new Error("connection unavailable"),
    });
    // Neither the listing nor the environment could say anything about the link.
    mocks.resolveFileLink.mockResolvedValue({ _tag: "Failure" });

    openLink("other.md", anchor);

    await vi.waitFor(() =>
      expect(mocks.anchoredAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          positionerProps: { anchor, side: "top" },
          title: "Couldn't check this link.",
        }),
      ),
    );
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("repairs a link into a folder that no longer exists", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    // A missing folder cannot be listed at all.
    mocks.listDirectory.mockResolvedValue({ _tag: "Failure", cause: new Error("ENOENT") });
    mocks.resolveFileLink.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        _tag: "recovered",
        path: "archive/guide.md",
        missingPath: "/workspace/notes/old-folder/guide.md",
      },
    });

    openLink("old-folder/guide.md", anchor);

    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("archive/guide.md"));
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("opens a file the environment finds at the link's own location", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The listing was taken before another process created the file.
    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.listDirectory.mockResolvedValue(success());
    mocks.resolveFileLink.mockResolvedValueOnce({
      _tag: "Success",
      value: { _tag: "literal", path: "/workspace/notes/fresh.md" },
    });

    openLink("fresh.md", anchor);

    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("notes/fresh.md"));
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("reads a home-relative destination as a URL: no fragment, escapes decoded", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.resolveFileLink.mockResolvedValue({
      _tag: "Success",
      value: { _tag: "literal", path: "/home/ada/My Notes.md" },
    });

    openLink("~/My%20Notes.md#intro", anchor);

    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("/home/ada/My Notes.md"));
    expect(mocks.resolveFileLink).toHaveBeenLastCalledWith({
      environmentId,
      input: { workspaceRoot: "/workspace", path: "~/My Notes.md", changedPaths: [] },
    });

    // A missing one names the location the environment checked, and stays here.
    mocks.resolveFileLink.mockResolvedValue({
      _tag: "Success",
      value: { _tag: "none", missingPath: "/home/ada/gone.md" },
    });
    openLink("~/gone.md", anchor);
    await vi.waitFor(() =>
      expect(mocks.anchoredAdd).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: "Linked file isn't available." }),
      ),
    );
    expect(onOpenFile).toHaveBeenCalledOnce();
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
    // Both paths that ask: a missing workspace link, and a home-relative link.
    const cases = [
      { name: "a missing workspace link", target: "guide.md" },
      { name: "a home-relative link", target: "~/guide.md" },
    ];

    it.each(
      cases.flatMap(({ name, target }) => {
        return [
          {
            caseTitle: `never acts for ${name} after the editor is gone`,
            run: async (_fixture: _Fixture) => {
              const pending = deferred<typeof recovered>();
              mocks.listDirectory.mockResolvedValue(success());
              mocks.resolveFileLink.mockReturnValue(pending.promise);
              const { onOpenFile, root } = await mount(_fixture);

              const opening = openLink(target, attachedAnchor(_fixture));
              await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
              await act(async () => await root.unmount());
              _fixture.root0.splice(_fixture.root0.indexOf(root), 1);
              pending.resolve(recovered);
              await opening;
              expect(onOpenFile).not.toHaveBeenCalled();
              expect(mocks.anchoredAdd).not.toHaveBeenCalled();
            },
          },
          {
            caseTitle: `never acts for ${name} once its link has left the document`,
            run: async (_fixture: _Fixture) => {
              const pending = deferred<typeof recovered>();
              mocks.listDirectory.mockResolvedValue(success());
              mocks.resolveFileLink.mockReturnValue(pending.promise);
              const { onOpenFile } = await mount(_fixture);
              const anchor = attachedAnchor(_fixture);

              const opening = openLink(target, anchor);
              await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
              anchor.remove();
              pending.resolve(recovered);
              await opening;
              expect(onOpenFile).not.toHaveBeenCalled();
              expect(mocks.anchoredAdd).not.toHaveBeenCalled();
            },
          },
          {
            caseTitle: `never lets ${name} override a newer click`,
            run: async (_fixture: _Fixture) => {
              const pending = deferred<typeof recovered>();
              mocks.listDirectory.mockResolvedValue(success());
              mocks.resolveFileLink.mockReturnValueOnce(pending.promise);
              const { onOpenFile } = await mount(_fixture);
              const anchor = attachedAnchor(_fixture);

              const opening = openLink(target, anchor);
              await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
              // The reader clicks another link, which opens at once.
              openLink("/outside.md", anchor);
              expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/outside.md");
              pending.resolve(recovered);
              await opening;
              expect(onOpenFile).toHaveBeenCalledOnce();
            },
          },
          {
            caseTitle: `answers the click for ${name} when the environment stalls`,
            run: async (_fixture: _Fixture) => {
              _fixture.stack.use(_fixtureFakeTimers());
              try {
                mocks.listDirectory.mockResolvedValue(success());
                mocks.resolveFileLink.mockReturnValue(new Promise(() => {}));
                const { onOpenFile } = await mount(_fixture);
                const anchor = attachedAnchor(_fixture);

                openLink(target, anchor);
                await vi.waitFor(() => expect(mocks.resolveFileLink).toHaveBeenCalledOnce());
                expect(mocks.anchoredAdd).not.toHaveBeenCalled();
                await act(() => vi.advanceTimersByTimeAsync(3_000));

                // The click is not swallowed: it ends in an explanation, never a guess.
                expect(mocks.anchoredAdd).toHaveBeenCalledOnce();
                expect(onOpenFile).not.toHaveBeenCalled();
              } finally {
                vi.useRealTimers();
              }
            },
          },
        ];
      }),
    )("$caseTitle", async ({ run }) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      return await run(_fixture);
    });
  });

  it("ignores a late check after unmount instead of opening or orphaning feedback", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const pending = deferred<ReturnType<typeof success>>();
    mocks.listDirectory.mockReturnValue(pending.promise);
    const { onOpenFile, root } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    const opening = openLink("other.md", anchor);
    await act(async () => await root.unmount());
    _fixture.root0.splice(_fixture.root0.indexOf(root), 1);
    pending.resolve(success());
    await opening;

    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("keeps only the latest overlapping navigation request", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const first = deferred<ReturnType<typeof success>>();
    const second = deferred<ReturnType<typeof success>>();
    mocks.listDirectory.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { onOpenFile } = await mount(_fixture);
    const firstAnchor = attachedAnchor(_fixture);
    const secondAnchor = attachedAnchor(_fixture);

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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const pending = deferred<ReturnType<typeof success>>();
    mocks.listDirectory.mockReturnValue(pending.promise);
    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    const opening = openLink("other.md", anchor);
    localHeadingOpened();
    pending.resolve(success({ kind: "file", name: "other.md", relativePath: "notes/other.md" }));
    await opening;

    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("leaves established external-link handling unchanged", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    openLink("https://example.com/reference", anchor);

    await vi.waitFor(() =>
      expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/reference"),
    );
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(mocks.anchoredAdd).not.toHaveBeenCalled();
  });

  it("copies authored destinations and resolves full workspace paths without opening files", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { onOpenFile } = await mount(_fixture);
    const anchor = attachedAnchor(_fixture);

    expect(resolveLinkFullPath("link", "../guide.pdf#page=2")).toBe("/workspace/guide.pdf");
    expect(resolveLinkFullPath("wiki-link", "Methods/Protocol#setup")).toBe(
      "/workspace/notes/Methods/Protocol.md",
    );
    expect(resolveLinkFullPath("link", "#local-heading")).toBe("/workspace/notes/current.md");
    expect(resolveLinkFullPath("link", "https://example.com/reference")).toBeNull();

    copyLink({ format: "link", value: "Methods/Protocol#setup" }, anchor);
    await vi.waitFor(() =>
      expect(mocks.copyText).toHaveBeenCalledExactlyOnceWith(
        "Methods/Protocol#setup",
        expect.objectContaining({ target: "link" }),
      ),
    );
    expect(mocks.anchoredAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        positionerProps: { anchor, side: "top" },
        title: "Link copied.",
      }),
    );

    copyLink(
      {
        format: "full-path",
        value: "/workspace/notes/Methods/Protocol.md",
      },
      anchor,
    );
    await vi.waitFor(() => expect(mocks.copyText).toHaveBeenCalledTimes(2));
    expect(mocks.copyText).toHaveBeenLastCalledWith(
      "/workspace/notes/Methods/Protocol.md",
      expect.objectContaining({ target: "full path" }),
    );
    expect(mocks.anchoredAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Full path copied." }),
    );
    expect(mocks.listDirectory).not.toHaveBeenCalled();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("anchors a compact failure when the clipboard cannot copy an internal path", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture);
    const anchor = attachedAnchor(_fixture);
    mocks.copyText.mockRejectedValueOnce(new Error("clipboard unavailable"));

    copyLink(
      {
        format: "full-path",
        value: "/workspace/notes/current.md",
      },
      anchor,
    );

    await vi.waitFor(() =>
      expect(mocks.anchoredAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          positionerProps: { anchor, side: "top" },
          title: "Couldn't copy the full path.",
        }),
      ),
    );
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
