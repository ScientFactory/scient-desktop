import "~/index.css";
import { render, type Screen, fakeTimers, act } from "../../../test/render";
import { createTestCheckpointStore } from "~/scient/markdownEditor/persistence/markdownDraftCheckpointTestkit";
import type * as MarkdownCheckpointModule from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import { sha256 } from "@noble/hashes/sha2";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectReadFileError, type ProjectReadFileResult } from "@t3tools/contracts/project";
import type {
  ScientLatexManagedInstallState,
  ScientLatexToolchainReport,
} from "@t3tools/contracts/scientLatex";
import type { ScientLatexBuildSnapshot } from "@t3tools/contracts/scientLatex";
import type { MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useSyncExternalStore } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import type { LatexProjectVisualEditor } from "./LatexProjectVisualEditor";

vi.mock("~/scient/analytics/client", () => ({
  useScientAnalyticsView: vi.fn(),
  scientAnalyticsProductContext: () => "current-context",
  recordScientAnalyticsInContext: vi.fn(),
}));

const {
  cancelLatexBuild,
  rootResolution,
  notifyLatexBindingChange,
  requestLatexRebuild,
  requestManagedLatexInstall,
  readLatexBuildStatus,
  savePdfCopy,
  sourcePane,
  exportDialog,
  exportMenu,
  visual,
  build,
  sync,
  reader,
} = vi.hoisted(() => ({
  cancelLatexBuild: vi.fn(),
  // The document resolution's result, when not the resolved paper.tex.
  rootResolution: { result: null as unknown },
  notifyLatexBindingChange: vi.fn(),
  requestLatexRebuild: vi.fn(),
  requestManagedLatexInstall: vi.fn(),
  readLatexBuildStatus: vi.fn(),
  savePdfCopy: vi.fn(),
  sourcePane: { props: null as null | Record<string, unknown> },
  exportDialog: { savedRevision: null as null | (() => Promise<string | null>) },
  exportMenu: {
    props: null as null | {
      wordDisabled?: boolean;
      onWordExport: () => void;
      pdfDisabled?: boolean;
      onPdfExport: () => void;
    },
  },
  visual: {
    props: null as null | React.ComponentProps<typeof LatexProjectVisualEditor>,
    // The header row's offer to host the editor's controls, and whether to take it.
    host: null as null | import("../writing/readerBarHost").ReaderBarHost,
    hosts: false,
    // What the hosted search field holds; a query shows its count and arrows.
    search: { query: "", current: 0, total: 0 },
  },
  build: {
    snapshot: null as unknown,
    toolchain: null as unknown,
    toolchainReport: null as ScientLatexToolchainReport | null,
    canInstallManaged: false,
    managedInstall: null as ScientLatexManagedInstallState | null,
    installRequesting: false,
    // The build status read's failure, which the band says.
    error: null as string | null,
    version: 0,
    listeners: new Set<() => void>(),
  },
  sync: {
    forward: vi.fn(),
    inverse: vi.fn(),
    pages: vi.fn(async () => ({ _tag: "unavailable", message: "No page anchors." })),
  },
  reader: {
    navigation: null as null | {
      readonly forwardTarget: unknown;
      readonly onInverseSearch?: (point: { page: number; x: number; y: number }) => void;
    },
  },
}));

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  const { AsyncResult } = await import("effect/reactivity");
  return { ...actual, useAtomValue: () => AsyncResult.initial(), useAtomRefresh: () => () => {} };
});
vi.mock("~/components/files/FilePreviewPanel", () => ({
  MarkdownSourceSurface: (props: Record<string, unknown>) => {
    sourcePane.props = props;
    return <div data-testid="source-pane" data-line="3" />;
  },
  useFileLineReveal: () => ({ onPostRender: () => {}, move: () => {} }),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownPersistenceTransport", () => ({
  createMarkdownPersistenceTransport: vi.fn(),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownDraftCheckpoint", async (importOriginal) => {
  const actual = await importOriginal<typeof MarkdownCheckpointModule>();
  return { ...actual, indexedDbMarkdownDrafts: createTestCheckpointStore() };
});
vi.mock("~/scient/pdf/ScientPdfReader", () => ({
  ScientPdfReader: (props: { syncNavigation?: typeof reader.navigation }) => {
    reader.navigation = props.syncNavigation ?? null;
    return <div data-testid="pdf-reader" />;
  },
}));
vi.mock("~/scient/pdf/usePdfSaveCopy", () => ({ usePdfSaveCopy: () => savePdfCopy }));
vi.mock("../writing/dockChrome", () => ({
  DockMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DockCommandItem: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  DockCommandRadioItem: ({
    children,
    onClick,
    disabled,
  }: {
    children: React.ReactNode;
    onClick: () => void;
    disabled: boolean;
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));
// Keep export gates mounted without opening a popup or re-entering the menu's utils cycle.
vi.mock("@base-ui/react/menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@base-ui/react/menu")>();
  return {
    ...actual,
    Menu: {
      ...actual.Menu,
      Portal: (props: React.ComponentProps<typeof actual.Menu.Portal>) => (
        <actual.Menu.Portal {...props} keepMounted />
      ),
    },
  };
});
vi.mock("../documentExport/DocumentExportMenuItems", () => ({
  DocumentExportMenuItems: (props: NonNullable<typeof exportMenu.props>) => {
    exportMenu.props = props;
    return null;
  },
}));
vi.mock("./LatexProjectVisualEditor", async () => {
  const { useContext } = await import("react");
  const { ReaderBarHostContext } = await import("../writing/readerBarHost");
  const { DocumentReaderControls } = await import("../writing/DocumentReaderControls");
  return {
    // When asked to, draws its reader controls into the header row, as the real editor does.
    LatexProjectVisualEditor: (props: NonNullable<typeof visual.props>) => {
      visual.props = props;
      visual.host = useContext(ReaderBarHostContext);
      return (
        <div data-testid="visual-editor">
          {visual.hosts ? (
            <DocumentReaderControls
              label="Visual"
              ready
              page={1}
              pageCount={1}
              scale={1}
              sidebarOpen={false}
              searchOpen={false}
              onPage={() => {}}
              focusDocument={() => {}}
              onZoom={() => {}}
              onActualSize={() => {}}
              onFitWidth={() => {}}
              onToggleSidebar={() => {}}
              onToggleSearch={() => {}}
              onShowSearch={() => {}}
              shortcutLabel={() => ""}
              search={{
                ...visual.search,
                notFound: false,
                focusRequest: 0,
                onQuery: () => {},
                onNavigate: () => {},
                onClear: () => {},
              }}
            />
          ) : null}
        </div>
      );
    },
  };
});
vi.mock("./useLatexAutoBuild", () => ({ useLatexAutoBuild: () => {} }));
vi.mock("./client", () => ({
  readLatexBuildStatus,
  readLatexToolchain: vi.fn().mockRejectedValue(new Error("Compiler availability not checked")),
  requestLatexForwardSync: sync.forward,
  requestLatexInverseSync: sync.inverse,
  requestLatexPageAnchors: sync.pages,
}));
vi.mock("~/scient/wordExport/WordFileExportDialog", () => ({
  WordFileExportDialog: (props: { savedRevision: () => Promise<string | null> }) => {
    exportDialog.savedRevision = props.savedRevision;
    return <div data-testid="word-export" />;
  },
}));
vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("./useLatexDocumentResolution", () => ({
  useLatexDocumentResolution: () => ({
    pending: false,
    error: null,
    result: rootResolution.result ?? { _tag: "resolved", rootRelativePath: "paper.tex" },
  }),
}));
vi.mock("./latexBuildStore", () => ({
  useLatexBuild: () => {
    useSyncExternalStore(
      (listener) => {
        build.listeners.add(listener);
        return () => {
          build.listeners.delete(listener);
        };
      },
      () => build.version,
    );
    return {
      snapshot: build.snapshot,
      toolchain: build.toolchain,
      toolchainReport: build.toolchainReport,
      canInstallManaged: build.canInstallManaged,
      managedInstall: build.managedInstall,
      installRequesting: build.installRequesting,
      error: build.error,
      requesting: false,
    };
  },
  requestLatexRebuild,
  startWatchingLatexBuild: () => () => {},
  notifyLatexBindingChange,
  cancelLatexBuild,
  requestManagedLatexInstall,
}));

import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactRevisionId,
  BindingGeneration,
  LogicalDocumentKey,
  PdfSourceDescriptor,
} from "@scientfactory/document-artifacts";

import {
  documentReconcileStrategy,
  markdownPersistenceRegistry,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { createMarkdownPersistenceTransport } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";
import { resolveShortcutCommand } from "~/keybindings";

import { ScientLatexSurface } from "./ScientLatexSurface";
import { flushVisualDraft, readPersistedVisualDraft } from "./visualDrafts";

const environmentId = EnvironmentId.make("synthetic-environment");
const cwd = "/synthetic-workspace";
const relativePath = "paper.tex";
const revisionOf = (source: string) =>
  `sha256:${[...sha256(new TextEncoder().encode(source))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
const BASE = "\\documentclass{article}\n\\begin{document}\nBase.\n\\end{document}\n";
/** The workspace's answer for a path with no file, such as a class TeX finds elsewhere. */
const notFound = (target: { readonly cwd: string; readonly relativePath: string }) =>
  new ProjectReadFileError({
    cwd: target.cwd,
    relativePath: target.relativePath,
    failure: "operation_failed",
    operation: "realpath-target",
    reason: "not_found",
    osErrorCode: "ENOENT",
  });

/** This fixture owns one complete native file, not an assembled project. */
function editVisualSource(
  expected: string,
  next: string,
  snapshot = visual.props!.sourceSnapshot,
): boolean {
  const patch = latexOwnedSourcePatch(expected, 0, expected.length, next);
  return visual.props!.onEdit({
    snapshot,
    edit: { source: expected, patches: patch ? [patch] : [] },
  }).accepted;
}

type Mode = "source" | "split" | "visual";
type OpenFile = (path: string, line?: number) => void;

function surface(
  lease: MarkdownPersistenceLease,
  contents: string,
  revision: string,
  mode: Mode,
  onOpen?: OpenFile,
) {
  return (
    <ScientLatexSurface
      onDownloadActions={() => {}}
      onRenameContext={() => {}}
      startBar={null}
      templateActions={null}
      environmentId={environmentId}
      cwd={lease.target.cwd}
      relativePath={relativePath}
      latexRootRelativePath={null}
      composerDraftTarget={"draft" as never}
      contents={contents}
      revision={revision}
      truncated={false}
      persistence={lease}
      resolvedTheme="light"
      revealLine={null}
      revealRequestId={0}
      latexPresentationRequest={{ mode } as never}
      wordWrap={false}
      onPostRender={() => {}}
      onOpenFileSource={onOpen ?? (() => {})}
      onLatexPresentationRequestHandled={() => {}}
    />
  );
}

// The panel follows the draft, while the document action tests supply fixed file props.
function Host({
  lease,
  mode,
  onOpen,
}: {
  lease: MarkdownPersistenceLease;
  mode: Mode;
  onOpen?: OpenFile;
}) {
  const snapshot = useSyncExternalStore(lease.subscribe, lease.getSnapshot);
  return surface(lease, snapshot.draftSource, snapshot.baselineRevision, mode, onOpen);
}

function resources() {
  const stack = new AsyncDisposableStack();
  stack.use(fakeTimers());
  stack.defer(() => {
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.unstubAllGlobals();
  });
  localStorage.clear();
  return stack;
}

function acquire(
  stack: AsyncDisposableStack,
  cwd: string,
  relativePath: string,
  source: string,
  registry = markdownPersistenceRegistry,
) {
  const initial: ProjectReadFileResult = {
    relativePath,
    contents: source,
    revision: revisionOf(source),
    byteLength: source.length,
    truncated: false,
  };
  const lease = registry.acquire({ environmentId, cwd, relativePath }, initial)!;
  stack.defer(() => lease.release());
  return lease;
}

async function openScreen(stack: AsyncDisposableStack, element: React.ReactElement | null) {
  // The panel receives its document session directly.
  const screen = stack.use(await render(null, { router: false }));
  if (element) {
    await screen.rerender(element);
    await act(() => vi.dynamicImportSettled());
  }
  return screen;
}

function session(stack: AsyncDisposableStack, screen: Screen): Screen {
  const owned = stack.move();
  return { ...screen, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

const pdf = (artifact: string, revision: string) =>
  PdfSourceDescriptor.make({
    _tag: "generated-pdf",
    authority: ArtifactAuthority.make("environment-latex"),
    logicalDocumentKey: LogicalDocumentKey.make("latex:paper.tex"),
    artifactId: ArtifactId.make(artifact),
    revisionId: ArtifactRevisionId.make(revision),
    bindingGeneration: BindingGeneration.make(1),
    bindingStatus: "current",
    staleReason: null,
    title: "paper",
    fileName: "paper.pdf",
    capabilities: { canSaveCopy: true, canRevealSource: false },
  });

function successfulBuild<T extends Record<string, string>>(
  descriptor: ReturnType<typeof pdf>,
  visualSourceRevisions: T,
) {
  return {
    logicalDocumentKey: "latex:paper.tex",
    rootRelativePath: "paper.tex",
    state: "succeeded",
    diagnostics: [],
    descriptor,
    failureSummary: null,
    startedAtEpochMs: null,
    finishedAtEpochMs: null,
    toolchain: null,
    pendingRerun: false,
    visualSourceRevisions,
  };
}

const typed = (body: string) => BASE.replace("Base.", body);
const edit = async (target: MarkdownPersistenceLease, body: string) =>
  await act(async () => {
    target.change(typed(body), target.getSnapshot().editVersion);
  });

describe("the LaTeX surface on a document session", () => {
  let disk: { source: string; revision: string };
  let lease: MarkdownPersistenceLease;
  const draftKey = `${environmentId}\0${cwd}\0${relativePath}`;

  async function setup(unavailable?: Error) {
    await using stack = resources();
    notifyLatexBindingChange.mockReset();
    build.snapshot = null;
    build.toolchain = null;
    build.toolchainReport = null;
    build.canInstallManaged = false;
    build.managedInstall = null;
    build.installRequesting = false;
    build.error = null;
    requestManagedLatexInstall.mockReset();
    requestLatexRebuild.mockReset();
    cancelLatexBuild.mockReset();
    rootResolution.result = null;
    sourcePane.props = null;
    exportDialog.savedRevision = null;
    exportMenu.props = null;
    visual.props = null;
    visual.host = null;
    visual.hosts = false;
    visual.search = { query: "", current: 0, total: 0 };
    disk = { source: BASE, revision: revisionOf(BASE) };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      debounceMs: 250,
      reconcile: documentReconcileStrategy,
      createTransport: () => ({
        write: async (intent: MarkdownSaveIntent) => {
          if (intent.expectedRevision !== disk.revision) throw "conflict";
          disk = { source: intent.source, revision: revisionOf(intent.source) };
          return { revision: disk.revision };
        },
        read: async () => disk,
        classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    lease = acquire(stack, cwd, relativePath, disk.source, registry);
    // Preparation reads disk itself before it reports the files current.
    vi.mocked(createMarkdownPersistenceTransport).mockImplementation((target) => ({
      read: async () => {
        if (target.relativePath !== relativePath) throw unavailable ?? notFound(target);
        return disk;
      },
      write: async () => {
        throw "terminal";
      },
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }));
    return session(stack, await openScreen(stack, null));
  }

  async function mount(screen: Screen, mode: Mode = "split") {
    await act(async () => {
      build.version++;
      for (const listener of build.listeners) listener();
      await screen.rerender(<Host lease={lease} mode={mode} />);
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  }
  // The row as it is first fitted at this width: a fresh mount, so the fit
  // runs on the frame the fake clock advances.
  async function fittedAt(screen: Screen, width: number) {
    await act(async () => {
      await screen.rerender(<></>);
    });
    screen.container.style.width = `${width}px`;
    await mount(screen, "visual");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    return screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
  }
  const save = () =>
    act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
  const stored = () => {
    flushVisualDraft(draftKey);
    return readPersistedVisualDraft(draftKey);
  };

  async function pressSave(target: HTMLElement) {
    target.focus();
    await act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
  }
  async function saveInEditor(screen: Screen, mode: "source" | "visual", body: string) {
    await mount(screen, mode);
    await edit(lease, body);
    const id = mode === "source" ? "source-pane" : "visual-editor";
    const editor = screen.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    editor.tabIndex = 0;
    await pressSave(editor);
  }
  it.each([1000, 340])("keeps the view switch in place in a %i px wide pane", async (width) => {
    await using screen = await setup();
    visual.hosts = true;
    screen.container.style.width = `${width}px`;
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    const failed = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "failed",
      diagnostics: [],
      descriptor: null,
      failureSummary: "Compiler failed.",
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    const places: Record<string, number> = {};
    for (const snapshot of [null, failed]) {
      build.snapshot = snapshot;
      await mount(screen, "source");
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      for (const view of ["Source", "Split", "Visual", "PDF"]) {
        const button = [...row.querySelectorAll<HTMLElement>(".scient-latex-modes button")].find(
          (candidate) => candidate.textContent === view,
        )!;
        await act(async () => button.click());
        await act(async () => {
          await vi.dynamicImportSettled();
          await vi.advanceTimersByTimeAsync(300);
        });
        const modes = row.querySelector(".scient-latex-modes")!;
        expect(modes.querySelector('[aria-pressed="true"]')!.textContent).toBe(view);
        expect(row.querySelector(".scient-pdf-toolbar-hosted") !== null, view).toBe(
          view === "Visual",
        );
        expect(row.textContent!.includes("Build failed")).toBe(snapshot !== null);
        places[`${view}, ${snapshot ? "build failed" : "no message"}`] = Math.round(
          modes.getBoundingClientRect().left - row.getBoundingClientRect().left,
        );
      }
    }
    expect(Object.keys(places)).toHaveLength(8);
    expect(new Set(Object.values(places)).size, JSON.stringify(places)).toBe(1);
  });

  // Steps are taken in a fixed order and none is given back, so narrowing the row only hides
  // more: nothing that was hidden at a wider width shows again.
  // Visual draws its reader controls in the row, which gives the fit the most to hide.
  it("shows no hidden control again while the Visual row narrows", async () => {
    await using screen = await setup();
    visual.hosts = true;
    const back: Record<number, string[]> = {};
    let hidden = new Set<string>();
    // Each width is fitted on a fresh mount: the fit is a function of the row's width, so this
    // is the row a pane dragged to that width shows.
    for (let width = 1000; width >= 260; width -= 10) {
      const row = await fittedAt(screen, width);
      const now = new Set(row.dataset.fit!.split(" ").filter(Boolean));
      const returned = [...hidden].filter((step) => !now.has(step));
      if (returned.length > 0) back[width] = returned;
      hidden = now;
    }
    expect(hidden.size).toBeGreaterThan(0);
    expect(back).toEqual({});
  });

  // No spacing in the row depends on the pane's width: a row that tightened at a width
  // would gain room as it narrowed, and a control hidden just before would come back.
  it("keeps the same spaces between the row's groups at every width", async () => {
    await using screen = await setup();
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "failed",
      diagnostics: [],
      descriptor: null,
      failureSummary: "Compiler failed.",
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    const spaces = new Set<string>();
    // Source: the failure's result and Rebuild end the row at every width.
    for (const width of [1000, 600, 500, 400, 300]) {
      screen.container.style.width = `${width}px`;
      await mount(screen, "source");
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const result = row.querySelector(".scient-latex-build-group > :first-child")!;
      const rebuild = row.querySelector(".scient-latex-build-action")!.getBoundingClientRect();
      const first = row.querySelector(".scient-latex-mode-button")!.getBoundingClientRect();
      spaces.add(
        JSON.stringify([
          Math.round(rebuild.left - result.getBoundingClientRect().right),
          Math.round(first.width),
        ]),
      );
    }
    expect([...spaces]).toHaveLength(1);
  });

  // Visual keeps the room of Split's PDF/Visual switch, so going between Visual and
  // Split with Visual on the right moves nothing in the row, at any width.
  it("draws the same row in Visual and in Split's Visual, at every width", async () => {
    await using screen = await setup();
    visual.hosts = true;
    const rowIn = async (view: "visual" | "split", width: number) => {
      await act(async () => {
        await screen.rerender(<></>);
      });
      screen.container.style.width = `${width}px`;
      await mount(screen, view);
      if (view === "split") {
        const pane = [
          ...screen.container.querySelectorAll<HTMLElement>(".scient-latex-split-modes button"),
        ].find((button) => button.textContent === "Visual")!;
        await act(async () => pane.click());
        await act(async () => {
          await vi.dynamicImportSettled();
        });
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const left = row.getBoundingClientRect().left;
      return JSON.stringify([
        row.dataset.fit,
        ...[
          ".scient-latex-split-modes",
          ".scient-reader-search",
          ".scient-pdf-action-page-step",
          ".scient-pdf-zoom-label",
          ".scient-latex-build-action",
          ".scient-pdf-action-more",
        ].map((selector) => {
          const box = row.querySelector(selector)?.getBoundingClientRect();
          return box && box.width > 1 ? [Math.round(box.left - left), Math.round(box.width)] : null;
        }),
      ]);
    };
    const differ: Record<number, string> = {};
    for (let width = 260; width <= 1000; width += 40) {
      const inVisual = await rowIn("visual", width);
      const inSplit = await rowIn("split", width);
      if (inVisual !== inSplit) differ[width] = `${inVisual} / ${inSplit}`;
    }
    expect(differ).toEqual({});
  });

  // Split's PDF pane with no PDF yet has no reader controls to draw in the row.
  it("gives the build messages the room of an empty reader slot", async () => {
    await using screen = await setup();
    screen.container.style.width = "800px";
    await mount(screen, "split");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.dataset.readerHosted).toBeUndefined();
    const slot = row.querySelector<HTMLElement>(".scient-latex-reader-slot")!;
    expect(slot.getBoundingClientRect().width).toBe(0);
  });

  // Reduced to its icon, search opens over the controls after it: as wide as
  // usual when the row has room for it, never past the row's end.
  it.each([440, 300, 256])("opens the search field inside a %i px wide row", async (width) => {
    await using screen = await setup();
    visual.hosts = true;
    screen.container.style.width = `${width}px`;
    await mount(screen, "visual");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.dataset.fit).toContain("search-icon");
    const box = row.querySelector<HTMLElement>(".scient-reader-search-box")!;
    const input = box.querySelector("input")!;
    await act(async () => input.focus());
    const end = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
    const opened = box.getBoundingClientRect();
    expect(opened.right).toBeLessThanOrEqual(end + 0.5);
    expect(opened.width).toBeGreaterThanOrEqual(Math.min(150, end - opened.left) - 0.5);
    expect(input.getBoundingClientRect().width).toBeGreaterThan(0);
  });

  // The error count already shows the failure with its alert icon.
  it("keeps Rebuild's refresh icon after a failed build", async () => {
    await using screen = await setup();
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "failed",
      diagnostics: [],
      descriptor: null,
      failureSummary: "Compiler failed.",
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    await mount(screen, "source");
    const rebuild = screen.container.querySelector<HTMLElement>(
      '.scient-latex-toolbar button[aria-label="Rebuild PDF"]',
    )!;
    expect(screen.container.textContent).toContain("Build failed");
    expect(rebuild.querySelector("svg")!.classList).toContain("lucide-rotate-cw");
  });

  it("says a TinyTeX install once, in the toolchain card under the row", async () => {
    await using screen = await setup();
    build.toolchain = { kind: null, executable: null, version: null, probedAtEpochMs: 1 };
    build.canInstallManaged = true;
    build.installRequesting = true;
    await mount(screen, "source");
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(screen.container.querySelector(".scient-latex-tools-notice")!.textContent).toContain(
      "Installing TinyTeX",
    );
    expect(row.textContent).not.toContain("Installing TinyTeX");
    expect(row.textContent).not.toContain("No LaTeX toolchain found");
    expect(row.querySelector(".scient-latex-build-action")!.hasAttribute("data-busy")).toBe(false);
    // A wait turns, as the app's other waits do.
    const wait = screen.container.querySelector(".scient-latex-tools-notice svg")!;
    expect(getComputedStyle(wait).animationName).toBe("spin");
  });

  // A first build may fetch packages for minutes: the band says so at any width, the row
  // shows the build turning.
  it("says a first build's package install in the band under the row", async () => {
    await using screen = await setup();
    screen.container.style.width = "400px";
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "running",
      diagnostics: [],
      descriptor: null,
      failureSummary: null,
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      installingPackages: ["amsmath", "geometry"],
      visualSourceRevisions: {},
    };
    await mount(screen, "source");
    const band = screen.container.querySelector<HTMLElement>(".scient-latex-problems")!;
    expect(band.textContent).toContain("First build: installing LaTeX packages");
    expect(band.textContent).toContain("amsmath, geometry");
    // A wait turns, as the app's other waits do.
    expect(getComputedStyle(band.querySelector("svg")!).animationName).toBe("spin");
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.textContent).not.toContain("installing");
    expect(row.querySelector(".scient-latex-build-action")!.hasAttribute("data-busy")).toBe(true);
  });

  // More holds the document's commands in every view, so it is always shown.
  it("shows More with the document's commands in Visual when every control fits", async () => {
    await using screen = await setup();
    visual.hosts = true;
    screen.container.style.width = "1000px";
    await mount(screen, "visual");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.dataset.fit).toBe("");
    const more = row.querySelector<HTMLElement>(".scient-pdf-action-more")!;
    expect(more.getBoundingClientRect().width).toBeGreaterThan(0);
    // The menu is kept mounted in these tests, so its items can be read closed.
    expect(document.body.textContent).toContain("Check references");
  });

  // Preview tools follow the view switch; the build messages, Rebuild and More
  // end the row, so a message of any length moves nothing and they keep their
  // place in every view.
  it.each([1000, 440])(
    "ends the row with the build group in every view at %i px",
    async (width) => {
      await using screen = await setup();
      visual.hosts = true;
      screen.container.style.width = `${width}px`;
      build.toolchain = {
        kind: "tectonic",
        executable: "tectonic",
        version: "test",
        probedAtEpochMs: 1,
      };
      build.snapshot = {
        logicalDocumentKey: "latex:paper.tex",
        rootRelativePath: "paper.tex",
        state: "failed",
        diagnostics: [],
        descriptor: null,
        failureSummary: "Compiler failed.",
        startedAtEpochMs: null,
        finishedAtEpochMs: null,
        toolchain: null,
        pendingRerun: false,
        visualSourceRevisions: {},
      };
      await mount(screen, "source");
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const places: Record<string, unknown> = {};
      for (const view of ["Source", "Split", "Visual", "PDF"]) {
        const button = [...row.querySelectorAll<HTMLElement>(".scient-latex-modes button")].find(
          (candidate) => candidate.textContent === view,
        )!;
        await act(async () => button.click());
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });
        const rebuild = row.querySelector<HTMLElement>('button[aria-label="Rebuild PDF"]')!;
        const more = [...row.querySelectorAll<HTMLElement>('button[aria-label^="More"]')].at(-1)!;
        const status = row.querySelector<HTMLElement>(".scient-latex-status")!;
        const box = (element: Element) => element.getBoundingClientRect();
        if (view === "Visual") {
          // Left to right, as in the DOM: the switch, search, zoom, then the build group.
          const order = [
            row.querySelector(".scient-latex-modes")!,
            row.querySelector(".scient-reader-search")!,
            row.querySelector(".scient-pdf-zoom-label")!,
            status,
            rebuild,
            more,
          ];
          for (let index = 1; index < order.length; index++) {
            expect(box(order[index - 1]!).right).toBeLessThanOrEqual(box(order[index]!).left);
            expect(
              order[index - 1]!.compareDocumentPosition(order[index]!) &
                Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy();
          }
        }
        places[view] =
          width === 1000
            ? [box(status).right, box(rebuild).left, box(more).left].map(Math.round)
            : [box(rebuild).right, box(more).left].map(Math.round);
      }
      expect(
        new Set(Object.values(places).map((place) => JSON.stringify(place))).size,
        JSON.stringify(places),
      ).toBe(1);
    },
  );

  // At 340 px the row's padding is narrower: the card follows it.
  it.each([1000, 340])(
    "opens the build messages card under them, at the end of a %i px row",
    async (width) => {
      await using screen = await setup();
      screen.container.style.width = `${width}px`;
      build.toolchain = {
        kind: "tectonic",
        executable: "tectonic",
        version: "test",
        probedAtEpochMs: 1,
      };
      build.snapshot = {
        logicalDocumentKey: "latex:paper.tex",
        rootRelativePath: "paper.tex",
        state: "failed",
        diagnostics: [],
        descriptor: null,
        failureSummary: "Compiler failed.",
        startedAtEpochMs: null,
        finishedAtEpochMs: null,
        toolchain: null,
        pendingRerun: false,
        visualSourceRevisions: {},
      };
      await mount(screen, "source");
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const toggle = row.querySelector<HTMLElement>("[data-diagnostics-toggle]")!;
      await act(async () => toggle.click());
      const card = screen.container.querySelector<HTMLElement>(".scient-latex-diagnostics")!;
      const end =
        row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      expect(Math.abs(card.getBoundingClientRect().right - end)).toBeLessThan(1);
      expect(card.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        row.getBoundingClientRect().bottom,
      );
    },
  );

  // In a narrow pane a message goes under its location instead of a sliver beside it.
  it("gives a build message its own line when its location leaves it little room", async () => {
    await using screen = await setup();
    screen.container.style.width = "300px";
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "failed",
      diagnostics: [
        {
          severity: "error",
          file: "chapters/introduction.tex",
          line: 12,
          message: "Undefined control sequence. l.12 The first sentence of the chapter.",
        },
      ],
      descriptor: null,
      failureSummary: "Compiler failed.",
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    await mount(screen, "source");
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    await act(async () => row.querySelector<HTMLElement>("[data-diagnostics-toggle]")!.click());
    const card = screen.container.querySelector<HTMLElement>(".scient-latex-diagnostics")!;
    const message = card.querySelector<HTMLElement>(".scient-latex-diagnostic-message")!;
    expect(message.getBoundingClientRect().width).toBeGreaterThan(
      card.getBoundingClientRect().width / 2,
    );
  });

  // In a narrow pane a problem's text wraps beside its icon, not under it.
  it("keeps a problem's icon beside its text when the text wraps", async () => {
    await using screen = await setup();
    screen.container.style.width = "120px";
    build.error = "Status read failed.";
    await mount(screen, "source");
    const problem = screen.container.querySelector<HTMLElement>(".scient-latex-problem")!;
    const icon = problem.querySelector(".scient-latex-problem-icon")!.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(problem.querySelector(".scient-latex-problem-body span")!);
    const lines = text.getClientRects();
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]!.left).toBeGreaterThanOrEqual(icon.right);
    expect(
      Math.abs(lines[0]!.top + lines[0]!.height / 2 - (icon.top + icon.height / 2)),
    ).toBeLessThan(2);
  });

  // The icon stays level with the first line's text, also when that line holds a list to choose from.
  it("keeps a problem's icon level with its text beside a document list", async () => {
    await using screen = await setup();
    screen.container.style.width = "1000px";
    rootResolution.result = {
      _tag: "ambiguous",
      candidates: [{ rootRelativePath: "a.tex" }, { rootRelativePath: "b.tex" }],
    };
    await mount(screen, "source");
    const problem = screen.container.querySelector<HTMLElement>(
      '.scient-latex-problem[data-problem="choose-document"]',
    )!;
    const icon = problem.querySelector(".scient-latex-problem-icon")!.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(problem.querySelector(".scient-latex-problem-body span")!);
    const line = text.getClientRects()[0]!;
    expect(Math.abs(line.top + line.height / 2 - (icon.top + icon.height / 2))).toBeLessThan(2);
  });

  // An error count already says the build failed; without one, the text says it.
  it.each([
    ["an error count", ["error", "warning"], false],
    ["warnings only", ["warning"], true],
    ["no count", [], true],
  ] as const)("says a build failed once, with %s", async (_case, severities, saysFailed) => {
    await using screen = await setup();
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "failed",
      diagnostics: severities.map((severity) => ({
        severity,
        file: "paper.tex",
        line: 3,
        message: `A ${severity}.`,
      })),
      descriptor: null,
      failureSummary: "Compiler failed.",
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    await mount(screen, "source");
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.textContent!.includes("Build failed")).toBe(saysFailed);
    expect(row.textContent!.includes("1 error")).toBe(
      (severities as readonly string[]).includes("error"),
    );
  });

  // At each save a build starts: its state messages give way first, so a build changes
  // nothing else in the row, and Rebuild shows the build turning at every width.
  it("changes only the build's messages when a build starts, at every width", async () => {
    await using screen = await setup();
    visual.hosts = true;
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    const at = (state: "idle" | "running") => ({
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state,
      diagnostics: [],
      descriptor: null,
      failureSummary: null,
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    });
    const shown = (element: Element | null) =>
      element !== null && element.getBoundingClientRect().width > 1;
    const rowAt = async (state: "idle" | "running") => {
      build.snapshot = at(state);
      await mount(screen, "visual");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const places = [
        ".scient-latex-modes",
        ".scient-reader-search",
        ".scient-pdf-action-sidebar",
        ".scient-pdf-action-page-step",
        ".scient-pdf-action-zoom-step",
        ".scient-pdf-zoom-label",
        ".scient-latex-build-action",
        ".scient-pdf-action-more",
      ].map((selector) => {
        const element = row.querySelector(selector);
        return shown(element) ? Math.round(element!.getBoundingClientRect().left) : null;
      });
      return {
        steps: row.dataset.fit!.split(" ").filter((step) => step !== "messages" && step !== ""),
        places,
        messages: row.dataset.fit!.split(" ").includes("messages"),
        row,
      };
    };
    const moved: Record<number, string> = {};
    let gaveWay = 0;
    let written = 0;
    for (let width = 260; width <= 1000; width += 20) {
      screen.container.style.width = `${width}px`;
      const idle = await rowAt("idle");
      const running = await rowAt("running");
      const idleRow = JSON.stringify([idle.steps, idle.places]);
      const runningRow = JSON.stringify([running.steps, running.places]);
      if (idleRow !== runningRow) moved[width] = `${idleRow} -> ${runningRow}`;
      const label = running.row.querySelector<HTMLElement>("[data-build-message]")!;
      expect(label.textContent).toBe("Building…");
      const rebuild = running.row.querySelector(".scient-latex-build-action")!;
      // At every width Rebuild turns and keeps its name; Cancel waits for the pointer.
      expect(shown(rebuild.querySelector(".scient-latex-build-spinner"))).toBe(true);
      expect(shown(rebuild.querySelector(".scient-latex-build-icon"))).toBe(false);
      expect(shown(rebuild.querySelector(".scient-latex-build-cancel-icon"))).toBe(false);
      expect(shown(rebuild.querySelector(".scient-latex-build-cancel-label"))).toBe(false);
      expect(shown(rebuild.querySelector(".scient-latex-build-label"))).toBe(
        !running.steps.includes("status"),
      );
      if (running.messages) {
        // Left to screen readers.
        gaveWay++;
        expect(label.getBoundingClientRect().width).toBeLessThanOrEqual(1);
      } else {
        written++;
        expect(shown(label)).toBe(true);
      }
    }
    expect(gaveWay).toBeGreaterThan(0);
    expect(written).toBeGreaterThan(0);
    expect(moved).toEqual({});
  });

  // During a build, Rebuild shows what a click does where the pointer is: the cross alone, with
  // the word while the labels show. Its resting icons give way even when the build turns
  // nowhere, as while the toolchain card speaks for the build.
  it("shows Cancel under the pointer during a build, and cancels on click", async () => {
    await using screen = await setup();
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    build.snapshot = {
      logicalDocumentKey: "latex:paper.tex",
      rootRelativePath: "paper.tex",
      state: "running",
      diagnostics: [],
      descriptor: null,
      failureSummary: null,
      startedAtEpochMs: null,
      finishedAtEpochMs: null,
      toolchain: null,
      pendingRerun: false,
      visualSourceRevisions: {},
    };
    const shown = (element: Element | null) =>
      element !== null && element.getBoundingClientRect().width > 1;
    for (const [view, width, labels] of [
      ["source", 1000, true],
      ["visual", 300, false],
    ] as const) {
      screen.container.style.width = `${width}px`;
      await mount(screen, view);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      expect(row.dataset.fit!.split(" ").includes("status")).toBe(!labels);
      const rebuild = row.querySelector<HTMLElement>(".scient-latex-build-action")!;
      // Its name starts with the word on screen, so a voice command that says it finds it.
      expect(rebuild.getAttribute("aria-label")).toBe("Rebuild: Cancel PDF build");
      for (const busy of [true, false]) {
        if (!busy) delete rebuild.dataset.busy;
        await userEvent.hover(rebuild);
        expect(shown(rebuild.querySelector(".scient-latex-build-cancel-icon"))).toBe(true);
        expect(shown(rebuild.querySelector(".scient-latex-build-cancel-label"))).toBe(labels);
        for (const resting of [
          ".scient-latex-build-icon",
          ".scient-latex-build-spinner",
          ".scient-latex-build-label",
        ])
          expect(shown(rebuild.querySelector(resting)), `${width} ${busy} ${resting}`).toBe(false);
        await userEvent.unhover(rebuild);
      }
    }
    const rebuild = screen.container.querySelector<HTMLElement>(".scient-latex-build-action")!;
    await act(async () => rebuild.click());
    expect(cancelLatexBuild).toHaveBeenCalledTimes(1);
    expect(requestLatexRebuild).not.toHaveBeenCalled();
  });

  // When even a reduced row must wrap, Rebuild and More stay together at its end.
  it("keeps More beside Rebuild when the row wraps", async () => {
    await using screen = await setup();
    visual.hosts = true;
    await mount(screen, "visual");
    const apart: Record<string, string> = {};
    let wrapped = 0;
    for (const message of [null, "This file has 2 Overleaf conflicts to settle"])
      for (let width = 160; width <= 360; width += 4) {
        // A long message, such as the Overleaf conflict notice, takes a line of its own.
        document.getElementById("long-message")?.remove();
        if (message) {
          const label = document.createElement("span");
          label.id = "long-message";
          label.className = "scient-latex-status-label";
          label.textContent = message;
          screen.container.querySelector(".scient-latex-status")!.prepend(label);
        }
        screen.container.style.width = `${width}px`;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });
        const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
        if (!row.dataset.fit!.includes("wrap")) continue;
        wrapped++;
        const rebuild = row
          .querySelector<HTMLElement>('button[aria-label="Rebuild PDF"]')!
          .getBoundingClientRect();
        const more = row
          .querySelector<HTMLElement>(".scient-pdf-action-more")!
          .getBoundingClientRect();
        if (Math.abs(more.top - rebuild.top) >= 4 || more.left < rebuild.right) {
          apart[`${width}${message ? " long" : ""}`] =
            `Rebuild ${Math.round(rebuild.left)},${Math.round(rebuild.top)} More ${Math.round(more.left)},${Math.round(more.top)}`;
        }
      }
    expect(wrapped).toBeGreaterThan(0);
    expect(apart).toEqual({});
  });

  // The row's padding is not room for controls: what spills into it must make
  // the row give something up.
  it("keeps Visual's controls inside the row's padding at every width", async () => {
    await using screen = await setup();
    visual.hosts = true;
    await mount(screen, "visual");
    const spills: Record<number, number> = {};
    for (let width = 300; width <= 900; width += 10) {
      screen.container.style.width = `${width}px`;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      const end =
        row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      const last = Math.max(
        ...[...row.querySelectorAll("button")].map(
          (button) => button.getBoundingClientRect().right,
        ),
      );
      if (last > end + 1) spills[width] = Math.round(last - end);
    }
    expect(spills).toEqual({});
  });

  it("centres the search icon in the row when search is reduced to it", async () => {
    await using screen = await setup();
    visual.hosts = true;
    screen.container.style.width = "340px";
    await mount(screen, "visual");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
    expect(row.dataset.fit).toContain("search-icon");
    // One line, so the view switch is a fair reference for the row's centre.
    expect(row.dataset.fit).not.toContain("wrap");
    const box = row.querySelector<HTMLElement>(".scient-reader-search-box")!;
    const icon = box.querySelector("svg")!;
    const input = box.querySelector("input")!;
    const middle = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    const view = row.querySelector(".scient-latex-modes button")!;
    expect(Math.abs(middle(icon) - middle(box))).toBeLessThan(1);
    expect(Math.abs(middle(icon) - middle(view))).toBeLessThan(1);

    // Opened, the field still offers its usual room to type, on the icon's line.
    await act(async () => input.focus());
    expect(input.getBoundingClientRect().width).toBeGreaterThanOrEqual(
      parseFloat(getComputedStyle(input).fontSize) * 3,
    );
    expect(Math.abs(middle(input) - middle(icon))).toBeLessThan(1);
  });

  // Each reduction step hides all its control loses at that level, so any
  // mix of steps the fit leaves shows whole controls.
  it("keeps an opened search icon on the icon's line at every width", async () => {
    await using screen = await setup();
    visual.hosts = true;
    visual.search = { query: "theorem", current: 3, total: 12 };
    const middle = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    const offLine: Record<number, string[]> = {};
    let opened = 0;
    for (let width = 300; width <= 900; width += 10) {
      const row = await fittedAt(screen, width);
      if (!row.dataset.fit!.split(" ").includes("search-icon")) continue;
      const box = row.querySelector<HTMLElement>(".scient-reader-search-box")!;
      const icon = box.querySelector("svg")!;
      const input = box.querySelector("input")!;
      await act(async () => input.focus());
      opened++;
      const off = [...box.querySelectorAll("input, .scient-reader-search-count, button")]
        .filter((element) => element.getBoundingClientRect().width > 0)
        .filter((element) => Math.abs(middle(element) - middle(icon)) >= 1)
        .map((element) => element.getAttribute("aria-label") ?? element.className);
      if (off.length > 0) offLine[width] = off;
      await act(async () => input.blur());
    }
    expect(opened).toBeGreaterThan(0);
    expect(offLine).toEqual({});
  });

  it("draws a separator only between two shown controls", async () => {
    await using screen = await setup();
    visual.hosts = true;
    const alone: Record<number, number> = {};
    let seen = 0;
    for (let width = 300; width <= 900; width += 10) {
      const toolbar = (await fittedAt(screen, width)).querySelector(".scient-pdf-toolbar-hosted")!;
      // The reader's controls, up to the free space before the row's end.
      const controls: Element[] = [];
      for (const child of toolbar.children) {
        if (child.classList.contains("scient-pdf-toolbar-space")) break;
        if (child.getBoundingClientRect().width > 0) controls.push(child);
      }
      const isSeparator = (element: Element | undefined) =>
        element === undefined || element.classList.contains("scient-pdf-toolbar-separator");
      const separators = controls.filter((element) => isSeparator(element));
      seen += separators.length;
      const lone = separators.filter((separator) => {
        const at = controls.indexOf(separator);
        return isSeparator(controls[at - 1]) || isSeparator(controls[at + 1]);
      });
      if (lone.length > 0) alone[width] = lone.length;
    }
    expect(seen).toBeGreaterThan(0);
    expect(alone).toEqual({});
  });

  // Wrap mode packs the build group tighter, so a row just too wide for one
  // line can still hold on one line in it: it keeps the usual height there,
  // and the content below does not move by a pixel.
  it("keeps the row's height when wrap mode holds on one line", async () => {
    await using screen = await setup();
    visual.hosts = true;
    const row = await fittedAt(screen, 400);
    const usual = row.getBoundingClientRect().height;
    // The fit does not watch its own attribute: this is wrap mode on a row that fits.
    row.dataset.fit = `${row.dataset.fit} wrap`;
    const rebuild = row.querySelector(".scient-latex-build-action")!.getBoundingClientRect();
    const view = row.querySelector(".scient-latex-modes button")!.getBoundingClientRect();
    expect(Math.abs(rebuild.top + rebuild.height / 2 - (view.top + view.height / 2))).toBeLessThan(
      1,
    );
    expect(row.getBoundingClientRect().height).toBe(usual);
  });

  it.each(["source", "visual"] as const)(
    "owns Save in %s even when the composer's global listener mounted first",
    async (mode) => {
      await using screen = await setup();

      const stash = vi.fn();
      const composerShortcut = (event: KeyboardEvent) => {
        const command = resolveShortcutCommand(event, DEFAULT_RESOLVED_KEYBINDINGS, {
          platform: "MacIntel",
          context: { terminalFocus: false, terminalOpen: false, modelPickerOpen: false },
        });
        if (command !== "composer.stash") return;
        event.preventDefault();
        event.stopPropagation();
        stash();
      };
      const composer = document.createElement("textarea");
      document.body.append(composer);
      window.addEventListener("keydown", composerShortcut, true);
      try {
        await saveInEditor(screen, mode, "Save from the editor.");
        expect(stash).not.toHaveBeenCalled();
        expect(disk.source).toBe(typed("Save from the editor."));

        await edit(lease, "Still pending in the editor.");
        await pressSave(composer);
        expect(stash).toHaveBeenCalledOnce();
        expect(disk.source).toBe(typed("Save from the editor."));
      } finally {
        window.removeEventListener("keydown", composerShortcut, true);
        composer.remove();
      }
    },
  );

  it.each(["source", "visual"] as const)(
    "saves the file open in %s when another file of the document cannot be read",
    async (mode) => {
      await using screen = await setup(new Error("The drive is not available."));
      await saveInEditor(screen, mode, "Saved anyway.");
      expect(disk.source).toBe(typed("Saved anyway."));
    },
  );

  it("keeps the saved source ahead of its PDF stale until a matching build receipt arrives", async () => {
    await using screen = await setup();

    const snapshot = successfulBuild(pdf("freshness-artifact", "freshness-revision"), {
      [relativePath]: revisionOf(BASE),
    });
    build.snapshot = snapshot;
    build.toolchain = {
      kind: "tectonic",
      executable: "tectonic",
      version: "test",
      probedAtEpochMs: 1,
    };
    using digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockResolvedValue(Uint8Array.from(sha256(new TextEncoder().encode(BASE))).buffer);
    await mount(screen, "source");
    expect(exportMenu.props!.pdfDisabled).toBe(false);
    const status = () => screen.container.querySelector(".scient-latex-status")!.textContent;
    expect(status()).not.toContain("Rebuild required");

    const next = typed("A saved paragraph that the old PDF cannot contain.");
    await act(async () => {
      lease.change(next, lease.getSnapshot().editVersion);
    });
    expect(status()).toContain("Rebuild required");
    expect(exportMenu.props!.pdfDisabled).toBe(true);

    digest.mockResolvedValue(Uint8Array.from(sha256(new TextEncoder().encode(next))).buffer);
    await save();
    expect(lease.getSnapshot().pending).toBe(false);
    expect(disk.source).toBe(next);
    expect(status()).toContain("Rebuild required");
    expect(exportMenu.props!.pdfDisabled).toBe(true);

    // Short of room, the sentence gives way first, to a dot on Rebuild, the button it asks for.
    const fitted = async (width: number, text: string) => {
      const row = screen.container.querySelector<HTMLElement>(".scient-latex-toolbar")!;
      screen.container.style.width = `${width}px`;
      // The row is fitted on the frame after its resize is observed.
      await vi.waitFor(async () => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20);
        });
        expect(row.dataset.fit!.split(" ").includes("messages")).toBe(width < 500);
      });
      const label = [
        ...screen.container.querySelectorAll<HTMLElement>(".scient-latex-status-label"),
      ].find((element) => element.textContent === text)!;
      const rebuild = screen.container.querySelector(".scient-latex-build-action")!;
      return {
        labelWidth: label.getBoundingClientRect().width,
        marked: getComputedStyle(rebuild, "::after").content !== "none",
      };
    };
    const wide = await fitted(1000, "Rebuild required");
    expect(wide.labelWidth).toBeGreaterThan(1);
    expect(wide.marked).toBe(false);
    const narrow = await fitted(300, "Rebuild required");
    expect(narrow.labelWidth).toBeLessThanOrEqual(1);
    expect(narrow.marked).toBe(true);
    screen.container.style.width = "";

    const currentSnapshot = {
      ...snapshot,
      visualSourceRevisions: { "paper.tex": revisionOf(next) },
    };
    build.snapshot = currentSnapshot;
    await mount(screen, "source");
    expect(status()).not.toContain("Rebuild required");
    expect(exportMenu.props!.pdfDisabled).toBe(false);

    build.snapshot = { ...currentSnapshot, state: "running" };
    await mount(screen, "source");
    expect(status()).toContain("Building…");
    expect(status()).toContain("Previous PDF");
    expect(status()).not.toContain("Rebuild required");

    build.snapshot = { ...currentSnapshot, state: "failed", failureSummary: "Compiler failed." };
    await mount(screen, "source");
    expect(status()).toContain("Build failed");
    expect(status()).not.toContain("Rebuild required");

    build.snapshot = { ...currentSnapshot, state: "running", descriptor: null };
    await mount(screen, "source");
    expect(status()).toContain("Building…");
    expect(status()).not.toContain("Previous PDF");
  });

  describe("explicit installation for the document compiler", () => {
    const source = `% !TeX program = lualatex\n${BASE}`;
    const report = (available: boolean): ScientLatexToolchainReport => ({
      kind: available ? "latexmk" : "tectonic",
      executable: available ? "/managed/latexmk" : "/system/tectonic",
      version: "1",
      probedAtEpochMs: available ? 2 : 1,
      canInstallManaged: true,
      downloadBytes: 67_051_368,
      compilers: ["pdflatex", "xelatex", "lualatex"].map((compiler) => ({
        compiler: compiler as "pdflatex" | "xelatex" | "lualatex",
        available,
        executable: available ? `/managed/${compiler}` : null,
        version: available ? "1" : null,
      })),
    });
    const setInstall = (state: ScientLatexManagedInstallState["state"]) => {
      build.managedInstall = {
        state,
        version: "2026.08",
        bytesReceived: null,
        totalBytes: null,
        failureReason: null,
        updatedAtEpochMs: 2,
      };
    };
    const setReport = (available: boolean) => {
      build.toolchainReport = report(available);
      build.toolchain = build.toolchainReport;
    };
    it("does not build a changed document when installation finishes", async () => {
      await using screen = await setup();

      setReport(false);
      build.canInstallManaged = true;
      await act(async () => {
        lease.change(source, lease.getSnapshot().editVersion);
        await lease.flushNow();
      });
      await mount(screen, "source");
      await act(async () =>
        screen.container.querySelector<HTMLButtonElement>(".scient-latex-setup-action")!.click(),
      );
      setInstall("downloading");
      await mount(screen, "source");
      const changed = source.replace("Base.", "New work during installation.");
      await act(async () => lease.change(changed, lease.getSnapshot().editVersion));
      setReport(true);
      setInstall("ready");
      await mount(screen, "source");
      expect(requestLatexRebuild).not.toHaveBeenCalled();
      expect(lease.getSnapshot().draftSource).toBe(changed);
    });
  });

  it("tells the PDF when a save lands, and only then", async () => {
    await using screen = await setup();

    await mount(screen);
    await edit(lease, "Typed.");
    expect(notifyLatexBindingChange).not.toHaveBeenCalled();
    await save();
    expect(notifyLatexBindingChange).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      cwd,
      relativePath: "paper.tex",
    });
    // An outside change that is adopted is not this document's save.
    disk = { source: typed("Agent."), revision: revisionOf(typed("Agent.")) };
    await act(async () => {
      expect(await lease.refresh()).toBe(true);
    });
    expect(lease.getSnapshot().draftSource).toBe(typed("Agent."));
    expect(notifyLatexBindingChange).toHaveBeenCalledOnce();
  });

  it("offers Word export only for what is saved", async () => {
    await using screen = await setup();

    await mount(screen);
    expect(exportMenu.props!.wordDisabled).toBe(false);
    await edit(lease, "Typed.");
    expect(exportMenu.props!.wordDisabled).toBe(true);
    await act(async () => {
      await lease.flushNow();
    });
    expect(exportMenu.props!.wordDisabled).toBe(false);
    await act(async () => exportMenu.props!.onWordExport());
    expect(await exportDialog.savedRevision!()).toBe(revisionOf(typed("Typed.")));
  });

  it("takes a Visual edit only on the working source it was made on", async () => {
    await using screen = await setup();

    await mount(screen, "visual");
    expect(visual.props!.source).toBe(BASE);
    // Another view of the file moved the working source first.
    await edit(lease, "Source.");
    const apply = (base: string) => act(() => editVisualSource(base, typed("Visual.")));
    expect(await apply(BASE)).toBe(false);
    expect(lease.getSnapshot().draftSource).toBe(typed("Source."));
    expect(await apply(typed("Source."))).toBe(true);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: typed("Visual."), pending: true });
    expect(visual.props!.selectedPending).toBe(true);
    await save();
    expect(disk.source).toBe(typed("Visual."));
    expect(visual.props!.selectedPending).toBe(false);
  });

  it("rejects an earlier Visual snapshot after Source changes away and back to identical bytes", async () => {
    await using screen = await setup();

    await mount(screen, "visual");
    const stale = visual.props!.sourceSnapshot;
    await act(async () => {
      lease.change(typed("Temporary."), lease.getSnapshot().editVersion);
      lease.change(BASE, lease.getSnapshot().editVersion);
    });
    await act(async () => {
      expect(editVisualSource(BASE, typed("Stale."), stale)).toBe(false);
    });
    expect(lease.getSnapshot().draftSource).toBe(BASE);
    expect(disk.source).toBe(BASE);
    await act(async () => {
      expect(editVisualSource(BASE, typed("Current."))).toBe(true);
      expect(await lease.flushNow()).toBe(true);
    });
    expect(disk.source).toBe(typed("Current."));
  });

  it("keeps a Visual edit's recovery copy until the save lands", async () => {
    await using screen = await setup();

    await mount(screen, "visual");
    await act(async () => {
      editVisualSource(BASE, typed("Visual."));
    });
    expect(stored()).toEqual({ source: typed("Visual."), baseRevision: revisionOf(BASE) });
    // Text typed in Source over the unsaved Visual edit belongs to the same copy.
    await edit(lease, "Visual, then Source.");
    expect(stored()).toEqual({
      source: typed("Visual, then Source."),
      baseRevision: revisionOf(BASE),
    });
    await save();
    expect(stored()).toBeNull();
  });
});

describe("navigation between LaTeX source and its PDF", () => {
  // The registry the app uses, so a draft of another open file is visible too.
  let workspace = 0;
  let cwd = "";

  let lease: MarkdownPersistenceLease;
  let chapter: MarkdownPersistenceLease;
  let opened: Array<[string, number | undefined]>;
  let disk: Map<string, string>;
  function expectNoReveal() {
    expect(opened).toEqual([]);
    expect(sourcePane.props?.reveal).not.toEqual(expect.objectContaining({ line: 7 }));
  }
  const inverseSearch = () =>
    act(async () => reader.navigation!.onInverseSearch!({ page: 1, x: 1, y: 1 }));
  const forwardResult = () => ({ _tag: "found", page: 2, x: 10, y: 20 });
  const inverseResult = (relativePath = "chapter.tex") => ({
    _tag: "found",
    relativePath,
    sourceRevision: revisionOf(BASE),
    line: 7,
  });
  const doubleClickSource = async (screen: Screen) =>
    await act(async () => {
      screen.container
        .querySelector('[data-testid="source-pane"]')!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true, composed: true }));
    });

  async function navigation() {
    await using stack = resources();
    sync.forward.mockReset();
    sync.inverse.mockReset();
    reader.navigation = null;
    sourcePane.props = null;
    opened = [];
    cwd = `/synthetic-navigation-${(workspace += 1)}`;
    disk = new Map([
      [relativePath, BASE],
      ["chapter.tex", BASE],
    ]);
    vi.spyOn(crypto.subtle, "digest").mockImplementation(
      async (_algorithm, bytes) =>
        Uint8Array.from(sha256(new Uint8Array(bytes as ArrayBuffer))).buffer,
    );
    vi.mocked(createMarkdownPersistenceTransport).mockImplementation((target) => ({
      write: async (intent) => {
        disk.set(target.relativePath, intent.source);
        return { revision: revisionOf(intent.source) };
      },
      read: async () => {
        const source = disk.get(target.relativePath) ?? BASE;
        return { source, revision: revisionOf(source) };
      },
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }));
    build.snapshot = successfulBuild(pdf("artifact-1", "revision-1"), {
      [relativePath]: revisionOf(BASE),
      "chapter.tex": revisionOf(BASE),
    });
    lease = acquire(stack, cwd, relativePath, BASE);
    chapter = acquire(stack, cwd, "chapter.tex", BASE);
    const screen = await openScreen(
      stack,
      <Host lease={lease} mode="split" onOpen={(path, line) => opened.push([path, line])} />,
    );
    expect(reader.navigation).not.toBeNull();
    return session(stack, screen);
  }

  it("finds a saved line in the PDF", async () => {
    await using screen = await navigation();

    sync.forward.mockResolvedValue(forwardResult());
    await doubleClickSource(screen);
    expect(sync.forward).toHaveBeenCalledOnce();
    expect(sync.forward.mock.calls[0]![1]).toMatchObject({ line: 3 });
    expect(reader.navigation!.forwardTarget).toMatchObject({ page: 2 });
  });

  it("does not look up a line of an unsaved draft", async () => {
    await using screen = await navigation();

    await edit(lease, "One.\nTwo.");
    await doubleClickSource(screen);
    expect(sync.forward).not.toHaveBeenCalled();
    expect(screen.container.textContent).toContain("Unsaved changes");
  });

  it("drops an answer that arrives after the draft has moved on", async () => {
    await using screen = await navigation();

    const { promise, resolve: answer } = Promise.withResolvers<unknown>();
    sync.forward.mockReturnValue(promise);
    await doubleClickSource(screen);
    await edit(lease, "One.\nTwo.");
    await act(async () => answer(forwardResult()));
    expect(reader.navigation!.forwardTarget).toBeNull();
  });

  it.each([
    ["this file", () => lease, relativePath],
    ["another file of the document", () => chapter, "chapter.tex"],
  ])("does not open a compiled line in an unsaved draft of %s", async (_name, target, path) => {
    await using screen = await navigation();

    await edit(target(), "One.\nTwo.");
    sync.inverse.mockResolvedValue(inverseResult(path));
    await inverseSearch();
    expectNoReveal();
    expect(screen.container.textContent).toContain("Build required");
  });

  it.each(["forward", "inverse"] as const)(
    "drops %s answers when the same PDF becomes stale",
    async (direction) => {
      await using screen = await navigation();

      const { promise, resolve: answer } = Promise.withResolvers<unknown>();
      sync[direction].mockReturnValue(promise);
      if (direction === "forward") await doubleClickSource(screen);
      else await inverseSearch();
      await act(async () => {
        const current = build.snapshot as ScientLatexBuildSnapshot;
        build.snapshot = {
          ...current,
          descriptor: {
            ...current.descriptor!,
            bindingStatus: "stale",
            staleReason: "Sources changed",
          },
        };
        build.version += 1;
        for (const listener of build.listeners) listener();
      });
      await act(async () => answer(direction === "forward" ? forwardResult() : inverseResult()));
      expect(reader.navigation!.forwardTarget).toBeNull();
      expectNoReveal();
    },
  );

  it("drops an inverse target ABA even when it is back at compiled A", async () => {
    await using _screen = await navigation();

    const { promise, resolve: answer } = Promise.withResolvers<unknown>();
    sync.inverse.mockReturnValue(promise);
    await inverseSearch();
    for (const source of [typed("B."), BASE]) {
      disk.set("chapter.tex", source);
      await act(() => chapter.refresh());
    }
    await act(async () => answer(inverseResult()));
    expect(chapter.getSnapshot().baselineRevision).toBe(revisionOf(BASE));
    expectNoReveal();
  });

  it("does not block a current inverse target because another source has a draft", async () => {
    await using _screen = await navigation();

    await edit(chapter, "Unrelated draft.");
    sync.inverse.mockResolvedValue(inverseResult(relativePath));
    await inverseSearch();
    expect(opened).toEqual([]);
    expect(sourcePane.props?.reveal).toMatchObject({
      path: relativePath,
      line: 7,
      sourceRevision: revisionOf(BASE),
    });
    expect(chapter.getSnapshot().pending).toBe(true);
  });
});

/** Exercise the real surface actions, dependency walker and global session registry. */
describe("document actions before Visual has ever mounted", () => {
  const PAPER = BASE.replace("Base.", "\\input{chapter}\n\\input{data.txt}");
  let workspace = 0;
  let cwd: string;

  let chapter: MarkdownPersistenceLease;
  let disk: Map<string, string>;
  let writeGate: Promise<void> | undefined;
  let writeStarted: PromiseWithResolvers<void>;
  let built: PromiseWithResolvers<void>;
  let statusRead: PromiseWithResolvers<void>;
  const writes = vi.fn();
  const freshDescriptor = () => pdf("document-actions-artifact", "document-actions-revision");
  const buildSnapshot = () =>
    successfulBuild(freshDescriptor(), {
      // The server receipt covers TeX only. Fresh status covers data.txt.
      "paper.tex": revisionOf(disk.get("paper.tex")!),
      "chapter.tex": revisionOf(disk.get("chapter.tex")!),
    });
  async function documentActions() {
    await using stack = resources();
    cwd = `/synthetic-document-actions-${++workspace}`;
    disk = new Map([
      ["paper.tex", PAPER],
      ["chapter.tex", "Original chapter."],
      ["data.txt", "Original data."],
    ]);
    writeGate = undefined;
    writeStarted = Promise.withResolvers<void>();
    built = Promise.withResolvers<void>();
    statusRead = Promise.withResolvers<void>();
    writes.mockReset();
    visual.props = null;
    exportMenu.props = null;
    exportDialog.savedRevision = null;
    requestLatexRebuild.mockReset().mockImplementation(() => built.resolve());
    savePdfCopy.mockReset().mockResolvedValue(undefined);
    readLatexBuildStatus.mockReset().mockImplementation(async () => {
      statusRead.resolve();
      return buildSnapshot();
    });
    vi.mocked(createMarkdownPersistenceTransport).mockImplementation((target) => ({
      read: async () => {
        const source = disk.get(target.relativePath);
        if (source === undefined) throw notFound(target);
        return { source, revision: revisionOf(source) };
      },
      write: async (intent) => {
        writeStarted.resolve();
        await writeGate;
        if (intent.expectedRevision !== revisionOf(disk.get(target.relativePath)!))
          throw "conflict";
        writes(target.relativePath, intent.source);
        disk.set(target.relativePath, intent.source);
        return { revision: revisionOf(intent.source) };
      },
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: () => () => {},
      project: () => {},
    }));
    const selected = acquire(stack, cwd, relativePath, disk.get(relativePath)!);
    chapter = acquire(stack, cwd, "chapter.tex", disk.get("chapter.tex")!);
    build.snapshot = buildSnapshot();
    build.toolchain = {
      kind: "latexmk",
      executable: "latexmk",
      version: "test",
      probedAtEpochMs: 1,
    };
    // Resolve the actual hash asynchronously but deterministically within act.
    vi.spyOn(crypto.subtle, "digest").mockResolvedValue(
      Uint8Array.from(sha256(new TextEncoder().encode(PAPER))).buffer,
    );
    const screen = await openScreen(stack, surface(selected, PAPER, revisionOf(PAPER), "split"));
    expect(visual.props).toBeNull();
    expect(screen.container.querySelector('[data-testid="visual-editor"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="source-pane"]')).not.toBeNull();
    return session(stack, screen);
  }
  async function exportPdf() {
    expect(exportMenu.props!.pdfDisabled).toBe(false);
    await act(async () => {
      exportMenu.props!.onPdfExport();
      await statusRead.promise;
    });
  }
  function delayWrite() {
    const gate = Promise.withResolvers<void>();
    writeGate = gate.promise;
    return gate.resolve;
  }
  const editChapter = async () =>
    await act(async () => {
      chapter.change("Unsaved chapter.", chapter.getSnapshot().editVersion);
    });
  const triggerBuild = async (screen: Screen, action: "keyboard" | "button") =>
    await act(async () => {
      const button = screen.container.querySelector<HTMLButtonElement>(
        '[aria-label="Rebuild PDF"]',
      )!;
      if (action === "button") button.click();
      else {
        button.focus();
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }),
        );
      }
    });
  it.each(["keyboard", "button"] as const)(
    "%s saves the independently edited chapter before requesting a build",
    async (action) => {
      await using screen = await documentActions();

      const finishWrite = delayWrite();
      await editChapter();
      await triggerBuild(screen, action);
      expect(
        await Promise.race([
          writeStarted.promise.then(() => "write"),
          built.promise.then(() => "build"),
        ]),
      ).toBe("write");
      expect(requestLatexRebuild).not.toHaveBeenCalled();
      expect(disk.get("chapter.tex")).toBe("Original chapter.");
      await act(async () => {
        finishWrite();
        await built.promise;
      });
      expect(writes).toHaveBeenCalledExactlyOnceWith("chapter.tex", "Unsaved chapter.");
      expect(requestLatexRebuild).toHaveBeenCalledExactlyOnceWith(
        { environmentId, cwd, relativePath: "paper.tex" },
        { reprobeToolchain: action === "button" },
      );
      expect(visual.props).toBeNull();
    },
  );
  it("does not start a build after its view closes during a chapter save", async () => {
    await using screen = await documentActions();
    const finishWrite = delayWrite();
    await editChapter();
    await triggerBuild(screen, "button");
    await writeStarted.promise;
    await screen.rerender(null);
    finishWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.get("chapter.tex")).toBe("Unsaved chapter.");
    expect(requestLatexRebuild).not.toHaveBeenCalled();
  });

  it("On save builds from Source-only after the independent chapter has saved", async () => {
    await using screen = await documentActions();

    const sourceButton = [...screen.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Source",
    )!;
    await act(async () => sourceButton.click());
    await editChapter();
    await triggerBuild(screen, "keyboard");
    await act(async () => {
      await built.promise;
    });
    expect(disk.get("chapter.tex")).toBe("Unsaved chapter.");
    expect(requestLatexRebuild).toHaveBeenCalledExactlyOnceWith(
      { environmentId, cwd, relativePath: "paper.tex" },
      { reprobeToolchain: false },
    );
  });
  it("Word export waits for the independent chapter save before returning the root revision", async () => {
    await using _screen = await documentActions();

    const finishWrite = delayWrite();
    await editChapter();
    await act(async () => exportMenu.props!.onWordExport());
    const { result } = await act(() => ({ result: exportDialog.savedRevision!() }));
    expect(
      await Promise.race([writeStarted.promise.then(() => "write"), result.then(() => "export")]),
    ).toBe("write");
    expect(disk.get("chapter.tex")).toBe("Original chapter.");
    const savedRevision = await act(() => {
      finishWrite();
      return result;
    });
    expect(savedRevision).toBe(revisionOf(PAPER));
    expect(disk.get("chapter.tex")).toBe("Unsaved chapter.");
  });
  it("PDF export permits a current server receipt with a clean non-TeX include", async () => {
    await using _screen = await documentActions();

    // The static reader follows this include, but the compiler did not read it.
    disk.set("data.txt", "\\input{unused}");
    disk.set("unused.tex", "Excluded by the compiler.");
    await exportPdf();
    expect(readLatexBuildStatus).toHaveBeenCalledExactlyOnceWith(environmentId, {
      workspaceRoot: cwd,
      relativePath: "paper.tex",
    });
    expect(savePdfCopy).toHaveBeenCalledExactlyOnceWith(freshDescriptor());
    expect(markdownPersistenceRegistry.has({ environmentId, cwd, relativePath: "data.txt" })).toBe(
      false,
    );
  });
  it.each(["tex", "nontex", "missing root"] as const)(
    "PDF export refuses refreshed %s evidence that no longer matches the document",
    async (kind) => {
      await using screen = await documentActions();

      const status = buildSnapshot();
      if (kind === "missing root") {
        Reflect.deleteProperty(status.visualSourceRevisions, "paper.tex");
      } else if (kind === "tex") {
        status.visualSourceRevisions["chapter.tex"] = revisionOf("Older compiled chapter.");
      } else {
        disk.set("data.txt", "New data saved by another editor.");
        const descriptor = freshDescriptor();
        if (descriptor._tag !== "generated-pdf") throw new Error("Expected generated PDF fixture");
        status.descriptor = PdfSourceDescriptor.make({
          ...descriptor,
          bindingStatus: "stale",
          staleReason: "Source changed",
        });
      }
      readLatexBuildStatus.mockImplementation(async () => {
        statusRead.resolve();
        return status;
      });
      // The cached UI still looks current; only the fresh server check can refuse it.
      await exportPdf();
      expect(readLatexBuildStatus).toHaveBeenCalledOnce();
      expect(savePdfCopy).not.toHaveBeenCalled();
      expect(screen.container.textContent).toContain("Rebuild needed");
    },
  );
});
