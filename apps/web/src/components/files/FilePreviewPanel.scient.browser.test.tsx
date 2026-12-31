import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProjectReadFileError, type ProjectReadFileResult } from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { queueRender } from "@pierre/diffs";
import {
  cloneElement,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { SheetEditContext } from "~/scient/sheets/sheetEditContext";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { pdfBytes, waitForText } from "~/scient/pdf/anchors/pdfReaderTestKit";
import { render, stubGlobal } from "../../../test/render";
import { isMacPlatform } from "~/lib/utils";
import appCss from "~/index.css?inline";
import richMarkdown from "../../../test/fixtures/markdown/rich.md?raw";

// Scient's read result has a revision and its URL state a refresh, which T3's
// fixtures leave out; the mocks hand them on as the real types.
type TestReadFile = Omit<ProjectReadFileResult, "revision">;
type TestAssetUrl =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Success"; url: string; expiresAt: number; fileRevision?: string };
const state = vi.hoisted(() => ({
  file: null as TestReadFile | null,
  reading: false,
  theme: "dark" as "light" | "dark",
  canRead: true,
  canWrite: true,
  warmVisual: vi.fn(),
  readError: null as ProjectReadFileError | null,
  fileRefresh: vi.fn(),
  optimistic: null as TestReadFile | null,
  writeFile: vi.fn(),
  assetUrl: { _tag: "Loading" } as TestAssetUrl,
  assetUrlForRevision: null as ((revision: string | null | undefined) => TestAssetUrl) | null,
  assetRenewed: null as TestAssetUrl | null,
  assetResources: [] as Array<import("@t3tools/contracts/assets").AssetResource>,
  mintUrl: vi.fn<() => Promise<string | null>>(),
  browserAssetMints: 0,
  openedBrowserUrls: [] as string[],
  diffWorkersReady: true,
  wordEditing: null as boolean | null,
  excelEditing: false,
  sheet: null as object | null,
  /** The editor stays open behind the reader, as the real one does. */
  keepsWord: false,
  wordStatus: (_isSaved: boolean, _isOurs: boolean) => {},
}));

vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useServerConfigs: () => {
      const configs = actual.useServerConfigs();
      return state.wordEditing === null
        ? configs
        : (new Map([
            [
              "markdown-preview-test",
              {
                environment: { capabilities: { wordEditor: true } },
                settings: {
                  wordEditingEnabled: state.wordEditing,
                  excelEditingEnabled: state.excelEditing,
                },
              },
            ],
          ]) as never);
    },
  };
});
// The real editor needs a server document; the panel only decides whether it shows.
vi.mock(import("~/scient/officeEditor/ScientWordSurface"), () => ({
  default: function WordStandIn({ relativePath, onPendingChange, onRead }) {
    const place = useShelfPlace();
    useEffect(() => {
      state.wordStatus = (isSaved, isOurs) => onPendingChange(relativePath, !isSaved, isOurs);
      return place?.keep({ hide: () => state.keepsWord, show: () => {} });
    }, [place, onPendingChange, relativePath]);
    return (
      <div data-testid="word-editor">
        <OfficeModeButton to="read" onPress={onRead} />
        <button type="button" onClick={() => onPendingChange(relativePath, true, true)}>
          Type
        </button>
        <button type="button" onClick={() => onPendingChange(relativePath, false, true)}>
          Saved
        </button>
      </div>
    );
  },
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    state.writeFile(request)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => state.canWrite,
  usePreparedConnection: (() => ({
    _tag: "Some",
    value: { httpBaseUrl: "http://environment.test" },
  })) as never,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: state.canRead, isPending: false, error: null }),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.writeFile) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: state.theme }) as never,
  useRenderedAppearance: () => state.theme,
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => state.mintUrl,
  useAssetUrlState: (
    _environmentId: unknown,
    resource: import("@t3tools/contracts/assets").AssetResource | null,
    revision?: string | null,
  ) => {
    const key = JSON.stringify([resource, revision]);
    const [renewed, setRenewed] = useState<{ key: string; value: TestAssetUrl } | null>(null);
    const refresh = useStableCallback(() =>
      setRenewed({
        key,
        value:
          state.assetRenewed ??
          (state.assetUrlForRevision ? state.assetUrlForRevision(revision) : state.assetUrl),
      }),
    );
    if (resource) state.assetResources.push(resource);
    const current =
      renewed?.key === key
        ? renewed.value
        : state.assetUrlForRevision
          ? state.assetUrlForRevision(revision)
          : state.assetUrl;
    return { ...current, refresh } as import("~/assets/assetUrls").AssetUrlState;
  },
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => true,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://environment.test",
}));
vi.mock(import("~/state/assets"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  // Like the real query family, a minted URL stays cached until the atom is refreshed.
  const createUrl = Atom.family((_key: string) =>
    Atom.make(
      Effect.sync(() => ({
        relativeUrl: `/api/assets/mint-${++state.browserAssetMints}/page.html`,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })),
    ).pipe(Atom.keepAlive),
  );
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: ((target: { input: { resource: { path: string } } }) =>
        createUrl(target.input.resource.path)) as never,
    },
  };
});
vi.mock(import("~/browser/openFileInPreview"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    openFileInPreview: (async (input: Parameters<typeof actual.openFileInPreview>[0]) => {
      const result = await input.createAssetUrl({
        environmentId: input.threadRef.environmentId,
        input: {
          resource: {
            _tag: "workspace-file",
            threadId: input.threadRef.threadId,
            path: input.filePath,
          },
        },
      });
      if (result._tag === "Success") state.openedBrowserUrls.push(result.value.relativeUrl);
      return AsyncResult.success(undefined);
    }) as never,
  };
});
// The table reads the file through the server.
vi.mock(import("~/scient/dataTable/DataFileTable"), () => ({
  DataFileTable: ({ name }) => <div data-testid="data-table">{name}</div>,
}));
// The Word engine compiles a large WebAssembly bundle; these tests only need the URL it loads.
// Like the real reader, it stays open behind another view of the panel.
vi.mock(import("./OfficeFilePreview"), () => ({
  OfficeFilePreview: function ReaderStandIn({ src }: { src: string }) {
    const place = useShelfPlace();
    useEffect(() => place?.keep({ hide: () => true, show: () => {} }), [place]);
    const onDocument = use(SheetEditContext)?.onDocument;
    useEffect(() => {
      if (!onDocument || !state.sheet) return;
      onDocument(state.sheet as never);
      return () => onDocument(null);
    }, [onDocument]);
    return <div data-testid="office-preview">{src}</div>;
  },
}));
vi.mock(import("./FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <></> }));
vi.mock(import("./FileBrowserPanel"), () => ({
  default: ({ onRefreshSelectedFile }: { onRefreshSelectedFile?: () => void }) => (
    <div role="tree">
      {onRefreshSelectedFile ? (
        <button type="button" onClick={onRefreshSelectedFile}>
          Refresh workspace files
        </button>
      ) : null}
      <button type="button" role="treeitem" data-item-path="src/">
        src
      </button>
      <button type="button" role="treeitem" data-item-path="server.ts">
        server.ts
      </button>
    </div>
  ),
}));
vi.mock(import("../DiffWorkerPoolProvider"), () => ({
  // Like the real provider, a pool that is still starting unmounts the viewer it wraps.
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => (
    <>{state.diffWorkersReady ? children : null}</>
  ),
}));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: () => ({
    data: (useDraft() ?? state.file) as ProjectReadFileResult | null,
    error: null,
    isPending: state.reading,
    readError: state.readError,
    isNotFile: false,
    isFile: true,
    authoritativeData: state.file as ProjectReadFileResult | null,
    failure: null,
    failureReason: null,
    failureOsErrorCode: null,
    changedOnDisk: false,
    isOverwriting: false,
    refresh: state.fileRefresh,
  }),
  getOptimisticProjectFileQueryData: () => state.optimistic as ProjectReadFileResult | null,
  getUnsavedProjectFile: () => null,
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
    for (const listener of draftListeners) listener();
  },
  confirmProjectFileQueryData: () => true,
}));

