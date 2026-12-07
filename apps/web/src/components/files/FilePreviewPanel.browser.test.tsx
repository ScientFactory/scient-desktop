import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import {
  EnvironmentId,
  ThreadId,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { StrictMode, useState, useSyncExternalStore, type ReactNode } from "react"; // SCIENT-FORK: useDraft
import { useStableCallback } from "~/hooks/useStableCallback";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { pdfBytes, waitForText } from "~/scient/pdf/anchors/pdfReaderTestKit";
import { act, render } from "../../../test/render";
import appCss from "~/index.css?inline";
import { isMacPlatform } from "~/lib/utils";
import { ToastProvider } from "~/components/ui/toast";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";

// SCIENT-FORK:START — Scient's read result has a revision and its URL state a refresh, which T3's
// fixtures leave out; the mocks hand them on as the real types.
type TestReadFile = Omit<ProjectReadFileResult, "revision">;
type TestAssetUrl =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Success"; url: string; expiresAt: number; fileRevision?: string };
const state = vi.hoisted(() => ({
  file: null as TestReadFile | null,
  readError: null as ProjectReadFileError | null,
  fileRefresh: vi.fn(),
  optimistic: null as TestReadFile | null,
  writeFile: vi.fn(),
  assetUrl: { _tag: "Loading" } as TestAssetUrl,
  assetUrlForRevision: null as ((revision: string | null | undefined) => TestAssetUrl) | null,
  assetRenewed: null as TestAssetUrl | null,
  // SCIENT-FORK:END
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
  useEnvironmentScope: () => true,
  usePreparedConnection: (() => ({
    _tag: "Some",
    value: { httpBaseUrl: "http://environment.test" },
  })) as never,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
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
    return { ...current, refresh } as import("~/assets/assetUrls").AssetUrlState; // SCIENT-FORK: see TestAssetUrl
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
    data: (useDraft() ?? state.file) as ProjectReadFileResult | null, // SCIENT-FORK: shows the draft
    error: null,
    isPending: false,
    readError: state.readError,
    isNotFile: false,
    isFile: true,
    // SCIENT-FORK:START — Scient's query also reports the last read and failure details.
    authoritativeData: state.file as ProjectReadFileResult | null,
    failure: null,
    failureReason: null,
    failureOsErrorCode: null,
    // SCIENT-FORK:END
    refresh: state.fileRefresh,
  }),
  getOptimisticProjectFileQueryData: () => state.optimistic as ProjectReadFileResult | null, // SCIENT-FORK
  getUnsavedProjectFileQueryData: () => null,
  setProjectFileQueryData: (
    _environmentId: EnvironmentId,
    _cwd: string,
    relativePath: string,
    contents: string,
  ) => {
    state.optimistic = { relativePath, contents, truncated: false, byteLength: contents.length };
    for (const listener of draftListeners) listener(); // SCIENT-FORK: see useDraft
  },
  confirmProjectFileQueryData: () => true,
}));

import FilePreviewPanel from "./FilePreviewPanel";

// SCIENT-FORK:START — Scient's editor takes the query's data as the file's latest version, so the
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
// SCIENT-FORK:END

