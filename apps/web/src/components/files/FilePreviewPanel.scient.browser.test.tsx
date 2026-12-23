import {
  EnvironmentId,
  ThreadId,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { pdfBytes, waitForText } from "~/scient/pdf/anchors/pdfReaderTestKit";
import { render } from "../../../test/render";
import appCss from "~/index.css?inline";

// Scient's read result has a revision and its URL state a refresh, which T3's
// fixtures leave out; the mocks hand them on as the real types.
type TestReadFile = Omit<ProjectReadFileResult, "revision">;
type TestAssetUrl =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Success"; url: string; expiresAt: number; fileRevision?: string };
const state = vi.hoisted(() => ({
  file: null as TestReadFile | null,
  reading: false,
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
  assetResources: [] as Array<import("@t3tools/contracts").AssetResource>,
  mintUrl: vi.fn<() => Promise<string | null>>(),
  browserAssetMints: 0,
  openedBrowserUrls: [] as string[],
  diffWorkersReady: true,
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
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
  useRenderedAppearance: () => "dark",
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => state.mintUrl,
  useAssetUrlState: (
    _environmentId: unknown,
    resource: import("@t3tools/contracts").AssetResource | null,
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
// The Word engine compiles a large WebAssembly bundle; these tests only need the URL it loads.
vi.mock(import("./OfficeFilePreview"), () => ({
  OfficeFilePreview: ({ src }: { src: string }) => <div data-testid="office-preview">{src}</div>,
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
  const keys = ["t3code.fileExplorerOpen", "t3code.renderMarkdown"];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.file = null;
  state.reading = false;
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

it("starts Visual imports only during an authorized pending workspace TeX open", async () => {
  using _settings = setup();
  state.reading = true;
  const panel = (path: string, mode: "source" | "visual") => {
    const preview = filePreview(path);
    return sized(
      <FilePreviewPanel {...preview.props} latexPresentationRequest={{ id: 1, mode }} />,
    );
  };
  await using screen = await render(panel("notes.txt", "visual"));
  await screen.rerender(panel("/elsewhere/book.tex", "visual"));
  await screen.rerender(panel("book.tex", "source"));
  state.canRead = false;
  await screen.rerender(panel("book.tex", "visual"));
  state.canRead = true;
  state.canWrite = false;
  await screen.rerender(panel("book.tex", "visual"));
  state.canWrite = true;
  state.reading = false;
  await screen.rerender(panel("book.tex", "visual"));
  expect(state.warmVisual).not.toHaveBeenCalled();
  state.reading = true;
  await screen.rerender(panel("book.tex", "visual"));
  expect(state.warmVisual).toHaveBeenCalledOnce();
  await screen.rerender(panel("book.tex", "visual"));
  expect(state.warmVisual).toHaveBeenCalledOnce();
  expect(state.fileRefresh).not.toHaveBeenCalled();
  expect(state.writeFile).not.toHaveBeenCalled();
});