vi.mock(import("~/scient/fileSurfaces/latexSurfaceImports"), async (original) => ({
  ...(await original()),
  preloadLatexVisual: state.warmVisual,
}));

import FilePreviewPanel from "./FilePreviewPanel";
import { useShelfPlace } from "~/scient/documentShelf/ScientDocumentShelf";
import { OfficeModeButton } from "~/scient/office/OfficeModeButton";
import { PanelFilesLayout } from "~/scient/rightPanel/PanelFilesColumn";
import { ScientRightPanelContent } from "~/scient/rightPanel/ScientRightPanelContent";
import { scientSourcesSurface } from "~/scient/rightPanel/surfaces";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import type { RightPanelSurface } from "../../rightPanelStore";

// query re-renders with each draft, as the real one does.
const draftListeners = new Set<() => void>();
function useDraft() {
  return useSyncExternalStore(
    (listener) => {
      draftListeners.add(listener);
      return () => draftListeners.delete(listener);
    },
    () => state.optimistic,
  );
}

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = [
    "t3code.fileExplorerOpen",
    "t3code.renderMarkdown",
    "scient.readWordFiles",
    "scient.readExcelFiles",
  ];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  localStorage.removeItem(keys[2]!);
  localStorage.removeItem(keys[3]!);
  state.wordEditing = null;
  state.excelEditing = false;
  state.sheet = null;
  state.keepsWord = false;
  state.file = null;
  state.reading = false;
  state.theme = "dark";
  state.canRead = true;
  state.canWrite = true;
  state.warmVisual.mockReset();
  state.readError = null;
  state.fileRefresh.mockReset();
  state.optimistic = null;
  state.assetUrl = { _tag: "Loading" };
  state.assetUrlForRevision = null;
  state.assetRenewed = null;
  state.assetResources = [];
  state.openedBrowserUrls = [];
  state.diffWorkersReady = true;
  let mints = 0;
  state.mintUrl.mockReset().mockImplementation(async () => `/assets/report.docx?mint=${++mints}`);
  state.writeFile.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  return {
    [Symbol.dispose]() {
      for (const [index, key] of keys.entries()) {
        const value = previous[index];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
}

function filePreview(
  relativePath: string,
  workspaceMutationId: string | null = null,
  reveal: { line: number; requestId: number } | null = null,
  thread = threadRef,
  onCiteFile?: import("~/scient/markdownEditor/markdownCitation").MarkdownCiteHandler,
) {
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      relativePath={relativePath}
      threadRef={thread}
      composerDraftTarget={thread}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={reveal?.line ?? null}
      revealRequestId={reveal?.requestId ?? 0}
      {...(onCiteFile ? { onCiteFile } : {})}
      onOpenFile={vi.fn()}
      htmlPresentationRequest={null}
      latexPresentationRequest={null}
      latexRootRelativePath={null}
      onFileMoved={vi.fn()}
      onFileRenamed={vi.fn()}
      onOpenFileSource={vi.fn()}
      onHtmlPresentationRequestHandled={vi.fn()}
      onLatexPresentationRequestHandled={vi.fn()}
      onNavigateFolder={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function withAppCss() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

function sized(children: ReactNode) {
  return (
    <div style={{ width: 500, height: 400, display: "flex", flexDirection: "column" }}>
      {children}
    </div>
  );
}

it("keeps the same runnable source editor when appearance changes", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const relativePath = "appearance.ts";
  const contents = "const a = 1;";
  state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
  await using screen = await render(sized(filePreview(relativePath)));
  const editor = () => screen.container.querySelector("diffs-container");
  await vi.waitFor(() => expect(editor()?.shadowRoot?.textContent).toContain(contents));
  const before = editor();
  state.theme = "light";
  await screen.rerender(sized(filePreview(relativePath)));
  expect(editor()).toBe(before);
});

it("moves the dialog's reading position into a panel already showing the same file", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const relativePath = "dialog-position.txt";
  const contents = Array.from({ length: 1000 }, (_, i) => `Line ${i}`).join("\n");
  state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
  state.canWrite = false;
  const savePosition = { current: null as (() => void) | null };
  const reveal = { line: 150, requestId: 42 };
  await using panel = await render(sized(filePreview(relativePath)));
  await using dialog = await render(
    sized(cloneElement(filePreview(relativePath, null, reveal), { dialog: true, savePosition })),
  );
  const scroller = (root: HTMLElement) =>
    root.querySelector<HTMLElement>(".file-preview-virtualizer")!;
  await vi.waitFor(() => expect(scroller(dialog.container).scrollTop).toBeGreaterThan(1000));
  const reading = scroller(dialog.container);
  reading.dispatchEvent(new WheelEvent("wheel"));
  reading.scrollTop = 6000;
  savePosition.current!();
  // The panel can mount before the dialog closes, and closing can reset the dialog's scroll.
  await panel.rerender(sized(filePreview(relativePath, null, reveal)));
  reading.scrollTop = 0;
  await dialog.unmount();
  await vi.waitFor(() => expect(scroller(panel.container).scrollTop).toBe(6000));
});

it("quotes formatted prose from the original external path without allowing edits", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const relativePath = "/other/notes.md";
  const contents = "Check **both** sites.";
  state.file = {
    relativePath,
    contents,
    byteLength: contents.length,
    truncated: false,
    outsideWorkspace: true,
    readOnly: true,
  };
  const cite = vi.fn(() => true);
  await using screen = await render(sized(filePreview(relativePath, null, null, threadRef, cite)));
  await expect.element(screen.getByText("both", { exact: true })).toBeVisible();
  const paragraph = screen.container.querySelector("p")!;
  expect(paragraph.isContentEditable).toBe(false);
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  const ask = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Ask in chat"]');
    if (!button) throw new Error("Missing quote action");
    return button;
  });
  await userEvent.click(ask);
  expect(cite).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "file",
      path: relativePath,
      cwd: "/workspace",
      text: "Check both sites.",
      origin: "saved",
    }),
    expect.anything(),
    expect.anything(),
  );
});