const environmentId = EnvironmentId.make("markdown-preview-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
function setup() {
  const keys = ["t3code.fileExplorerOpen", "t3code.renderMarkdown"];
  const previous = keys.map((key) => localStorage.getItem(key));
  localStorage.setItem(keys[0]!, "false");
  localStorage.setItem(keys[1]!, "true");
  state.file = null;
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

function markdownPreview(
  truncated: boolean,
  contents = "- [ ] Keep the rest of this file\n",
  relativePath = "tasks.md",
  readOnly = false,
) {
  state.file = {
    relativePath,
    contents,
    byteLength: truncated ? 1_200_000 : contents.length,
    truncated,
    // A file outside the workspace is read-only, and only then renders in the upstream viewer.
    ...(readOnly ? { readOnly: true, outsideWorkspace: true } : {}),
  };
  return filePreview(relativePath);
}

function filePreview(
  relativePath: string,
  workspaceMutationId: string | null = null,
  reveal: { line: number; requestId: number } | null = null,
  thread = threadRef,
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
      onOpenFile={vi.fn()}
      // SCIENT-FORK:START — the panel's Scient props
      htmlPresentationRequest={null}
      latexPresentationRequest={null}
      latexRootRelativePath={null}
      onFileMoved={vi.fn()}
      onFileRenamed={vi.fn()}
      onOpenFileSource={vi.fn()}
      onHtmlPresentationRequestHandled={vi.fn()}
      onLatexPresentationRequestHandled={vi.fn()}
      // SCIENT-FORK:END
      onNavigateFolder={vi.fn()}
      folderTrail={undefined}
      onPendingChange={vi.fn()}
      selectedFilePending={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function documentPreview(workspaceMutationId: string, fileRevision: string) {
  state.file = null;
  state.assetUrl = {
    _tag: "Success",
    url: "/assets/report.docx",
    expiresAt: Number.MAX_SAFE_INTEGER,
    fileRevision,
  };
  return filePreview("report.docx", workspaceMutationId);
}

function deepActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

describe("source file focus", () => {
  it("hands panel focus to the file's editor, which owns mod+f", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const panel = () => (
      <div {...workspaceAreaProps("panel", 1, "Workspace panel")}>
        <div data-right-panel-surface-content>{filePreview("server.ts")}</div>
      </div>
    );
    const editorHasFocus = () => expect(deepActiveElement()?.matches("[data-content]")).toBe(true);

    await using screen = await render(panel());
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    expect(focus.focus("panel")).toBe(true);
    state.file = {
      relativePath: "server.ts",
      contents: "const server = 1;\n",
      byteLength: 18,
      truncated: false,
    };
    await screen.rerender(panel());
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(deepActiveElement()?.textContent).toContain("xconst server"));

    (deepActiveElement() as HTMLElement).blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    await vi.waitFor(() => expect(deepActiveElement()).toBeInstanceOf(HTMLInputElement));

    const findField = deepActiveElement() as HTMLInputElement;
    await userEvent.keyboard("server");
    findField.blur();
    expect(focus.focus("panel", false)).toBe(true);
    await vi.waitFor(editorHasFocus);
    const editor = deepActiveElement() as HTMLElement;
    await userEvent.keyboard("ab");
    await vi.waitFor(() => expect(editor.textContent).toContain("xabconst server"));
    expect(findField.value).toBe("server");
    editorHasFocus();
  });
  it("does not rewrite a file with mixed line endings reloaded from disk", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.ts");
    };
    const editor = () =>
      [...document.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
        .find((content) => content != null);

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    // The editor reports one line ending for the whole file.
    await screen.rerender(file("const server = 2;\r\nconst port = 3;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("port = 3"));
    expect(state.optimistic).toBeNull();
  });
  it("does not undo a reload from disk back over the reloaded file", async () => {
    using _settings = setup();
    // SCIENT-FORK: its own path, since an editor's retained undo outlives each test's mount.
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const file = (contents: string) => {
      state.file = {
        relativePath: "reloaded.ts",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("reloaded.ts");
    };
    const editor = () =>
      [...document.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.querySelector<HTMLElement>("[data-content]"))
        .find((content) => content != null);

    await using screen = await render(file("const server = 1;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 1"));
    await screen.rerender(file("const server = 2;\n"));
    await vi.waitFor(() => expect(editor()?.textContent).toContain("server = 2"));

    editor()!.focus();
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    expect(state.optimistic?.contents ?? "const server = 2;\n").toBe("const server = 2;\n");
    expect(editor()?.textContent).toContain("server = 2");
  });

  it("drops a comment draft whose line a reload from disk removed, so lines can be commented again", async () => {
    using _settings = setup();
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    // SCIENT-FORK: a .ts file runs in Scient, where a line click selects code to run; a text
    // file keeps click-to-comment.
    const file = (contents: string) => {
      state.file = {
        relativePath: "server.txt",
        contents,
        byteLength: contents.length,
        truncated: false,
      };
      return filePreview("server.txt");
    };
    const lineNumber = (line: number) =>
      [...document.querySelectorAll("*")]
        .map((element) =>
          element.shadowRoot?.querySelector<HTMLElement>(`[data-column-number="${line}"]`),
        )
        .find((cell) => cell != null);

    await using screen = await render(file("const a = 1;\nconst b = 2;\nconst c = 3;\n"));
    await vi.waitFor(() => expect(lineNumber(3)).toBeDefined());
    await userEvent.click(lineNumber(3)!);
    await screen.getByRole("textbox", { name: "Comment on lines L3" }).fill("Unsent note");

    await screen.rerender(file("const a = 1;\n"));
    await vi.waitFor(() => expect(lineNumber(3)).toBeUndefined());
    await userEvent.click(lineNumber(1)!);
    await expect
      .element(screen.getByRole("textbox", { name: "Comment on lines L1" }))
      .toBeInTheDocument();
  });
});

describe("source file scroll", () => {
  it("returns a file tab to where it was scrolled after another file was shown", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
    const sourceFile = (relativePath: string, lines: number) => {
      const contents = Array.from({ length: lines }, (_, i) => `const line${i} = ${i};`).join("\n");
      // A file outside the workspace is read-only: its large source renders in the static viewer.
      const hostPath = `/outside/${relativePath}`;
      state.file = {
        relativePath: hostPath,
        contents,
        byteLength: contents.length,
        truncated: false,
        readOnly: true,
        outsideWorkspace: true,
      };
      // The app mounts under StrictMode, whose remount must not wipe the saved offset.
      return (
        <StrictMode>
          <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
            {filePreview(hostPath)}
          </div>
        </StrictMode>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");

    await using screen = await render(sourceFile("a.ts", 2000));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(5000));
    scroller()!.scrollTop = 4200;
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));

    await screen.rerender(sourceFile("b.ts", 1500));
    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(0));
    await screen.rerender(sourceFile("a.ts", 2000));

    await vi.waitFor(() => expect(scroller()?.scrollTop).toBe(4200));
  });

  it("centers a linked line in a scrolled read-only file, and again when the viewer is rebuilt", async () => {
    using _settings = setup();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["text"] });
    // Wrapped lines of differing lengths, so the viewer estimates heights until it measures them.
    const contents = Array.from(
      { length: 140 },
      (_, i) =>
        `Line ${i + 1}. ${"Notes that wrap across the preview. ".repeat(2 + ((i * 7) % 9))}`,
    ).join("\n");
    // A file outside the workspace is read-only, which CodeView renders.
    const hostFile = (reveal: { line: number; requestId: number } | null) => {
      const relativePath = "/outside/notes.txt";
      state.file = { relativePath, contents, byteLength: contents.length, truncated: false };
      return (
        <div style={{ height: 400, width: 500, display: "flex", flexDirection: "column" }}>
          {filePreview(relativePath, null, reveal)}
        </div>
      );
    };
    const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");
    const row = (line: number) =>
      document.querySelector("diffs-container")?.shadowRoot?.querySelector(`[data-line="${line}"]`);
    const inViewport = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      const box = scroller()?.getBoundingClientRect();
      return (
        rect !== undefined && box !== undefined && rect.bottom > box.top && rect.top < box.bottom
      );
    };
    const middle = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect ? (rect.top + rect.bottom) / 2 : Number.NaN;
    };
    const lineIsCentered = () =>
      expect(Math.abs(middle(row(82)) - middle(scroller()))).toBeLessThan(2);

    await using screen = await render(hostFile(null));
    await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(3000));
    scroller()!.scrollTop = 2500;
    // Line 1 has scrolled out of view, whether or not its row is still mounted.
    await vi.waitFor(() => expect(inViewport(row(1))).toBe(false));

    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);

    // Starting the worker pool unmounts the viewer and mounts a new one.
    state.diffWorkersReady = false;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(() => expect(scroller()).toBeNull());
    state.diffWorkersReady = true;
    await screen.rerender(hostFile({ line: 82, requestId: 1 }));
    await vi.waitFor(lineIsCentered);
  });

  it.each([
    {
      label: "keeps a downward drag whose anchor stays mounted across a window shift",
      startLine: 65,
      initialScrollLine: 65,
      direction: "down" as const,
      targetFirstMounted: 101,
      expectedIncludedLine: 121,
    },
    {
      label: "keeps a downward drag whose anchor unmounts on a window shift",
      startLine: 5,
      initialScrollLine: null,
      direction: "down" as const,
      targetFirstMounted: 101,
      expectedIncludedLine: 121,
    },
    {
      label: "keeps an upward drag whose anchor unmounts on a window shift",
      startLine: 385,
      initialScrollLine: 385,
      direction: "up" as const,
      targetFirstMounted: 201,
      expectedIncludedLine: 290,
    },
  ])(
    "$label",
    async ({
      label,
      startLine,
      initialScrollLine,
      direction,
      targetFirstMounted,
      expectedIncludedLine,
    }) => {
      using _settings = setup();
      localStorage.setItem("t3code.renderMarkdown", "false");
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["markdown"] });

      const lines = Array.from({ length: 400 }, (_, index) => `line ${index + 1} markdown content`);
      const contents = `${lines.join("\n")}\n`;
      state.file = {
        // SCIENT-FORK: Markdown opens in a document session; a text file reaches the same editor.
        relativePath: "notes.txt",
        contents,
        byteLength: contents.length,
        truncated: false,
      };

      await using screen = await render(
        <div style={{ width: 560, height: 400, display: "flex", flexDirection: "column" }}>
          {/* Each case gets its own thread so it does not resume the previous case's scroll. */}
          {filePreview("notes.txt", null, null, { environmentId, threadId: ThreadId.make(label) })}
        </div>,
      );

      const shadowRoot = () => screen.container.querySelector("diffs-container")?.shadowRoot;
      const rows = () => shadowRoot()?.querySelectorAll<HTMLElement>("[data-line]") ?? [];
      await vi.waitFor(() =>
        expect(
          shadowRoot()?.querySelector('[data-content][contenteditable="true"]'),
        ).not.toBeNull(),
      );

      const scroller = screen.container.querySelector<HTMLElement>(".file-preview-virtualizer")!;
      if (initialScrollLine !== null) {
        if (direction === "up") {
          await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(5000));
          scroller.scrollTop = scroller.scrollHeight;
          await vi.waitFor(() =>
            expect(
              [...rows()].some((row) => row.getAttribute("data-line") === String(startLine)),
            ).toBe(true),
          );
        }
        const target = [...rows()].find(
          (row) => row.getAttribute("data-line") === String(initialScrollLine),
        );
        expect(target).toBeDefined();
        target!.scrollIntoView({ block: direction === "up" ? "end" : "start" });
        await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
      }

      const startRow = [...rows()].find(
        (row) => row.getAttribute("data-line") === String(startLine),
      );
      expect(startRow).toBeDefined();
      const startRect = startRow!.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const nearEdgeY = direction === "down" ? scrollerRect.bottom - 5 : scrollerRect.top + 5;
      const outsideEdgeY = direction === "down" ? scrollerRect.bottom + 60 : scrollerRect.top - 60;
      const frame = window.frameElement?.getBoundingClientRect();
      const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
        cdp().send("Input.dispatchMouseEvent", {
          type,
          x: x + (frame?.left ?? 0),
          y: y + (frame?.top ?? 0),
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });

      const startX = direction === "up" ? startRect.left + 140 : startRect.left + 2;
      // The editor records the drag anchor on the press's selectionchange; drag only after it.
      const anchored = new Promise((resolve) =>
        document.addEventListener("selectionchange", resolve, { once: true }),
      );
      await mouse("mousePressed", startX, startRect.top + 5);
      await anchored;
      await mouse("mouseMoved", startRect.left + 80, nearEdgeY);
      await mouse("mouseMoved", startRect.left + 80, outsideEdgeY);
      await vi.waitFor(() => {
        const firstMounted = Number(rows()[0]?.getAttribute("data-line"));
        if (direction === "down") {
          expect(firstMounted).toBeGreaterThanOrEqual(targetFirstMounted);
        } else {
          expect(firstMounted).toBeLessThanOrEqual(targetFirstMounted);
        }
      });
      await mouse("mouseReleased", startRect.left + 80, outsideEdgeY);

      const overlayRanges = shadowRoot()!.querySelectorAll("[data-selection-range]");
      expect(overlayRanges.length).toBeGreaterThan(0);

      const clipboardData = new DataTransfer();
      const contentEl = shadowRoot()!.querySelector("[data-content]")!;
      const handled = !contentEl.dispatchEvent(
        new ClipboardEvent("copy", {
          clipboardData,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      expect(handled).toBe(true);
      const copied = clipboardData.getData("text/plain");
      expect(copied).toContain(`line ${startLine} `);
      expect(copied).toContain(`line ${expectedIncludedLine} markdown content`);
    },
  );
});

