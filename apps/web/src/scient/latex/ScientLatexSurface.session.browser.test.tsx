import "~/index.css";
import type { FileEditor } from "~/components/files/FilePreviewPanel";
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
import { useRef, useSyncExternalStore } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import type { LatexProjectVisualEditor } from "./LatexProjectVisualEditor";

vi.mock("~/scient/analytics/client", () => ({
  useScientAnalyticsView: vi.fn(),
  beginScientUiOperation: () => () => {},
  scientAnalyticsProductContext: () => "current-context",
  recordScientAnalyticsInContext: vi.fn(),
}));

const {
  cancelLatexBuild,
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
  notifyLatexBindingChange: vi.fn(),
  requestLatexRebuild: vi.fn(),
  requestManagedLatexInstall: vi.fn(),
  readLatexBuildStatus: vi.fn(),
  savePdfCopy: vi.fn(),
  sourcePane: {
    props: null as null | Record<string, unknown>,
    real: false,
    editor: null as FileEditor | null,
  },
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
    reviewCaret: { current: null as (() => boolean) | null },
    props: null as null | React.ComponentProps<typeof LatexProjectVisualEditor>,
    // Whether the editor draws its reader controls into the header row.
    hosts: false,
  },
  build: {
    snapshot: null as unknown,
    toolchain: null as unknown,
    toolchainReport: null as ScientLatexToolchainReport | null,
    canInstallManaged: false,
    managedInstall: null as ScientLatexManagedInstallState | null,
    installRequesting: false,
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
vi.mock("~/components/files/FilePreviewPanel", async (importOriginal) => {
  const { lazy } = await import("react");
  const RealSource = lazy(async () => ({
    default: (await importOriginal<typeof import("~/components/files/FilePreviewPanel")>())
      .MarkdownSourceSurface as React.ComponentType<Record<string, unknown>>,
  }));
  return {
    MarkdownSourceSurface: (
      props: Record<string, unknown> & { onEditorChange?: (editor: FileEditor | null) => void },
    ) => {
      sourcePane.props = props;
      if (sourcePane.real)
        return (
          <RealSource
            {...props}
            onEditorChange={(editor: FileEditor | null) => {
              sourcePane.editor = editor;
              props.onEditorChange?.(editor);
            }}
          />
        );
      return <div data-testid="source-pane" data-line="3" />;
    },
    useFileLineReveal: () => ({ onPostRender: () => () => {}, move: () => {} }),
  };
});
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
vi.mock("../writing/dockChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../writing/dockChrome")>()),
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
  const { DocumentReaderControls } = await import("../writing/DocumentReaderControls");
  return {
    // When asked to, draws its reader controls into the header row, as the real editor does.
    LatexProjectVisualEditor: (props: NonNullable<typeof visual.props>) => {
      visual.props = props;
      const pane = useRef<HTMLDivElement>(null);
      return (
        <div ref={pane} data-testid="visual-editor">
          {visual.hosts ? (
            <DocumentReaderControls
              label="Visual"
              ready
              page={1}
              pageCount={1}
              scale={1}
              sidebarPane={pane}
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
                query: "",
                current: 0,
                total: 0,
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
const rootCheck = vi.hoisted(() => ({ ambiguous: false, pending: false }));
vi.mock("./useLatexDocumentResolution", () => ({
  useLatexDocumentResolution: () => ({
    pending: rootCheck.pending,
    error: null,
    result: rootCheck.ambiguous
      ? {
          _tag: "ambiguous",
          candidates: [{ rootRelativePath: "one.tex" }, { rootRelativePath: "two.tex" }],
        }
      : { _tag: "resolved", rootRelativePath: "paper.tex" },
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
      error: null,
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

import { heldKeys, recordGesture } from "./equationCheckpoint";
import { discardHeldKey, readStoredRecovery, restoreHeldKeys } from "./visualRecovery";
import { randomUUID } from "~/lib/utils";
import { latexDocumentInputs } from "./latexDocumentInputs";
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
      focusReviewCaret={visual.reviewCaret}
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
  let reviewRead: Promise<void> | undefined;
  let lease: MarkdownPersistenceLease;
  const draftKey = `${environmentId}\0${cwd}\0${relativePath}`;

  async function setup(unavailable?: Error, scenario?: string) {
    await using stack = resources();
    notifyLatexBindingChange.mockReset();
    build.snapshot = null;
    build.toolchain = null;
    build.toolchainReport = null;
    build.canInstallManaged = false;
    build.managedInstall = null;
    build.installRequesting = false;
    requestManagedLatexInstall.mockReset();
    requestLatexRebuild.mockReset();
    cancelLatexBuild.mockReset();
    sourcePane.props = null;
    sourcePane.editor = null;
    exportDialog.savedRevision = null;
    exportMenu.props = null;
    visual.props = null;
    visual.hosts = false;
    disk = { source: BASE, revision: revisionOf(BASE) };
    const chapter = { source: "A chapter.", revision: revisionOf("A chapter.") };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      debounceMs: 250,
      reconcile: documentReconcileStrategy,
      createTransport: (target) => ({
        write: async (intent: MarkdownSaveIntent) => {
          if (intent.expectedRevision !== disk.revision) throw "conflict";
          disk = { source: intent.source, revision: revisionOf(intent.source) };
          return { revision: disk.revision };
        },
        read: async () => {
          if (reviewRead) await reviewRead;
          return target.relativePath === "chapter.tex" ? chapter : disk;
        },
        classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const root = scenario ? `${cwd}-${scenario}` : cwd;
    lease = acquire(stack, root, relativePath, disk.source, registry);
    if (scenario === "chapter") acquire(stack, root, "chapter.tex", chapter.source, registry);
    if (sourcePane.real) {
      // Split opens the same file through the registry instead of taking the panel lease.
      vi.spyOn(markdownPersistenceRegistry, "has").mockImplementation(registry.has.bind(registry));
      vi.spyOn(markdownPersistenceRegistry, "open").mockImplementation(
        registry.open.bind(registry),
      );
    }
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

  it("keeps the document picker mounted while a save refreshes an ambiguous root", async () => {
    await using screen = await setup();
    rootCheck.ambiguous = true;
    try {
      await mount(screen, "source");
      const picker = () =>
        screen.container.querySelector('[aria-label="Choose LaTeX document to compile"]');
      const before = picker();
      expect(before).not.toBeNull();
      rootCheck.pending = true;
      await mount(screen, "source");
      expect(picker()).toBe(before);
    } finally {
      rootCheck.pending = false;
      rootCheck.ambiguous = false;
    }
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
          "[data-build-spinner]",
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

  it("keeps the comparison open during edits and protects equation input across disk choices", async () => {
    await using screen = await setup();
    await mount(screen, "source");
    const key = randomUUID();
    const warning = vi.fn();
    const gesture = recordGesture(key, "equation", warning);
    gesture.record("7");
    await edit(lease, "$27$");
    expect(await gesture.accepted(lease, typed("$27$"))).toBe(true);
    const outside = async (body: string) => {
      disk = { source: typed(body), revision: revisionOf(typed(body)) };
      await act(async () => {
        await lease.refresh();
      });
      expect(lease.getSnapshot().conflict?.externalSource).toBe(disk.source);
    };
    await outside("Agent.");
    const comparison = () => screen.container.querySelector("details")!;
    comparison().open = true;
    await edit(lease, "$278$");
    expect(comparison().open).toBe(true);
    expect(comparison().textContent).toContain("$278$");
    await outside("Newer.");
    expect(comparison().open).toBe(false);
    expect(warning).not.toHaveBeenCalled();
    expect((await heldKeys(key))[0]?.accepted?.source).toBe(typed("$278$"));
    await act(async () => {
      expect(await lease.resolveWithLocal(disk.revision)).toBe(true);
    });
    expect(disk.source).toBe(typed("$278$"));
    expect(await heldKeys(key)).toEqual([]);

    lease.closeHistoryGroup();
    // Both Undo and choosing the reverted file return to the same bytes.
    // Only Undo deliberately reverses the author's keystroke.
    for (const choice of ["undo", "reverted", "replacement"]) {
      const original = disk;
      const detached = vi.fn();
      const next = recordGesture(key, choice, warning, detached);
      next.record("9");
      await edit(lease, "$2789$");
      expect(await next.accepted(lease, typed("$2789$"))).toBe(true);
      if (choice === "undo") {
        await act(async () => {
          expect(lease.undo().applied).toBe(true);
        });
        expect(lease.getSnapshot().draftSource).toBe(original.source);
        expect(await heldKeys(key)).toEqual([]);
        expect(detached).not.toHaveBeenCalled();
        continue;
      }
      const accepted = next.current();
      await outside("Replacement.");
      await act(async () => {
        if (choice === "reverted") {
          // Disk went back to the original bytes after the comparison opened.
          const presented = disk.revision;
          disk = original;
          expect(await lease.resolveWithDisk(presented)).toBe(false);
          expect(lease.getSnapshot().conflict?.externalRevision).toBe(original.revision);
        }
        expect(await lease.resolveWithDisk(disk.revision)).toBe(true);
      });
      expect(lease.getSnapshot().draftSource).toBe(disk.source);
      expect(warning).not.toHaveBeenCalled();
      expect(await heldKeys(key)).toEqual([accepted]);
      expect(detached).toHaveBeenCalledExactlyOnceWith(accepted);
      await restoreHeldKeys(key, [lease]);
      expect(readStoredRecovery(key)?.text).toBe("9");
      expect(await discardHeldKey(key, readStoredRecovery(key)!)).toBe(true);
    }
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

  it("protects typing before the header paints without remounting Visual", async () => {
    await using screen = await setup();
    const protection = vi.fn();
    const downloads = vi.fn();
    const rename = vi.fn();
    await screen.rerender(
      <ScientLatexSurface
        {...surface(lease, disk.source, disk.revision, "visual").props}
        onDownloadActions={downloads}
        onRenameContext={rename}
        onFileProtection={protection}
      />,
    );
    await act(() => vi.dynamicImportSettled());
    const editor = visual.props!;
    const report = editor.onLocalDraftChange!;
    const pending = () => latexDocumentInputs.pending(lease.target, new Set([relativePath]));
    const field = screen.container.querySelector('[data-testid="visual-editor"]')!;
    expect(downloads).toHaveBeenLastCalledWith(expect.objectContaining({ wordDisabled: false }));
    protection.mockClear();
    await act(() => {
      field.dispatchEvent(new InputEvent("input", { bubbles: true, data: "x" }));
      report(true, true);
      expect(pending()).toBe(true);
      expect(protection).not.toHaveBeenCalled();
      report(false);
      expect(pending()).toBe(false);
    });
    await act(() => vi.advanceTimersByTimeAsync(32));
    expect(protection).not.toHaveBeenCalled();
    expect(visual.props).toBe(editor);

    await act(async () => {
      report(true, true);
      await vi.advanceTimersByTimeAsync(32);
    });
    // Ordinary typing on its way to the file is not a warning.
    expect(protection).toHaveBeenLastCalledWith(
      expect.objectContaining({ label: "Draft", quiet: true }),
    );
    expect(downloads).toHaveBeenLastCalledWith(
      expect.objectContaining({ wordDisabled: true, pdfDisabled: true }),
    );
    expect(rename).toHaveBeenLastCalledWith(
      expect.objectContaining({ blocked: true, movable: false }),
    );
    expect(visual.props).toBe(editor);
    await act(() => report(false));
    expect(protection).toHaveBeenLastCalledWith(null);
    expect(downloads).toHaveBeenLastCalledWith(expect.objectContaining({ wordDisabled: false }));
    expect(rename).toHaveBeenLastCalledWith(expect.objectContaining({ blocked: false }));
    expect(pending()).toBe(false);
    expect(visual.props).toBe(editor);
    expect(requestLatexRebuild).not.toHaveBeenCalled();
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

  it("does not place a caret in untouched Visual prose after a conflict choice", async () => {
    await using screen = await setup();
    vi.useRealTimers();
    await mount(screen, "visual");
    const ref = visual.props!.focusProse!;
    if (typeof ref === "function") throw new Error("Expected a ref object");
    // Closing the project picker can focus the first editable heading on its own.
    const prose = screen.container.querySelector<HTMLElement>('[data-testid="visual-editor"]')!;
    const focus = vi.fn(() => prose.focus());
    ref.current = focus;
    prose.classList.add("ProseMirror");
    prose.textContent = "Heading";
    prose.tabIndex = -1;
    prose.focus();
    expect(document.activeElement).toBe(prose);
    await act(() => {
      lease.change(typed("Mine."), lease.getSnapshot().editVersion);
    });
    disk = { source: typed("Outside."), revision: revisionOf(typed("Outside.")) };
    await act(async () => {
      await lease.refresh();
    });
    await userEvent.click(page.getByText("File changed on disk. Compare versions"));
    await userEvent.click(page.getByRole("button", { name: /Save my draft over/ }));
    expect(lease.getSnapshot().conflict).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    await expect
      .element(
        page.getByRole("group", { name: "Document view" }).getByRole("button", { name: "Visual" }),
      )
      .toHaveFocus();
    // The panel's Discard action uses this same handle. A deliberate click
    // now gives it a caret to return to.
    expect(visual.reviewCaret.current?.()).toBe(false);
    await userEvent.click(page.getByTestId("visual-editor"));
    prose.blur();
    expect(visual.reviewCaret.current?.()).toBe(true);
    expect(document.activeElement).toBe(prose);
  });

  it.each(["source", "split"] as const)(
    "continues typing at the Source caret after a conflict choice in %s",
    async (mode) => {
      sourcePane.real = true;
      using _reset = {
        [Symbol.dispose]: () => {
          sourcePane.real = false;
        },
      };
      await using screen = await setup();
      vi.useRealTimers();
      await mount(screen, mode);
      const textbox = page.getByRole("textbox").last();
      await expect.element(textbox).toHaveAttribute("contenteditable", "true");
      if (mode === "split") {
        // The textbox can render before Source attaches. Place the caret
        // through the attached editor so only typing (consumed in beforeinput)
        // identifies the pane for review.
        await expect.poll(() => sourcePane.editor?.getFile()?.contents).toBe(BASE);
        const character = BASE.indexOf("\n");
        const editor = sourcePane.editor!;
        editor.focus({ lineNumber: 1, character, preventScroll: true });
        await expect
          .poll(() => document.activeElement?.shadowRoot?.activeElement)
          .toBe(textbox.element());
        expect(editor.getViewState().selections?.at(-1)?.start).toEqual({
          line: 0,
          character,
        });
        expect(visual.reviewCaret.current?.()).toBe(false);
      } else {
        await userEvent.click(textbox, { position: { x: 72, y: 5 } });
        await userEvent.keyboard("{End}");
      }
      await userEvent.keyboard("%mine");
      const review = document.createElement("button");
      review.dataset.versionReview = lease.documentId;
      screen.container.append(review);
      review.focus();
      expect(visual.reviewCaret.current?.()).toBe(true);
      review.remove();
      const mine = BASE.replace("{article}", "{article}%mine");
      expect(lease.getSnapshot().draftSource).toBe(mine);
      for (const keep of [true, false]) {
        const theirs = keep
          ? BASE.replace("Base.", "Outside.")
          : BASE.replace("\\begin{document}", "% inserted\n\\begin{document} % new");
        disk = { source: theirs, revision: revisionOf(theirs) };
        await act(async () => {
          await lease.refresh();
        });
        await userEvent.click(page.getByText("File changed on disk. Compare versions"));
        const gate = Promise.withResolvers<void>();
        reviewRead = gate.promise;
        try {
          await userEvent.click(
            page.getByRole("button", {
              name: keep ? /Save my draft over/ : /Use disk and keep/,
            }),
          );
          await userEvent.keyboard(keep ? " next" : "ignored");
        } finally {
          reviewRead = undefined;
          gate.resolve();
        }
        await expect.poll(() => lease.getSnapshot().conflict).toBeNull();
        expect(screen.container.ownerDocument.activeElement?.tagName).toBe("DIFFS-CONTAINER");
        if (!keep) await userEvent.keyboard(" next");
        const source = lease.getSnapshot().draftSource;
        if (keep) {
          expect(source).toBe(mine.replace("%mine", "%mine next"));
          await expect.poll(() => disk.source).toBe(source);
          await userEvent.keyboard(" discard");
        } else expect(source).toBe(theirs.replace("{article}", "{article} next"));
      }
      // Finish the last write before the next scenario reuses the disk.
      await save();
    },
  );

  // regression: in Split a press redrew the rows under it, and the next keys were lost
  it.each(["remount", "chapter"] as const)(
    "keeps a key typed before the editable Source draws its next frame in %s",
    async (mode) => {
      sourcePane.real = true;
      await using stack = new AsyncDisposableStack();
      stack.defer(() => {
        sourcePane.real = false;
      });
      const screen = stack.use(await setup(undefined, mode));
      vi.useRealTimers();
      await mount(screen, "visual");
      // A slow page: no frame runs once the text is editable, so the editor is not attached either.
      const held: FrameRequestCallback[] = [];
      let holding = true;
      const editable = () =>
        [...screen.container.querySelectorAll("diffs-container")].some((pane) =>
          pane.shadowRoot?.querySelector('[role="textbox"][contenteditable="true"]'),
        );
      const frame = window.requestAnimationFrame.bind(window);
      const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
        frame((time) => {
          if (holding && editable()) held.push(callback);
          else callback(time);
        }),
      );
      stack.defer(() => frames.mockRestore());
      await mount(screen, mode === "chapter" ? "split" : "source");
      const textbox = page.getByRole("textbox").last();
      await expect.element(textbox).toHaveAttribute("contenteditable", "true");
      await userEvent.click(textbox, { position: { x: 72, y: 5 } });
      await userEvent.keyboard("{End}");
      await userEvent.keyboard("q");
      expect(sourcePane.editor).toBeNull();
      holding = false;
      for (const callback of held) frame(callback);
      const typed = BASE.replace("{article}", "{article}q");
      await expect.poll(() => sourcePane.editor?.getFile()?.contents).toBe(typed);
      expect(lease.getSnapshot().draftSource).toBe(typed);
      await save();
    },
  );

  // A press that opens a menu selects the word; typing after the next click must not replace it.
  it.each([
    [
      "a right click",
      (text: Locator) => text.click({ button: "right", position: { x: 72, y: 5 } }),
    ],
    [
      "a Control click",
      (text: Locator) => text.click({ modifiers: ["Control"], position: { x: 72, y: 5 } }),
    ],
  ])("types where the next click lands after %s on a revealed line", async (_press, press) => {
    sourcePane.real = true;
    await using stack = new AsyncDisposableStack();
    stack.defer(() => {
      sourcePane.real = false;
    });
    const screen = stack.use(await setup(undefined, "chapter"));
    vi.useRealTimers();
    await mount(screen, "visual");
    await mount(screen, "split");
    const textbox = page.getByRole("textbox").last();
    await expect.element(textbox).toHaveAttribute("contenteditable", "true");
    await expect.poll(() => sourcePane.editor?.getFile()?.contents).toBe(BASE);
    const from = BASE.indexOf("Base");
    await act(() =>
      visual.props!.onRevealSource!({
        path: relativePath,
        source: BASE,
        baselineSource: BASE,
        rootRelativePath: relativePath,
        from,
        to: from + "Base".length,
      }),
    );
    await expect
      .poll(() => sourcePane.editor?.getViewState().selections?.at(-1)?.start)
      .toMatchObject({ line: 2 });
    await press(textbox);
    await userEvent.click(textbox, { position: { x: 72, y: 5 } });
    await userEvent.keyboard("z");
    await expect.poll(() => lease.getSnapshot().draftSource).toContain("z");
    expect(lease.getSnapshot().draftSource.split("\n")[0]).toContain("z");
    expect(lease.getSnapshot().draftSource.replace("z", "")).toBe(BASE);
    await save();
  });

  it.each(["remount", "chapter"] as const)(
    "keeps native Undo for Source input before Visual takes over in %s",
    async (mode) => {
      sourcePane.real = true;
      using _reset = {
        [Symbol.dispose]: () => {
          sourcePane.real = false;
        },
      };
      await using screen = await setup(undefined, mode);
      vi.useRealTimers();
      await mount(screen, "visual");
      await mount(screen, mode === "chapter" ? "split" : "source");
      const textbox = page.getByRole("textbox").last();
      await expect.element(textbox).toHaveAttribute("contenteditable", "true");
      // The textbox can render before Source attaches.
      await expect.poll(() => sourcePane.editor?.getFile()?.contents).toBe(BASE);
      await userEvent.click(textbox, { position: { x: 72, y: 5 } });
      await userEvent.keyboard("{End}");
      await userEvent.keyboard("q");
      const typed = BASE.replace("{article}", "{article}q");
      await expect.poll(() => lease.getSnapshot().draftSource).toBe(typed);
      const replay = vi.fn(() => false);
      const checkNativeHistory = async () => {
        await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
        expect(replay).not.toHaveBeenCalled();
        await expect.poll(() => lease.getSnapshot().draftSource).toBe(BASE);
        await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
        await expect.poll(() => lease.getSnapshot().draftSource).toBe(typed);
        expect(replay).not.toHaveBeenCalled();
      };
      await act(() => visual.props!.liveHistory!(replay));
      expect(visual.props!.sourceSession!.ownsHistory).toBe(false);
      await checkNativeHistory();
      await act(() => visual.props!.liveHistory!(null));

      const reveal = async (path: string, source: string) => {
        await act(() =>
          visual.props!.onRevealSource!({
            path,
            source,
            baselineSource: source,
            rootRelativePath: relativePath,
            from: 0,
            to: 0,
          }),
        );
        await expect.element(textbox).toHaveAttribute("aria-label", path);
        await expect.element(textbox).toHaveTextContent(source.replaceAll("\n", ""));
      };
      if (mode === "chapter") {
        await save();
        await reveal("chapter.tex", "A chapter.");
        await expect.element(textbox).toHaveAttribute("contenteditable", "true");
        await userEvent.click(textbox, { position: { x: 72, y: 5 } });
        // A conflict on the root cannot return typing to its chapter.
        expect(visual.reviewCaret.current?.()).toBe(false);
      } else await mount(screen, "visual");
      await act(() => visual.props!.liveHistory!(replay));
      expect(visual.props!.sourceSession!.ownsHistory).toBe(false);
      if (mode === "chapter") {
        await reveal(relativePath, typed);
        await userEvent.click(textbox, { position: { x: 72, y: 5 } });
      } else {
        await mount(screen, "source");
        await userEvent.click(textbox, { position: { x: 300, y: 5 } });
      }
      await checkNativeHistory();
      await act(() => visual.props!.sourceSession!.visualEdited());
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      expect(replay).toHaveBeenCalledOnce();
      await expect.poll(() => lease.getSnapshot().draftSource).toBe(typed);
      await save();
    },
  );

  // regression: the step came back as a new file, whose editor opened without focus
  it("keeps typing in Source after an Undo that Visual replays", async () => {
    await using stack = new AsyncDisposableStack();
    sourcePane.real = true;
    stack.defer(() => {
      sourcePane.real = false;
      localStorage.clear();
    });
    const document = acquire(stack, "/synthetic-source-undo", relativePath, BASE);
    const screen = await openScreen(stack, <Host lease={document} mode="visual" />);
    const draft = () => document.getSnapshot().draftSource;
    const replay = vi.fn(() => editVisualSource(draft(), BASE));
    await act(() => visual.props!.liveHistory!(replay));
    await screen.rerender(<Host lease={document} mode="source" />);

    const textbox = page.getByRole("textbox").last();
    await expect.element(textbox).toHaveAttribute("contenteditable", "true");
    await userEvent.click(textbox, { position: { x: 300, y: 5 } });
    await userEvent.keyboard("%a");
    expect(draft()).toBe(BASE.replace("{article}", "{article}%a"));

    await userEvent.keyboard("{Control>}z{/Control}");
    expect(draft()).toBe(BASE);
    expect(screen.container.ownerDocument.activeElement?.tagName).toBe("DIFFS-CONTAINER");
    // A press on the editor's scroll area does not place a new text caret.
    const scroller = screen.container.querySelector("diffs-container")!;
    scroller.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(screen.container.ownerDocument.activeElement?.tagName).toBe("DIFFS-CONTAINER");
    await userEvent.keyboard("%b");
    expect(draft()).toBe(BASE.replace("{article}", "{article}%b"));

    // Ctrl+Z on a Hebrew keyboard, which the editor would take for its own Undo.
    const hebrew = { key: "ז", code: "KeyZ", ctrlKey: true, bubbles: true, composed: true };
    const key = new KeyboardEvent("keydown", { ...hebrew, cancelable: true });
    await act(() => textbox.element().dispatchEvent(key));
    expect(replay).toHaveBeenCalledTimes(2);
    expect(draft()).toBe(BASE);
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