it("keeps an external Markdown draft visible when the host revokes editing", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const relativePath = "/other/draft.md";
  const contents = "# Field notes\n";
  const initial = {
    relativePath,
    contents,
    byteLength: contents.length,
    truncated: false,
    outsideWorkspace: true,
    readOnly: false,
    revision: "sha256:6dee00912e04967cbd753e929428d5844cd40a9a7122df24484a0fd5cb4f4972",
  };
  state.file = initial;
  state.writeFile.mockImplementation(async () => AsyncResult.success(initial));
  await using screen = await render(sized(filePreview(relativePath)));
  await userEvent.click(screen.getByText("Field notes"));
  const editor = screen.container.querySelector(".ProseMirror[contenteditable=true]");
  expect(editor).not.toBeNull();
  await userEvent.keyboard("Edited");
  await vi.waitFor(() => expect(editor?.textContent).toContain("Edited"));
  state.file = { ...initial, readOnly: true };
  await screen.rerender(sized(filePreview(relativePath)));
  expect(screen.container.querySelector(".ProseMirror")).toBe(editor);
  expect(editor?.textContent).toContain("Edited");
});

const terminal: RightPanelSurface = {
  kind: "terminal",
  id: "terminal:one",
  resourceId: "one",
  terminalIds: ["one"],
  activeTerminalId: "one",
};
const file = (relativePath: string): Extract<RightPanelSurface, { kind: "file" }> => ({
  kind: "file",
  id: `file:${relativePath}`,
  relativePath,
  revealLine: null,
  revealRequestId: 0,
});
const attachment = (name: string): RightPanelSurface => ({
  ...file(name),
  id: `attachment:${name}`,
  attachment: { type: "file", id: name, name, mimeType: "application/octet-stream", sizeBytes: 1 },
});
const pdf = file("paper.PDF");
const keptPanel = "[data-right-panel-kept-surface]";

function panel(surface: RightPanelSurface, surfaces: RightPanelSurface[], thread = "first") {
  const threadRef = { environmentId, threadId: ThreadId.make(thread) };
  const content = (
    <RightPanelSurfaceContent
      surface={surface.kind === "scient" ? null : surface}
      surfaces={surfaces}
      activeSurfaceId={surface.id}
      environmentId={environmentId}
      threadRef={threadRef}
      serverThreadRef={threadRef}
      visible
      composerDraftTarget={threadRef}
      keybindings={[]}
      previewScripts={undefined}
      workspaceMutationId={null}
      workspaceRevision={null}
      getShortcutContext={vi.fn()}
      onSendAnnotation={vi.fn()}
      onCloseSurface={vi.fn()}
      issuesSupported={false}
      sideChatParentPanel={{ hostRef: threadRef, openToolDiff: vi.fn(), runShellCommand: vi.fn() }}
      terminal={{
        launchContext: null,
        keybindings: [],
        onAddTerminalContext: vi.fn(),
        onSplitTerminal: vi.fn(),
        onSplitTerminalVertical: vi.fn(),
        onNewTerminal: vi.fn(),
        onActiveTerminalChange: vi.fn(),
        onCloseTerminal: vi.fn(),
      }}
      pullRequest={{
        capabilityKnown: false,
        supported: false,
        projectId: null,
        pullRequests: [],
        linkedPullRequest: null,
        branchPullRequest: null,
        onBack: undefined,
      }}
      files={{
        projectName: "Project",
        workspaceRoot: "/workspace",
        availableEditors: [],
        pendingSurfaceIds: new Set(),
        onOpenFile: vi.fn(),
        onPendingChange: vi.fn(),
        scientPanelProps: (tab) => ({
          relativePath: tab.kind === "file" ? tab.relativePath : null,
          projectName: "Project",
          htmlPresentationRequest: null,
          latexPresentationRequest: null,
          latexRootRelativePath: null,
          onFileMoved: vi.fn(),
          onFileRenamed: vi.fn(),
          onOpenFileSource: vi.fn(),
          onHtmlPresentationRequestHandled: vi.fn(),
          onLatexPresentationRequestHandled: vi.fn(),
        }),
      }}
    />
  );
  return (
    <PanelFilesLayout
      surface={surface}
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      workspaceMutationId={null}
      onOpenFile={vi.fn()}
      onOpenFileSource={vi.fn()}
    >
      {surface.kind === "scient" ? (
        <ScientRightPanelContent
          surface={surface}
          activeThreadRef={threadRef}
          activeThread={threadRef}
          activeProject={{ title: "Project" }}
          activeWorkspaceRoot="/workspace"
          availableEditors={[]}
          keybindings={[]}
          closeRightPanelSurface={vi.fn()}
          openScientSourcePdf={vi.fn()}
          onRevealRecordingComposer={vi.fn()}
          openFileSourceSurface={vi.fn()}
        />
      ) : null}
      {content}
    </PanelFilesLayout>
  );
}