describe("rendered Markdown task saves", () => {
  it("renders the whole file of a truncated read, read-only", async () => {
    using _settings = setup();
    state.assetUrl = {
      _tag: "Success",
      url: "/assets/tasks.md",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const realFetch = globalThis.fetch;
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        new URL(String(input), location.href).pathname === "/assets/tasks.md"
          ? Promise.resolve(
              new Response("- [ ] Keep the rest of this file\n\nPast the first megabyte\n"),
            )
          : realFetch(input, init),
      );
    await using screen = await render(markdownPreview(true));
    await expect.element(screen.getByText("Past the first megabyte")).toBeVisible();
    const checkbox = screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.disabled).toBe(true);
    await act(async () => checkbox.click());
    expect(state.optimistic).toBeNull();
    expect(state.writeFile).not.toHaveBeenCalled();
  });

  // SCIENT-FORK: a writable .md opens in Scient's Markdown editor, whose task saves are tested in
  // scient/markdownEditor/ScientMarkdownWorkspaceSurface.browser.test.tsx.
});

describe("workspace document previews", () => {
  it("keeps an unchanged document loaded when another workspace change lands", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");
    const loaded = preview.element();

    await screen.rerender(documentPreview("mutation-2", "revision-1"));

    expect(state.mintUrl, "an unchanged document re-minted its URL").toHaveBeenCalledOnce();
    expect(screen.container.contains(loaded), "an unchanged document was remounted").toBe(true);
  });

  // SCIENT-FORK: a failed revision check keeps the document as it was read; tested in
  // scient/fileSurfaces/ScientFileRevisionBoundary.browser.test.tsx.
  it("loads the new bytes when the document itself changes", async () => {
    using _settings = setup();
    await using screen = await render(documentPreview("mutation-1", "revision-1"));
    const preview = screen.getByTestId("office-preview");
    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=1");

    await screen.rerender(documentPreview("mutation-2", "revision-2"));

    await expect.element(preview).toHaveTextContent("/assets/report.docx?mint=2");
  });
});