function servePdf(text: string, fileRevision: string) {
  const url = URL.createObjectURL(
    new Blob([pdfBytes([[text]]).slice().buffer], { type: "application/pdf" }),
  );
  state.assetUrl = { _tag: "Success", url, fileRevision, expiresAt: Number.MAX_SAFE_INTEGER };
  return { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
}

it("parks an opened workspace PDF behind Terminal without an Office tab", async () => {
  using _settings = setup();
  using _style = withAppCss();
  using _pdf = servePdf("Parked paper", "r1");
  const notes = file("notes.md");
  const tabs = [terminal, pdf, notes, file("unseen.pdf")];
  await using screen = await render(sized(panel(terminal, tabs)));
  expect(screen.container.querySelector(keptPanel)).toBeNull();
  await screen.rerender(sized(panel(pdf, tabs)));
  await waitForText(screen.container, "Parked paper");
  const reader = screen.container.querySelector(".scient-pdf-reader")!;
  await screen.rerender(sized(panel(terminal, tabs)));
  expect(reader.isConnected).toBe(true);
  expect(reader.closest("[aria-hidden=true][inert]")).not.toBeNull();
  await screen.rerender(sized(panel(pdf, tabs)));
  expect(screen.container.querySelector(".scient-pdf-reader")).toBe(reader);
  expect(reader.closest("[inert]")).toBeNull();

  await screen.rerender(sized(panel(notes, tabs)));
  await screen.rerender(sized(panel(terminal, tabs)));
  expect(reader.isConnected).toBe(true);
  const remaining = tabs.filter((tab) => tab !== pdf);
  await screen.rerender(sized(panel(terminal, remaining)));
  expect(screen.container.querySelector(keptPanel)).toBeNull();

  // Another thread can render the same workspace panel without ever opening this PDF.
  await screen.rerender(sized(panel(pdf, tabs)));
  await waitForText(screen.container, "Parked paper");
  await screen.rerender(sized(panel(notes, tabs, "second")));
  expect(screen.container.querySelector(".scient-pdf-reader")).toBeNull();
  await screen.rerender(sized(panel(terminal, tabs, "second")));
  expect(screen.container.querySelector(keptPanel)).toBeNull();
});

it("gives each thread its own reader when both show the same PDF", async () => {
  using _settings = setup();
  using _style = withAppCss();
  using _pdf = servePdf("Shared paper", "shared");
  await using screen = await render(sized(panel(pdf, [pdf])));
  await waitForText(screen.container, "Shared paper");
  const firstReader = screen.container.querySelector(".scient-pdf-reader")!;
  await screen.rerender(sized(panel(pdf, [pdf], "second")));
  await waitForText(screen.container, "Shared paper");
  expect(firstReader.isConnected).toBe(false);
  expect(screen.container.querySelectorAll(".scient-pdf-reader")).toHaveLength(1);
});

it("keeps the same Markdown editor when switching threads in one workspace", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const notes = file("shared.md");
  const contents = "# Shared notes\n";
  const initial = {
    relativePath: notes.relativePath,
    contents,
    byteLength: contents.length,
    truncated: false,
    readOnly: false,
    revision: "sha256:783965be6baae75522803bbb2fbc3bb3d2bc0253b69a396b75aff35b8e2b5924",
  };
  state.file = initial;
  state.writeFile.mockImplementation(async () => AsyncResult.success(initial));
  await using screen = await render(sized(panel(notes, [notes])));
  await expect.element(screen.getByText("Shared notes")).toBeVisible();
  const editor = screen.container.querySelector(".ProseMirror[contenteditable=true]");
  expect(editor).not.toBeNull();
  await screen.rerender(sized(panel(notes, [notes], "second")));
  expect(screen.container.querySelector(".ProseMirror[contenteditable=true]")).toBe(editor);
});

it("keeps the PDF reader behind Library with the Files column open", async () => {
  using _settings = setup();
  using _style = withAppCss();
  localStorage.setItem("t3code.fileExplorerOpen", "true");
  const library = scientSourcesSurface();
  const tabs = [pdf, library];
  using _pdf = servePdf("Library paper", "library");
  await using screen = await render(sized(panel(pdf, tabs)));
  await waitForText(screen.container, "Library paper");
  const reader = screen.container.querySelector(".scient-pdf-reader")!;
  await screen.rerender(sized(panel(library, tabs)));
  await expect.element(screen.getByText("Loading sources…")).toBeVisible();
  expect(reader.isConnected).toBe(true);
  expect(reader.closest("[aria-hidden=true][inert]")).not.toBeNull();
  expect(screen.container.querySelectorAll('[role="tree"]')).toHaveLength(1);
  await screen.rerender(sized(panel(pdf, tabs)));
  expect(screen.container.querySelector(".scient-pdf-reader")).toBe(reader);
  expect(reader.closest("[inert]")).toBeNull();
  expect(screen.container.textContent).not.toContain("Loading sources…");
});

it("falls back to the preceding PDF when the latest tab closes behind Terminal", async () => {
  using _settings = setup();
  using _style = withAppCss();
  const first = file("/other/external.pdf");
  const tabs = [first, pdf, terminal];
  using _pdf = servePdf("Outside paper", "outside");
  await using screen = await render(sized(panel(first, tabs)));
  const outsideText = await waitForText(screen.container, "Outside paper");
  const reader = outsideText.parentElement!.closest(".scient-pdf-reader")!;
  // The fixture supplies one current URL. Track the original text node across both switches.
  const outsideAsset = state.assetUrl;
  using _second = servePdf("Inside paper", "inside");
  await screen.rerender(sized(panel(pdf, tabs)));
  const insideText = await waitForText(screen.container, "Inside paper");
  expect(insideText.parentElement!.closest("[inert]")).toBeNull();
  expect(reader.contains(insideText)).toBe(false);
  expect(reader.contains(outsideText)).toBe(true);
  expect(screen.container.querySelectorAll(".scient-pdf-reader")).toHaveLength(2);
  expect(reader.closest("[aria-hidden=true][inert]")).not.toBeNull();
  await screen.rerender(sized(panel(terminal, tabs)));
  state.assetUrl = outsideAsset;
  await screen.rerender(sized(panel(terminal, [first, terminal])));
  expect(reader.isConnected).toBe(true);
  await screen.rerender(sized(panel(first, [first, terminal])));
  expect(reader.closest("[inert]")).toBeNull();
  expect(reader.isConnected).toBe(true);
  expect(reader.contains(outsideText)).toBe(true);
  expect(reader.textContent).toContain("Outside paper");
  expect(reader.textContent).not.toContain("Inside paper");
});

it("preserves all three Office attachment slots and drops a PDF attachment", async () => {
  using _settings = setup();
  const office = ["a.docx", "b.docx", "c.docx"].map(attachment);
  const upload = attachment("uploaded.PDF");
  const tabs = [terminal, ...office, pdf, upload];
  await using screen = await render(panel(terminal, tabs));
  for (const tab of office) await screen.rerender(panel(tab, tabs));
  const panels = Array.from(screen.container.querySelectorAll(keptPanel));
  expect(panels).toHaveLength(3);
  await screen.rerender(panel(pdf, tabs));
  const workspace = screen.container.querySelector(`${keptPanel}:not([inert])`)!;
  await screen.rerender(panel(upload, tabs));
  const attachmentPanel = screen.container.querySelector(`${keptPanel}:not([inert])`)!;
  await screen.rerender(panel(terminal, tabs));
  expect(attachmentPanel.isConnected).toBe(false);
  expect(workspace.isConnected).toBe(true);
  for (const node of panels) expect(node.isConnected).toBe(true);
});

// A refresh renews a PDF.js preview's document.
describe("workspace PDF preview refresh", () => {
  it("replaces a PDF preview with the renewed document on refresh", async () => {
    using _settings = setup();
    using _style = withAppCss();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const pdfUrl = (text: string) =>
      URL.createObjectURL(
        new Blob([pdfBytes([[text]]).slice().buffer], { type: "application/pdf" }),
      );
    const v1Url = pdfUrl("Report v1");
    const v2Url = pdfUrl("Report v2");
    try {
      state.assetUrl = { _tag: "Success", url: v1Url, expiresAt: Number.MAX_SAFE_INTEGER };
      state.assetRenewed = { _tag: "Success", url: v2Url, expiresAt: Number.MAX_SAFE_INTEGER };
      await using screen = await render(sized(filePreview("report.pdf")));
      await waitForText(screen.container, "Report v1");

      await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

      await waitForText(screen.container, "Report v2");
      expect(screen.container.textContent).not.toContain("Report v1");
      expect(state.fileRefresh).not.toHaveBeenCalled();
    } finally {
      URL.revokeObjectURL(v1Url);
      URL.revokeObjectURL(v2Url);
    }
  });
});

// A saved thread's project video is signed as a media file: the rooted workspace-file locator
// only covers pages and images, so the server refused every video.
describe("workspace video preview", () => {
  it("asks for a saved thread's project video as a media file", async () => {
    using _settings = setup();
    await using _screen = await render(filePreview("artifacts/clip.mp4"));
    await vi.waitFor(() => expect(state.assetResources).not.toHaveLength(0));
    expect(state.assetResources).toContainEqual({
      _tag: "media-file",
      threadId: threadRef.threadId,
      path: "/workspace/artifacts/clip.mp4",
    });
    expect(state.assetResources).not.toContainEqual(
      expect.objectContaining({ _tag: "workspace-file" }),
    );
  });
});

describe("a file that changes on disk while its editor is still attaching", () => {
  const undo = isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}";
  const content = () =>
    document
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[data-content][contenteditable="true"]');
  const show = (relativePath: string, contents: string) => {
    state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
    return sized(filePreview(relativePath));
  };

  const typeOnFirstLine = async (text: string) => {
    await userEvent.click(content()!.querySelector<HTMLElement>('[data-line="1"]')!, {
      force: true,
    });
    await userEvent.keyboard(text);
  };

  /** Opens `before` and shows `after` once the editor takes input, one frame before it attaches. */
  async function openWhileAttaching(
    stack: AsyncDisposableStack,
    path: string,
    before: string,
    after: string,
  ) {
    // A frame requested before this one runs first, so later ones wait for `runFrames`.
    await new Promise<void>((resolve) => queueRender(() => resolve()));
    const frames: FrameRequestCallback[] = [];
    const runFrames = () => {
      for (const frame of frames.splice(0)) frame(Number(document.timeline.currentTime ?? 0));
    };
    // Pierre's render queue is shared: a frame left behind would stop it for every later test.
    stack.defer(runFrames);
    stack.use(
      stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame)),
    );
    const screen = stack.use(await render(show(path, before)));
    await vi.waitFor(() => {
      if (!content()) runFrames();
      expect(content()).toBeTruthy();
    });
    await screen.rerender(show(path, after));
    return {
      async attach() {
        await vi.waitFor(() => {
          runFrames();
          expect(frames).toHaveLength(0);
        });
      },
    };
  }

  it("does not undo the change", async () => {
    using _settings = setup();
    await using stack = new AsyncDisposableStack();
    const file = await openWhileAttaching(stack, "attach-undo.ts", "one = 1;\n", "one = 2;\n");
    await file.attach();
    content()!.focus();
    await userEvent.keyboard(undo);
    await file.attach();
    expect(content()?.textContent).toContain("one = 2;");
    expect(state.optimistic).toBeNull();
  });

  it("saves what is typed before it attaches on top of the change", async () => {
    using _settings = setup();
    await using stack = new AsyncDisposableStack();
    const file = await openWhileAttaching(stack, "attach-type.ts", "one = 1;\n", "one = 2;\n");
    await typeOnFirstLine("x");
    await file.attach();
    expect(state.optimistic?.contents).toContain("x");
    expect(state.optimistic?.contents.replace("x", "")).toBe("one = 2;\n");
  });

  it("types on the new disk version before attach when a closed file reopens", async () => {
    using _settings = setup();
    const path = "attach-reopened.ts";
    {
      await using _screen = await render(show(path, "one = 1;\n"));
      await vi.waitFor(() => expect(content()?.textContent).toContain("one = 1;"));
      await typeOnFirstLine("y");
      await vi.waitFor(() => expect(state.optimistic?.contents).toContain("y"));
    }
    state.optimistic = null;
    await using stack = new AsyncDisposableStack();
    const disk = "one = 2;\n";
    const file = await openWhileAttaching(stack, path, disk, disk);
    await typeOnFirstLine("x");
    await file.attach();
    expect(state.optimistic).toMatchObject({ contents: "one = 2;x\n" });
  });

  it("undoes only the retained typing, keeping the outside change through a second Undo", async () => {
    using _settings = setup();
    const path = "attach-retained.ts";
    {
      await using _screen = await render(show(path, "one = 1;\n"));
      await vi.waitFor(() => expect(content()).toBeTruthy());
      await typeOnFirstLine("x");
      await vi.waitFor(() => expect(state.optimistic?.contents).toContain("x"));
    }
    const saved = state.optimistic!.contents;
    state.optimistic = null;
    await using stack = new AsyncDisposableStack();
    const file = await openWhileAttaching(stack, path, saved, `${saved}two = 2;\n`);
    await file.attach();
    content()!.focus();
    await userEvent.keyboard(undo);
    await file.attach();
    // The first Undo belongs to the author. The appended line belongs to disk.
    expect(content()?.textContent).toContain("one = 1;two = 2;");
    expect(state.optimistic).toMatchObject({ contents: "one = 1;\ntwo = 2;\n" });
    await userEvent.keyboard(undo);
    await file.attach();
    expect(content()?.textContent).toContain("one = 1;two = 2;");
    expect(state.optimistic).toMatchObject({ contents: "one = 1;\ntwo = 2;\n" });
  });
});