describe("open file in preview browser", () => {
  it("mints a fresh asset URL on every click so the browser cannot reuse cached bytes", async () => {
    using _settings = setup();
    state.file = {
      relativePath: "page.html",
      contents: "<h1>page</h1>",
      byteLength: 13,
      truncated: false,
    };
    await using screen = await render(filePreview("page.html"));
    const button = screen.getByRole("button", { name: "Open file in preview browser" });

    await userEvent.click(button);
    await vi.waitFor(() => expect(state.openedBrowserUrls).toHaveLength(1));
    await userEvent.click(button);
    await vi.waitFor(() => expect(state.openedBrowserUrls).toHaveLength(2));

    expect(state.openedBrowserUrls[1], "the second click reused the first signed URL").not.toBe(
      state.openedBrowserUrls[0],
    );
  });
});

describe("workspace browser preview refresh", () => {
  it.each([
    {
      label: "reloads a rendered HTML preview on refresh when fileRevision advances",
      relativePath: "page.html",
      workspaceMutationId: null as string | null,
      withFileRevision: true,
    },
  ])("$label", async ({ relativePath, workspaceMutationId, withFileRevision }) => {
    using _settings = setup();
    localStorage.setItem("t3code.fileExplorerOpen", "true");
    const v1Url = "data:text/html,v1";
    const v2Url = "data:text/html,v2";
    state.file = {
      relativePath,
      contents: "<h1>v1</h1>",
      byteLength: 11,
      truncated: false,
    };
    const seenRevisions: Array<string | null | undefined> = [];
    state.assetUrlForRevision = (revision) => {
      seenRevisions.push(revision);
      // SCIENT-FORK:START — Scient's revision also carries its watcher and Reload file keys, so
      // the first one minted is the unrefreshed page.
      const refreshed = revision !== seenRevisions[0];
      // SCIENT-FORK:END
      return {
        _tag: "Success",
        url: refreshed ? v2Url : v1Url,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ...(withFileRevision ? { fileRevision: refreshed ? "rev-2" : "rev-1" } : {}),
      };
    };

    await using screen = await render(filePreview(relativePath, workspaceMutationId));
    const shownIframeSrc = () =>
      screen.container.querySelector('iframe:not([aria-hidden="true"])')?.getAttribute("src");
    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v1Url)).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

    await vi.waitFor(() => expect(shownIframeSrc()?.startsWith(v2Url)).toBe(true));
    expect(seenRevisions.at(-1)).not.toBe(workspaceMutationId);
    expect(state.fileRefresh).toHaveBeenCalledOnce();
  });
});

// SCIENT-FORK:START — the PDF renders through PDF.js; the iframe route is retired.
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
// SCIENT-FORK:END

describe("binary file previews", () => {
  it("switches a CSV that is not UTF-8 to source with its one table toggle", async () => {
    using _settings = setup();
    using _style = withAppCss();
    // "张三" in GBK, which the server cannot read as text.
    const csv = new Blob(["Name,Role\n", new Uint8Array([0xd5, 0xc5, 0xc8, 0xfd]), ",Engineer\n"]);
    const url = URL.createObjectURL(csv);
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    state.mintUrl.mockResolvedValue(url);
    state.readError = new ProjectReadFileError({
      cwd: "/workspace",
      relativePath: "people.csv",
      failure: "binary_file",
    });
    state.assetUrl = {
      _tag: "Success",
      url,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    // SCIENT-FORK:START — Scient's table view of a CSV is the paged data grid (stubbed in this
    // file), not the preview's own table; the preview shows only the source, its actions in the
    // panel's one header.
    const renderTable = localStorage.getItem("t3code.renderTable");
    localStorage.removeItem("t3code.renderTable");
    using _renderTable = {
      [Symbol.dispose]: () =>
        renderTable === null
          ? localStorage.removeItem("t3code.renderTable")
          : localStorage.setItem("t3code.renderTable", renderTable),
    };
    await using screen = await render(sized(filePreview("people.csv")));
    const grid = screen.getByText("Data grid", { exact: true });
    await expect.element(grid).toBeVisible();

    const showSource = screen.getByRole("button", { name: "Show source", exact: true });
    expect(showSource.elements()).toHaveLength(1);
    await userEvent.click(showSource.first());
    await expect.element(grid).not.toBeInTheDocument();
    const showTable = screen.getByRole("button", { name: "Show table", exact: true });
    await expect.element(showTable).toBeVisible();
    expect(showTable.elements()).toHaveLength(1);
    // The bytes are not UTF-8, so the source shows replacement characters before the comma.
    await expect.element(screen.getByText(/,Engineer$/)).toBeVisible();
    const headers = screen.container.querySelectorAll("[data-surface-subheader]");
    expect(headers).toHaveLength(1);
    const copy = screen.getByRole("button", { name: "Copy contents", exact: true });
    await expect.element(copy).toBeVisible();
    expect(headers[0]!.contains(copy.element())).toBe(true);
    // SCIENT-FORK:END
  });
});

describe("rendered Markdown select all", () => {
  // SCIENT-FORK:START — writable Markdown uses the editor and has its own Mod+A test.
  it("selects only the rendered file of a read-only document", async () => {
    using _settings = setup();
    await using screen = await render(
      <>
        <p>Transcript text from the chat thread.</p>
        {markdownPreview(
          false,
          "- [ ] Task item\n\nRendered file body.\n",
          "/outside/notes.md",
          true,
        )}
      </>,
    );
    await userEvent.click(screen.getByText("Rendered file body."));
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    const selection = window.getSelection()?.toString() ?? "";
    expect(selection).toContain("Rendered file body.");
    expect(selection).not.toContain("Transcript text from the chat thread.");
  });
  // SCIENT-FORK:END

  it("copies the whole chunked file with its own line endings", async () => {
    using _settings = setup();
    const contents = `first\r\r# ${"x\r\r# ".repeat(2_000)}end`;
    await using _screen = await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        {markdownPreview(false, contents, "/outside/cr.md", true)}
      </div>,
    );
    const firstChunk = await vi.waitFor(() => {
      const first = document.querySelector("h1");
      expect(first).not.toBeNull();
      return first!;
    });
    await userEvent.click(firstChunk);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}a{/Meta}" : "{Control>}a{/Control}",
    );
    let copied: string | undefined;
    const read = (event: ClipboardEvent) => {
      copied = event.clipboardData?.getData("text/plain");
    };
    window.addEventListener("copy", read);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("copy", read) };
    document.execCommand("copy");
    expect(copied).toBe(contents);
  });
});