describe("an open Markdown document's two views", () => {
  // An editable file with a known revision, as the draft test above opens one.
  const notesPath = "/other/paired.md";
  const notes = "# Field notes\n";
  function openNotes() {
    const file = {
      relativePath: notesPath,
      contents: notes,
      byteLength: notes.length,
      truncated: false,
      outsideWorkspace: true,
      readOnly: false,
      revision: "sha256:6dee00912e04967cbd753e929428d5844cd40a9a7122df24484a0fd5cb4f4972",
    };
    state.file = file;
    // Opening the document reads it through the same file commands a save would use.
    state.writeFile.mockImplementation(async () => AsyncResult.success(file));
  }
  const paired = () => document.querySelector<HTMLElement>("[data-markdown-paired-views]");

  it("switches to Source and back with the toggle, without saving or rebuilding either", async () => {
    using _settings = setup();
    using _style = withAppCss();
    openNotes();
    await using screen = await render(sized(filePreview(notesPath)));
    await expect.element(screen.getByText("Field notes")).toBeVisible();
    const rich = screen.container.querySelector(".ProseMirror");
    expect(rich).not.toBeNull();
    expect(paired()?.dataset.activeView).toBe("rendered");
    const fileCommands = state.writeFile.mock.calls.length;

    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    await expect.poll(() => paired()?.dataset.activeView).toBe("source");
    await expect.element(screen.getByRole("textbox")).toHaveTextContent("# Field notes");
    // The rich editor stays, hidden, with its document; the switch saved nothing.
    expect(rich?.isConnected).toBe(true);
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Show rendered markdown" }));
    await expect.poll(() => paired()?.dataset.activeView).toBe("rendered");
    expect(screen.container.querySelector(".ProseMirror")).toBe(rich);
    expect(state.writeFile.mock.calls.length).toBe(fileCommands);
  });

  it("stops a switch the toggle started when it is pressed again while waiting", async () => {
    using _settings = setup();
    using _style = withAppCss();
    openNotes();
    await using screen = await render(sized(filePreview(notesPath)));
    await expect.element(screen.getByText("Field notes")).toBeVisible();
    const rich = screen.container.querySelector<HTMLElement>(".ProseMirror")!;
    const fileCommands = state.writeFile.mock.calls.length;
    // An input method is composing in Rendered: the switch waits for it to finish.
    rich.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    const stop = screen.getByRole("button", { name: "Stop opening markdown source" });
    await expect.element(stop).toBeVisible();
    expect(paired()?.dataset.activeView).toBe("rendered");
    // The writer sees the wait, and a screen reader hears it.
    await expect
      .poll(() => document.querySelector('[data-markdown-switch-status="preparing"]')?.textContent)
      .toContain("Opening markdown source…");
    const announcement = document.querySelector("[data-markdown-switch-announcement]");
    expect(announcement?.getAttribute("role")).toBe("status");
    expect(announcement?.textContent).toBe("Opening markdown source…");

    await userEvent.click(stop);
    await expect
      .element(screen.getByRole("button", { name: "Show markdown source" }))
      .toBeVisible();
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    // The composition ends, and nothing switches: the request is gone.
    rich.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await expect
      .element(screen.getByRole("button", { name: "Show markdown source" }))
      .toBeVisible();
    expect(paired()?.dataset.activeView).toBe("rendered");
    expect(state.writeFile.mock.calls.length).toBe(fileCommands);
  });

  it("keeps the Rendered controls while a line reveal waits for composition", async () => {
    using _settings = setup();
    using _style = withAppCss();
    openNotes();
    await using screen = await render(sized(filePreview(notesPath)));
    await expect.element(screen.getByText("Field notes")).toBeVisible();
    const rich = screen.container.querySelector<HTMLElement>(".ProseMirror")!;
    const wrap = screen.getByRole("button", { name: /word wrap/u });
    rich.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));

    await screen.rerender(sized(filePreview(notesPath, null, { line: 1, requestId: 1 })));
    const stop = screen.getByRole("button", { name: "Stop opening markdown source" });
    await expect.element(stop).toBeVisible();
    expect(paired()?.dataset.activeView).toBe("rendered");
    expect(wrap.query()).toBeNull();

    await userEvent.click(stop);
    rich.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    await expect.element(wrap).toBeVisible();
    expect(paired()?.dataset.activeView).toBe("source");
  });

  it("opens a long document straight in Rendered, editable on the whole text", async () => {
    using _settings = setup();
    using _style = withAppCss();
    // Over the length Rendered opens at once: parsed off the main thread first.
    const paragraphs = Array.from(
      { length: 300 },
      (_, i) => `Paragraph ${i} of a long field log, with words enough to pass the length.`,
    );
    const contents = `# Long notes\n\n${paragraphs.join("\n\n")}\n`;
    expect(contents.length).toBeGreaterThan(16 * 1024);
    const bytes = new TextEncoder().encode(contents);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const file = {
      relativePath: "/other/long.md",
      contents,
      byteLength: bytes.length,
      truncated: false,
      outsideWorkspace: true,
      readOnly: false,
      revision: `sha256:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
    };
    state.file = file;
    state.writeFile.mockImplementation(async () => AsyncResult.success(file));
    await using screen = await render(sized(filePreview(file.relativePath)));
    const renderedText = () => screen.container.querySelector(".ProseMirror")?.textContent ?? "";
    await expect
      .poll(renderedText, { timeout: 10_000 })
      .toContain("Paragraph 299 of a long field log");
    expect(paired()?.dataset.activeView).toBe("rendered");
    expect(document.querySelector("[data-markdown-rendered-opening]")).toBeNull();
    expect(document.querySelector("[data-markdown-switch-status]")).toBeNull();
    await userEvent.click(screen.getByText("Long notes"));
    await userEvent.keyboard("{End}!");
    await expect.poll(renderedText).toContain("Long notes!");
  });

  /** The shadow root of the Source editor (Pierre). */
  function sourceRoot() {
    const root = document.querySelector("diffs-container")?.shadowRoot;
    if (!root) throw new Error("Source is not shown.");
    return root as ShadowRoot & { getSelection(): Selection };
  }

  /** The row showing `needle` in Source, and where its last character ends in that row. */
  function sourcePointAfter(needle: string) {
    const walker = document.createTreeWalker(sourceRoot(), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      const row = node.parentElement?.closest<HTMLElement>("[data-line]");
      if (at < 0 || !row) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
      const end = range.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return {
        row,
        top: box.top,
        x: end.right - box.left - 1,
        y: end.top + end.height / 2 - box.top,
      };
    }
    return null;
  }

  /** A real click in Source right after `needle`, once its row stops moving. */
  async function clickInSourceAfter(needle: string) {
    sourcePointAfter(needle)?.row.scrollIntoView({ block: "center" });
    let last: number | undefined;
    await expect
      .poll(() => {
        const top = sourcePointAfter(needle)?.top;
        const settled = top !== undefined && top === last;
        last = top;
        return settled;
      })
      .toBe(true);
    const point = sourcePointAfter(needle)!;
    point.row.dataset.testid = "source-row";
    // Pierre draws its line button over the row's start; the click goes to the text under it.
    await userEvent.click(page.getByTestId("source-row"), {
      position: { x: point.x, y: point.y },
      force: true,
    });
    delete point.row.dataset.testid;
    const selection = sourceRoot().getSelection();
    expect(selection.focusNode?.textContent?.slice(0, selection.focusOffset)).toMatch(
      new RegExp(`${needle}$`, "u"),
    );
  }

  it("carries Source's clicked caret through its own toggle only, typed after or not", async () => {
    using _settings = setup();
    using _style = withAppCss();
    const bytes = new TextEncoder().encode(richMarkdown);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const file = {
      relativePath: "/other/rich.md",
      contents: richMarkdown,
      byteLength: bytes.length,
      truncated: false,
      outsideWorkspace: true,
      readOnly: false,
      revision: `sha256:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
    };
    state.file = file;
    state.writeFile.mockImplementation(async () => AsyncResult.success(file));
    await using screen = await render(sized(filePreview(file.relativePath)));
    const renderedText = () => screen.container.querySelector(".ProseMirror")?.textContent ?? "";
    await expect.poll(renderedText).toContain("Rich fixture");
    // Rendered keeps a caret of its own at the top, which the switch must replace.
    const steps = [
      { needle: "⟦P02⟧ Footnote", typed: "" },
      { needle: "⟦P03⟧ Inline", typed: "Zq" },
      { needle: "⟦P07⟧ Emoji", typed: "" },
      { needle: "⟦L07⟧ one", typed: "Zq" },
    ];
    for (const [index, { needle, typed }] of steps.entries()) {
      await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
      await expect.poll(() => paired()?.dataset.activeView).toBe("source");
      await expect.poll(() => sourceRoot().textContent).toContain(needle);
      await clickInSourceAfter(needle);
      if (typed !== "") {
        await userEvent.keyboard(typed);
        await expect.poll(() => sourceRoot().textContent).toContain(needle + typed);
      }
      await userEvent.click(screen.getByRole("button", { name: "Show rendered markdown" }));
      await expect.poll(() => paired()?.dataset.activeView).toBe("rendered");
      // No click: the switch hands Rendered the caret Source had.
      const token = `Wv${index}V`;
      await userEvent.keyboard(token);
      await expect.poll(renderedText).toContain(needle + typed + token);
    }
    await userEvent.click(screen.getByRole("button", { name: "Show markdown source" }));
    // Source can show the text before the switch places its caret, which would undo a click.
    await expect.poll(() => paired()?.dataset.activeView).toBe("source");
    for (const [index, { needle, typed }] of steps.entries())
      await expect.poll(() => sourceRoot().textContent).toContain(`${needle}${typed}Wv${index}V`);

    // Only the toggle keeps the caret: another press in the same toolbar still dismisses it.
    await clickInSourceAfter("⟦END⟧ Final");
    await userEvent.click(screen.getByRole("button", { name: /word wrap/u }));
    expect(sourceRoot().getSelection().rangeCount).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Show rendered markdown" }));
    await expect.poll(() => paired()?.dataset.activeView).toBe("rendered");
    await userEvent.keyboard("Nx");
    await expect.poll(renderedText).toContain("Nx");
    expect(renderedText()).not.toContain("⟦END⟧ FinalNx");
  });
});