describe("rendered Markdown relative images", () => {
  it.each([
    // SCIENT-FORK: a project .md opens in Scient's Markdown editor; its image paths are tested in
    // scient/markdownEditor/markdownImageSource.test.ts.
    ["/README.md", "/diagram.png"],
  ])("resolves relative images in %s against its folder", async (relativePath, expectedPath) => {
    using _settings = setup();
    await using _screen = await render(
      markdownPreview(false, "![diagram](diagram.png)\n", relativePath),
    );
    await vi.waitFor(() => expect(state.assetResources).not.toHaveLength(0));
    expect(state.assetResources).toContainEqual(
      expect.objectContaining({ _tag: "media-file", path: expectedPath }),
    );
  });
});

describe("rendered Markdown image refresh", () => {
  it.each([false, true])(
    "re-mints embedded workspace images when files refresh (read-only=%s)",
    async (readOnly) => {
      using _settings = setup();
      localStorage.setItem("t3code.fileExplorerOpen", "true");
      state.assetUrl = {
        _tag: "Success",
        url: "/apple-touch-icon.png",
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
      const preview = markdownPreview(false, "![diagram](diagram.png)\n", "notes.mdx");
      state.file = { ...state.file!, readOnly };
      await using screen = await render(preview);
      const image = () => screen.container.querySelector<HTMLImageElement>('img[alt="diagram"]');
      await vi.waitFor(() => expect(image()?.naturalWidth).toBe(180));
      state.assetRenewed = {
        _tag: "Success",
        url: "/icon-512x512.png",
        expiresAt: Number.MAX_SAFE_INTEGER,
      };

      await userEvent.click(screen.getByRole("button", { name: "Refresh workspace files" }));

      await vi.waitFor(() => {
        expect(image()?.src).toContain("/icon-512x512.png");
        expect(image()?.naturalWidth).toBe(512);
      });
    },
  );
});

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

it("reports a denied clipboard write for a CSV past the 1 MB preview", async () => {
  using _settings = setup();
  const csv = "Event,Status\nEvent 1,done\nEvent 2,done\n";
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(url) };
  state.file = {
    relativePath: "events.csv",
    contents: "Event,Status\n",
    byteLength: 1_200_000,
    truncated: true,
  };
  // The fragment keeps the panel's appended revision query out of the blob URL.
  state.assetUrl = { _tag: "Success", url: `${url}#`, expiresAt: Number.MAX_SAFE_INTEGER };
  // SCIENT-FORK:START — Scient's table view of a CSV is the paged data grid, read on the server,
  // which has no Copy contents of its own. The source view loads the whole file and copies it.
  const renderTable = localStorage.getItem("t3code.renderTable");
  localStorage.setItem("t3code.renderTable", "false");
  using _renderTable = {
    [Symbol.dispose]: () =>
      renderTable === null
        ? localStorage.removeItem("t3code.renderTable")
        : localStorage.setItem("t3code.renderTable", renderTable),
  };
  // SCIENT-FORK:END
  await using screen = await render(
    <ToastProvider timeout={0}>{sized(filePreview("events.csv"))}</ToastProvider>,
  );
  using write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new DOMException("Write permission denied.", "NotAllowedError"));
  // SCIENT-FORK: the source view shows the full file's rows rather than the table's row count.
  await expect.element(screen.getByText(/Event 2,done/), { timeout: 10_000 }).toBeVisible();

  await screen.getByRole("button", { name: "Copy contents" }).click();
  await expect.element(page.getByText("Could not copy file")).toBeVisible();
  expect(write).toHaveBeenCalledWith(csv);
  expect(screen.getByRole("button", { name: "Copied" }).query()).toBeNull();
});

// SCIENT-FORK:START — a saved thread's project video is signed as a media file. The rooted
// workspace-file locator only covers pages and images, so the server refused every video.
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

// The grid reads through the workspace RPC; a stub marks where it is.
vi.mock(import("~/scient/fileSurfaces/scientLazyFileSurfaces"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ScientDataFileTable: () => <div>Data grid</div>,
  } as unknown as Partial<typeof actual>;
});

// SCIENT-FORK:END