describe("reading and editing a project Word file", () => {
  const word = { _tag: "Success", url: "/assets/report.docx", expiresAt: 1e15 } as const;

  it("goes to the reader once typing is saved, remembers that, and comes back to the editor", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.assetUrl = word;
    await using screen = await render(sized(filePreview("report.docx")));
    const editor = screen.getByTestId("word-editor");
    const reader = screen.getByTestId("office-preview");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await button("Type").click();
    await button("Read").click();
    // The reader shows the file, so it waits for what was typed to be in there.
    await expect.element(editor).toBeVisible();
    expect(reader.query()).toBeNull();
    await button("Saved").click();
    await expect.element(reader).toBeVisible();
    await expect.element(button("Edit")).toBeVisible();
    expect(button("Read").query()).toBeNull();

    await screen.rerender(sized(filePreview("other.docx")));
    // The first file's reader stays behind it, hidden.
    await expect.element(reader.last()).toBeVisible();
    await button("Edit").click();
    await expect.element(editor).toBeVisible();
  });

  it.each(["Labs", "another tab"])(
    "keeps an open editor until its text is saved when %s ends Word editing",
    async (from) => {
      using _settings = setup();
      state.wordEditing = true;
      state.assetUrl = word;
      await using screen = await render(sized(filePreview("report.docx")));
      const editor = screen.getByTestId("word-editor");
      const button = (name: string) => screen.getByRole("button", { name, exact: true });
      await button("Type").click();
      const typedIn = editor.element();
      if (from === "Labs") state.wordEditing = false;
      else {
        localStorage.setItem("scient.readWordFiles", "true");
        window.dispatchEvent(new StorageEvent("storage", { key: "scient.readWordFiles" }));
      }
      await screen.rerender(sized(filePreview("report.docx")));
      // The same editor, not a new one that lost what was typed.
      expect(editor.element()).toBe(typedIn);
      expect(screen.getByTestId("office-preview").query()).toBeNull();
      await button("Saved").click();
      await expect.element(screen.getByTestId("office-preview")).toBeVisible();
      expect(button("Edit").query() !== null).toBe(from === "another tab");
    },
  );

  it("leaves the view of another file alone when Word editing is turned off", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.assetUrl = word;
    await using screen = await render(sized(filePreview("deck.pptx")));
    const deck = screen.getByTestId("office-preview");
    await expect.element(deck).toBeVisible();
    const shown = deck.element();
    state.wordEditing = false;
    await screen.rerender(sized(filePreview("deck.pptx")));
    expect(deck.element()).toBe(shown);
  });

  it("reads the file anew after editing, without waiting for a file notification", async () => {
    using _settings = setup();
    state.wordEditing = true;
    localStorage.setItem("scient.readWordFiles", "true");
    const revisions = new Map<string | null | undefined, string>();
    let onDisk = "v1";
    state.assetUrlForRevision = (token) => {
      // As the real cache: one answer for each token.
      const fileRevision = revisions.get(token) ?? onDisk;
      revisions.set(token, fileRevision);
      return { _tag: "Success", url: `/assets/${fileRevision}`, expiresAt: 1e15, fileRevision };
    };
    await using screen = await render(sized(filePreview("report.docx")));
    const reader = screen.getByTestId("office-preview");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    // Each opened reader fetches its file by a link of its own.
    await expect.element(reader).toHaveTextContent("/assets/report.docx?mint=1");
    await button("Edit").click();
    await expect.element(screen.getByTestId("word-editor")).toBeVisible();
    onDisk = "v2";
    await button("Read").click();
    await expect.element(reader).toHaveTextContent("/assets/report.docx?mint=2");
  });

  it("goes to the reader when the browser has no room for the choice", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.assetUrl = word;
    await using screen = await render(sized(filePreview("report.docx")));
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await screen.getByRole("button", { name: "Read", exact: true }).click();
      await expect.element(screen.getByTestId("office-preview")).toBeVisible();
    } finally {
      full.mockRestore();
      report.mockRestore();
    }
    // Forgets the choice this tab still holds.
    await screen.getByRole("button", { name: "Edit", exact: true }).click();
  });

  it("is not held by what another writer cannot save once the editor was left", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.keepsWord = true;
    state.assetUrl = word;
    const pending: boolean[] = [];
    const view = () => {
      const panel = filePreview("report.docx");
      const onPendingChange = (_path: string, isPending: boolean) => pending.push(isPending);
      return sized(cloneElement(panel, { onPendingChange }));
    };
    await using screen = await render(view());
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await button("Read").click();
    await expect.element(screen.getByTestId("office-preview")).toBeVisible();
    // The editor behind the reader hears that the shared document could not be saved.
    state.wordStatus(false, false);
    expect(pending).not.toContain(true);
    // What this window wrote there counts, also when it was only on its way.
    state.wordStatus(false, true);
    expect(pending.at(-1)).toBe(true);
    state.wordStatus(true, true);
    pending.length = 0;
    // Back in the editor, which shows why, it counts again.
    await button("Edit").click();
    await expect.element(button("Read")).toBeVisible();
    state.wordStatus(false, false);
    expect(pending).toContain(true);
  });

  it.each([
    { name: "turned off in Labs", wordEditing: false, canWrite: true },
    { name: "without write access", wordEditing: true, canWrite: false },
  ])("offers only the reader when Word editing is $name", async ({ wordEditing, canWrite }) => {
    using _settings = setup();
    state.wordEditing = wordEditing;
    state.canWrite = canWrite;
    state.assetUrl = word;
    await using screen = await render(sized(filePreview("report.docx")));
    await expect.element(screen.getByTestId("office-preview")).toBeVisible();
    expect(screen.getByTestId("word-editor").query()).toBeNull();
    for (const name of ["Edit", "Read"])
      expect(screen.getByRole("button", { name, exact: true }).query()).toBeNull();
  });
});

describe("reading and editing a project workbook", () => {
  const book = { _tag: "Success", url: "/assets/data.xlsx", expiresAt: 1e15 } as const;

  it("goes to the table and back, and remembers which for other workbooks", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.excelEditing = true;
    state.assetUrl = book;
    await using screen = await render(sized(filePreview("data.xlsx")));
    const editor = screen.getByTestId("office-preview");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await expect.element(editor).toBeVisible();
    await button("Read").click();
    await expect.element(screen.getByTestId("data-table")).toBeVisible();
    await expect.element(button("Edit")).toBeVisible();
    expect(button("Read").query()).toBeNull();
    await screen.rerender(sized(filePreview("other.xlsx")));
    await button("Edit").click();
    await expect.element(editor).toBeVisible();
  });

  /** An open workbook whose edits can be stored or not. */
  const openSheet = (stores: boolean) => {
    let unkept = false;
    const tell = new Set<() => void>();
    const store = (works: boolean) => {
      stores = works;
      unkept = !works;
      for (const one of tell) one();
    };
    state.sheet = {
      subscribe: (one: () => void) => (tell.add(one), () => tell.delete(one)),
      snapshot: () => ({ unkept }),
      look: async () => false,
      settled: async () => {
        if (unkept === stores) store(stores);
        return stores;
      },
    };
    return store;
  };

  it("leaves an open workbook for the table when Excel editing is turned off behind it", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.excelEditing = true;
    state.assetUrl = book;
    openSheet(true);
    await using screen = await render(sized(filePreview("data.xlsx")));
    await expect.element(screen.getByTestId("office-preview")).toBeVisible();
    state.excelEditing = false;
    await screen.rerender(sized(filePreview("data.xlsx")));
    await expect.element(screen.getByTestId("data-table")).toBeVisible();
    // It is closed, not only out of sight, so that another window can edit the file.
    await expect.poll(() => screen.getByTestId("office-preview").query()).toBeNull();
    for (const name of ["Edit", "Read"])
      expect(screen.getByRole("button", { name, exact: true }).query()).toBeNull();
    // Turned off is no choice to read.
    state.excelEditing = true;
    await screen.rerender(sized(filePreview("data.xlsx")));
    await expect.element(screen.getByTestId("office-preview")).toBeVisible();
  });

  it("keeps other open files as they are when Excel editing is turned off", async () => {
    using _settings = setup();
    state.wordEditing = true;
    state.excelEditing = true;
    state.keepsWord = true;
    state.assetUrl = book;
    const store = openSheet(false);
    await using screen = await render(sized(filePreview("data.xlsx")));
    const editor = screen.getByTestId("office-preview");
    await expect.element(editor).toBeVisible();
    const sheet = editor.element();
    await screen.rerender(sized(filePreview("report.docx")));
    await expect.element(screen.getByTestId("word-editor")).toBeVisible();
    const word = screen.getByTestId("word-editor").element();
    state.excelEditing = false;
    await screen.rerender(sized(filePreview("report.docx")));
    expect([sheet.isConnected, word.isConnected]).toEqual([true, true]);
    // Its edits are only in this window, so it is still there on coming back.
    await screen.rerender(sized(filePreview("data.xlsx")));
    await expect.element(editor).toBeVisible();
    expect(editor.element()).toBe(sheet);
    expect(screen.getByTestId("data-table").query()).toBeNull();
    expect(word.isConnected).toBe(true);
    store(true);
    await expect.element(screen.getByTestId("data-table")).toBeVisible();
  });

  it.each(["once they are", "with a second Read", "once they are, read in another tab"])(
    "stays with edits that cannot be stored, and leaves %s",
    async (how) => {
      using _settings = setup();
      state.wordEditing = true;
      state.excelEditing = true;
      state.assetUrl = book;
      const store = openSheet(false);
      await using screen = await render(sized(filePreview("data.xlsx")));
      const editor = screen.getByTestId("office-preview");
      const read = screen.getByRole("button", { name: "Read", exact: true });
      await expect.element(editor).toBeVisible();
      if (how === "once they are") state.excelEditing = false;
      else if (how === "with a second Read") await read.click();
      else {
        localStorage.setItem("scient.readExcelFiles", "true");
        window.dispatchEvent(new StorageEvent("storage", { key: "scient.readExcelFiles" }));
      }
      await screen.rerender(sized(filePreview("data.xlsx")));
      await expect.element(editor).toBeVisible();
      expect(screen.getByTestId("data-table").query()).toBeNull();
      if (how === "with a second Read") await read.click();
      else store(true);
      await expect.element(screen.getByTestId("data-table")).toBeVisible();
      await expect.poll(() => editor.query()).toBeNull();
      // Back in the editor, turning it off waits for the edits again.
      store(false);
      if (how === "once they are") {
        state.excelEditing = true;
        await screen.rerender(sized(filePreview("data.xlsx")));
      } else await screen.getByRole("button", { name: /^(Edit|Recover edits)$/ }).click();
      await expect.element(editor).toBeVisible();
      // The table is read anew each time, so it never shows the file from before.
      expect(screen.getByTestId("data-table").query()).toBeNull();
      state.excelEditing = false;
      await screen.rerender(sized(filePreview("data.xlsx")));
      await expect.element(editor).toBeVisible();
      expect(screen.getByTestId("data-table").query()).toBeNull();
      store(true);
      await expect.element(screen.getByTestId("data-table")).toBeVisible();
    },
  );

  it.each([
    { name: "off in Labs", excelEditing: false, canWrite: true },
    { name: "without write access", excelEditing: true, canWrite: false },
  ])("shows only the table with Excel editing $name", async ({ excelEditing, canWrite }) => {
    using _settings = setup();
    state.wordEditing = true;
    state.excelEditing = excelEditing;
    state.canWrite = canWrite;
    state.assetUrl = book;
    await using screen = await render(sized(filePreview("data.xlsx")));
    await expect.element(screen.getByTestId("data-table")).toBeVisible();
    expect(screen.getByTestId("office-preview").query()).toBeNull();
    for (const name of ["Edit", "Read"])
      expect(screen.getByRole("button", { name, exact: true }).query()).toBeNull();
  });
});
