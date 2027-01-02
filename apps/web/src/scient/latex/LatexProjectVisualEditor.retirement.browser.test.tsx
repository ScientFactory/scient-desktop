import "../../index.css";
import "./scient-latex.css";
import { refuseProjectFiles } from "./visualDraftQuota.testkit";
import { SourceSessionHistory } from "./sourceSessionHistory";
import { compileScientex } from "./latexVisualDocument";
import { createInkSession } from "./scientTeX/inkDocument";
import { render as renderScreen, act, fakeTimers } from "../../../test/render";
import { createTestCheckpointStore } from "~/scient/markdownEditor/persistence/markdownDraftCheckpointTestkit";
import type * as MarkdownCheckpointModule from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import type { MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import { useState, useSyncExternalStore } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import {
  createLatexEditorSourceSnapshot,
  latexOwnedSourcePatch,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

vi.mock("~/scient/analytics/client", () => ({ beginScientUiOperation: () => () => {} }));

const { disk, diskChanges, denied, optimistic, visual, saveProject, projectState } = vi.hoisted(
  () => ({
    // Tells mounted file queries that a file on disk changed, as the workspace watcher does.
    diskChanges: { version: 0, listeners: new Set<() => void>() },
    // Files that are there but the workspace may not read.
    denied: new Set<string>(),
    // Text another editor holds for a file and has not saved yet.
    optimistic: new Map<string, string>(),
    projectState: {
      current: { pending: false, error: null } as {
        pending: boolean;
        error: string | null;
        sourceKey?: string;
      },
    },
    saveProject: { current: null as null | (() => Promise<boolean>) },
    // What is on disk for each file of the synthetic workspace.
    disk: new Map<string, { source: string; revision: string; readOnly?: boolean }>(),
    // `real` draws the page itself, for tests that type on it.
    visual: { props: null as null | LatexVisualEditorProps, real: false },
  }),
);
vi.mock("~/state/projects", () => ({
  projectEnvironment: { fileChanges: () => ({}) },
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  const { AsyncResult } = await import("effect/reactivity");
  return { ...actual, useAtomValue: () => AsyncResult.initial() };
});
vi.mock("~/components/files/projectFilesQueryState", async () => {
  const { ProjectReadFileError } = await import("@t3tools/contracts/project");
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    diskChanges.listeners.add(listener);
    return () => diskChanges.listeners.delete(listener);
  };
  return {
    useProjectFileQuery: (_environment: unknown, cwd: string, file: string, enabled: boolean) => {
      useSyncExternalStore(subscribe, () => diskChanges.version);
      const onDisk = enabled ? disk.get(file) : undefined;
      // A file that is not there, or one it may not read, fails its read as the server reports
      // it, from a host that cannot also prove the absence race-free.
      if (enabled && (onDisk === undefined || denied.has(file))) {
        const readError = new ProjectReadFileError({
          cwd,
          relativePath: file,
          failure: "operation_failed",
          operation: "realpath-target",
          reason: onDisk === undefined ? "not_found" : "permission_denied",
          osErrorCode: onDisk === undefined ? "ENOENT" : "EACCES",
        });
        return {
          data: null,
          authoritativeData: null,
          error: readError.message,
          readError,
          isMissing: false,
          refresh: () => {},
        };
      }
      const data =
        onDisk === undefined
          ? null
          : {
              relativePath: file,
              contents: onDisk.source,
              revision: onDisk.revision,
              readOnly: onDisk.readOnly,
            };
      const unsaved = optimistic.get(file);
      return {
        data: data && unsaved !== undefined ? { ...data, contents: unsaved } : data,
        authoritativeData: data,
        error: null,
        readError: null,
        isMissing: false,
        refresh: () => {},
      };
    },
  };
});
vi.mock("~/scient/markdownEditor/persistence/markdownPersistenceTransport", () => ({
  createMarkdownPersistenceTransport: vi.fn(),
}));
vi.mock("~/scient/markdownEditor/persistence/markdownDraftCheckpoint", async (importOriginal) => {
  const actual = await importOriginal<typeof MarkdownCheckpointModule>();
  return { ...actual, indexedDbMarkdownDrafts: createTestCheckpointStore() };
});
// Counted, so a test can tell how often a project is assembled.
vi.mock("./latexProjectVisual", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./latexProjectVisual")>();
  return { ...actual, assembleVisualProject: vi.fn(actual.assembleVisualProject) };
});
vi.mock("./scientTeX/LatexVisualEditor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./scientTeX/LatexVisualEditor")>();
  return {
    LatexVisualEditor: (props: NonNullable<typeof visual.props>) => {
      visual.props = props;
      return visual.real ? <actual.LatexVisualEditor {...props} /> : null;
    },
  };
});

import {
  markdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { createMarkdownPersistenceTransport } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";

import { assembleVisualProject } from "./latexProjectVisual";
import { bibliographyChangePublished } from "./latexBibliographyModel";
import { LatexProjectVisualEditor } from "./scientTeX/LatexProjectVisualEditor";
import type { LatexVisualEditorProps } from "./scientTeX/LatexVisualEditor";

const latexBlockReplacement = (source: string, from: number, to: number, replacement: string) => ({
  source,
  patches: [latexOwnedSourcePatch(source, from, to, replacement)!],
});
import { chapterEdges, tex, addPackage } from "./latexOwnership.testkit";
import { project, walk } from "./latexVisualDocument.testkit";
import { applyLatexVisualDocumentChange } from "./latexVisualDocument";
import {
  clearVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft,
} from "./scientTeX/visualDrafts";
import { useLatexSourceRecovery } from "./source/useLatexSourceRecovery";
import { canApplyRecovery, readStartupRecovery } from "./scientTeX/visualRecovery";

const environmentId = EnvironmentId.make("project-retirement");
const path = "main.tex";
const RECOVERED = tex("Recovered and not saved yet");

function replaceVisualText(
  source: string,
  from: string,
  to: string,
  snapshot = visual.props!.sourceSnapshot,
): LatexVisualEditOutcome {
  const start = source.indexOf(from);
  if (start < 0) throw new Error("Missing owned fixture text");
  const patch = latexOwnedSourcePatch(source, start, start + from.length, to);
  return visual.props!.onEdit({
    snapshot,
    edit: { source, patches: patch ? [patch] : [] },
  });
}

function expectAccepted(outcome: LatexVisualEditOutcome) {
  expect(outcome.accepted).toBe(true);
  if (!outcome.accepted) throw new Error(outcome.reason);
  if (!outcome.inverseEdit) throw new Error("Missing inverse");
  return { ...outcome, inverseEdit: outcome.inverseEdit };
}

function undo(history: Extract<LatexVisualEditOutcome, { accepted: true }>) {
  if (!history.inverseEdit) throw new Error("Missing inverse");
  return visual.props!.onEdit({ snapshot: history.snapshot, edit: history.inverseEdit });
}

describe("retiring the project's recovery copy", () => {
  let workspace = 0;
  let cwd = "";
  let KEY = "";
  let SLOT = "";
  const record = JSON.stringify({ source: RECOVERED, baseRevision: "r1" });

  let leases: MarkdownPersistenceLease[];
  let completeWrite: (() => void) | null;
  let writeStarted: PromiseWithResolvers<void>;
  const acknowledge = async () => {
    await writeStarted.promise;
    const complete = completeWrite;
    if (complete === null) throw new Error("No native publication to acknowledge");
    completeWrite = null;
    writeStarted = Promise.withResolvers<void>();
    complete();
  };
  async function save(lease: MarkdownPersistenceLease) {
    const saving = lease.flushNow();
    await acknowledge();
    expect(await saving).toBe(true);
  }
  const transportsFor = (file: string) =>
    vi
      .mocked(createMarkdownPersistenceTransport)
      .mock.calls.filter(([target]) => target.cwd === cwd && target.relativePath === file);
  let writePaths: string[];

  const acquire = (file: string, owner?: object) => {
    const onDisk = disk.get(file)!;
    const initial: ProjectReadFileResult = {
      relativePath: file,
      contents: onDisk.source,
      revision: onDisk.revision,
      byteLength: onDisk.source.length,
      truncated: false,
    };
    const lease = markdownPersistenceRegistry.acquire(
      { environmentId, cwd, relativePath: file },
      initial,
      undefined,
      owner,
    )!;
    leases.push(lease);
    return lease;
  };

  /** The surface's wiring around the project editor: the open file's session and its pending flag. */
  function Surface(props: {
    history?: SourceSessionHistory;
    lease: MarkdownPersistenceLease;
    echo?: LatexEditorSourceSnapshot;
    /** The root the open file is shown through; the open file itself by default. */
    root?: string | null;
  }) {
    const snapshot = useSyncExternalStore(props.lease.subscribe, props.lease.getSnapshot);
    const [stored, setStored] = useState<{
      version: number;
      snapshot: LatexEditorSourceSnapshot;
    } | null>(null);
    const rendered =
      stored !== null &&
      stored.version === snapshot.editVersion &&
      stored.snapshot.source === snapshot.draftSource
        ? stored
        : {
            version: snapshot.editVersion,
            snapshot: createLatexEditorSourceSnapshot(snapshot.draftSource),
          };
    if (rendered !== stored) setStored(rendered);
    return (
      <LatexProjectVisualEditor
        environmentId={environmentId}
        cwd={cwd}
        relativePath={props.lease.target.relativePath}
        rootRelativePath={props.root === undefined ? props.lease.target.relativePath : props.root}
        source={props.echo?.source ?? snapshot.draftSource}
        sourceSnapshot={props.echo ?? rendered.snapshot}
        fileRevision={snapshot.baselineRevision}
        fileTruncated={false}
        selectedPending={snapshot.pending}
        draftKey="unused"
        disabled={false}
        flushReferenceEdits={props.lease.flushNow}
        sourceSession={props.history}
        documentPersistence={[props.lease]}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onOpenFileSource={() => {}}
        onSaved={() => {}}
        onProjectStateChange={() => {}}
      />
    );
  }
  /** The surface's own recovery of the file whose choice is made, whether or not Visual is open. */
  function FileRecovery({ lease }: { lease: MarkdownPersistenceLease }) {
    useLatexSourceRecovery(
      lease,
      `${environmentId}\0${cwd}\0${lease.target.relativePath}`,
      "source",
    );
    return null;
  }
  /** A surface whose open file is fixed text, for tests that only vary its includes. */
  function FixedSurface(props: { source: string }) {
    const [sourceSnapshot, setSourceSnapshot] = useState(() =>
      createLatexEditorSourceSnapshot(props.source),
    );
    if (sourceSnapshot.source !== props.source)
      setSourceSnapshot(createLatexEditorSourceSnapshot(props.source));
    return (
      <LatexProjectVisualEditor
        environmentId={environmentId}
        cwd={cwd}
        relativePath={path}
        rootRelativePath={path}
        source={props.source}
        sourceSnapshot={sourceSnapshot}
        fileRevision="r1"
        fileTruncated={false}
        selectedPending={false}
        draftKey="unused"
        flushReferenceEdits={() => Promise.resolve(true)}
        disabled={false}
        registerSaveProject={(save) => (saveProject.current = save)}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onOpenFileSource={() => {}}
        onSaved={() => {}}
        onProjectStateChange={(state) => (projectState.current = state)}
      />
    );
  }

  async function setup() {
    await using resources = new AsyncDisposableStack();
    // The project fixture supplies file sessions directly.
    resources.use(await renderScreen(null, { router: false }));
    resources.use(fakeTimers());
    cwd = `/synthetic-retirement-${(workspace += 1)}`;
    KEY = `${environmentId}\0${cwd}\0project-visual:${path}`;
    SLOT = `scient:latex-visual-draft:source:${KEY}`;
    localStorage.clear();
    clearVisualDraft(KEY);
    disk.clear();
    denied.clear();
    optimistic.clear();
    visual.props = null;
    leases = [];
    writePaths = [];
    completeWrite = null;
    writeStarted = Promise.withResolvers<void>();
    vi.mocked(createMarkdownPersistenceTransport).mockImplementation((target) => ({
      write: (intent: MarkdownSaveIntent) =>
        new Promise((resolve, reject) => {
          // A session left unsaved by an earlier test belongs to another workspace.
          if (target.cwd !== cwd) return;
          // The workspace refuses a write planned over an older revision.
          if (intent.expectedRevision !== disk.get(target.relativePath)!.revision) {
            reject("conflict");
            return;
          }
          writePaths.push(target.relativePath);
          completeWrite = () => {
            const revision = `saved-${writePaths.length}`;
            disk.set(target.relativePath, { source: intent.source, revision });
            resolve({ revision });
          };
          writeStarted.resolve();
        }),
      read: async () => disk.get(target.relativePath)!,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: () => () => {},
      project: () => {},
    }));
    resources.defer(() => {
      for (const lease of leases) lease.release();
      clearVisualDraft(KEY);
      for (const file of disk.keys()) clearVisualDraft(`${environmentId}\0${cwd}\0${file}`);
      vi.unstubAllGlobals();
    });
    return resources.move();
  }

  async function mount(stack: AsyncDisposableStack, element: React.ReactElement) {
    // These views share persistence directly, without a route.
    const screen = stack.use(await renderScreen(null, { router: false }));
    await screen.rerender(element);
    return screen.rerender;
  }
  const settle = async (ms: number) => await act(() => vi.advanceTimersByTimeAsync(ms));

  async function rename(selected: MarkdownPersistenceLease, destination: string) {
    await act(async () => {
      const move = selected.beginMove({ environmentId, cwd, relativePath: destination });
      expect(move).not.toBeNull();
      if (!move) throw new Error("Owned move refused");
      expect(await move.preflight()).toBe("empty");
      const intent = await move.admitRename();
      disk.set(destination, disk.get(path)!);
      disk.delete(path);
      expect(
        await move.acknowledgeRename({
          destinationRelativePath: destination,
          revision: intent.expectedRevision,
        }),
      ).toBe(true);
      expect(await move.commit()).toBe(true);
      move.finish();
    });
  }

  const changed = async (change: () => void) =>
    await act(async () => {
      change();
      diskChanges.version += 1;
      for (const listener of diskChanges.listeners) listener();
    });

  const editCurrent = (from: string, to: string) =>
    act(() => {
      expect(replaceVisualText(visual.props!.source, from, to).accepted).toBe(true);
    });

  function expectStaleEditRefused(prepared: LatexEditorSourceSnapshot) {
    expect(replaceVisualText(prepared.source, "Original", "Stale", prepared).accepted).toBe(false);
  }

  async function openRoot(fixture: AsyncDisposableStack) {
    const selected = acquire(path);
    await mount(fixture, <Surface lease={selected} />);
    return selected;
  }

  it.each(["owned", "another window"])(
    "checks the persisted project predecessor on a rapid twin undo (%s)",
    async (writer) => {
      await using fixture = await setup();
      const source = tex("First $\\frac{1}{2}$.\n\nTwin $\\frac{1}{2}$ here.");
      disk.set(path, { source, revision: "r1" });
      const selected = await openRoot(fixture);
      const other = JSON.stringify({ source: RECOVERED, baseRevision: "r2" });
      const checkpoint = (result: LatexVisualEditOutcome) => {
        const accepted = expectAccepted(result);
        // Echo the editor checkpoint after the owner accepts the source.
        visual.props!.projectRecovery!.checkpoint(accepted.snapshot);
        return accepted;
      };
      for (const label of ["First", "Twin"]) {
        const from = label + " $\\frac{1}{2}";
        const to = label + " $\\frac{1}{27}";
        const changed = source.replace(from, to);
        let edit!: Extract<LatexVisualEditOutcome, { accepted: true }>;
        await act(async () => {
          edit = checkpoint(replaceVisualText(source, from, to));
        });
        expect(selected.getSnapshot().draftSource).toBe(changed);
        expect(flushVisualDraft(KEY)).toBe(true);
        expect(readPersistedVisualDraft(KEY)?.source).toBe(changed);
        if (writer === "another window" && label === "Twin") localStorage.setItem(SLOT, other);
        await act(async () => {
          checkpoint(undo(edit));
        });
        // Idle project confirmation must beat the queued 200 ms replacement.
        await settle(40);
        expect(selected.getSnapshot()).toMatchObject({ pending: false, draftSource: source });
        expect(writePaths).toEqual([]);
        expect(disk.get(path)?.source).toBe(source);
        if (writer === "another window" && label === "Twin") {
          expect(localStorage.getItem(SLOT)).toBe(other);
          expect(readStartupRecovery(KEY, { source }).recovery?.source).toBe(RECOVERED);
        } else {
          expect(readStartupRecovery(KEY, { source }).recovery).toBeNull();
          expect(localStorage.getItem(SLOT)).toBeNull();
        }
      }
    },
  );

  it("keeps a prepared owned edit and its exact undo across a same-owner filename rename", async () => {
    await using fixture = await setup();

    const original = tex("% preserve 😀\r\nBefore \\textit{original} after.\r\n\\input{chapter}");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Read-only chapter.\r\n", revision: "c1", readOnly: true });
    const selected = acquire(path, {});
    const render = await mount(fixture, <Surface lease={selected} />);
    const prepared = visual.props!.sourceSnapshot;
    const ownerId = selected.documentId;
    await rename(selected, "renamed.tex");
    await render(<Surface lease={selected} />);
    // The field/history authority is still the one that captured the edit.
    expect(visual.props!.sourceSnapshot.id).toBe(prepared.id);
    await act(async () => {
      const accepted = expectAccepted(
        replaceVisualText(prepared.source, "original", "edited", prepared),
      );
      const edited = original.replace("original", "edited");
      const start = original.indexOf("original");
      expect(selected.getSnapshot().draftSource).toBe(edited);
      expect(accepted.inverseEdit.physical).toEqual([
        {
          path: "renamed.tex",
          documentId: ownerId,
          source: edited,
          patches: [latexOwnedSourcePatch(edited, start, start + "edited".length, "original")],
        },
      ]);
      expect(undo(accepted).accepted).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(selected.getSnapshot().pending).toBe(false);
    expect(writePaths.length).toBe(0);
    await act(async () => {
      expect(replaceVisualText(visual.props!.source, "original", "published").accepted).toBe(true);
      await save(selected);
    });
    expect(writePaths).toEqual(["renamed.tex"]);
    expect(disk.has(path)).toBe(false);
    expect(disk.get("renamed.tex")!.source).toBe(original.replace("original", "published"));
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\r\n");
  });

  it("rejects prepared authority when the same owner moves into another root directory", async () => {
    await using fixture = await setup();

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path, {});
    const render = await mount(fixture, <Surface lease={selected} />);
    const prepared = visual.props!.sourceSnapshot;
    await rename(selected, "other/main.tex");
    await render(<Surface lease={selected} />);
    await act(() => expectStaleEditRefused(prepared));
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(writePaths.length).toBe(0);
  });

  it("rejects prepared authority for a byte-equal replacement owner at a new filename", async () => {
    await using fixture = await setup();

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const first = acquire(path);
    const render = await mount(fixture, <Surface lease={first} />);
    const prepared = visual.props!.sourceSnapshot;
    disk.set("replacement.tex", { source: original, revision: "r1" });
    const replacement = acquire("replacement.tex");
    expect(replacement.documentId).not.toBe(first.documentId);
    await render(<Surface lease={replacement} />);
    await act(() => expectStaleEditRefused(prepared));
    expect(first.getSnapshot().draftSource).toBe(original);
    expect(replacement.getSnapshot().draftSource).toBe(original);
    expect(writePaths.length).toBe(0);
  });

  it("rejects selected-file authority after native bytes change away and back", async () => {
    await using fixture = await setup();

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = await openRoot(fixture);
    const prepared = visual.props!.sourceSnapshot;
    await act(async () => {
      selected.change(tex("Temporary body."), selected.getSnapshot().editVersion);
      selected.change(original, selected.getSnapshot().editVersion);
      expectStaleEditRefused(prepared);
    });
    await act(async () => {
      expect(replaceVisualText(prepared.source, "Original", "Current").accepted).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(tex("Current body."));
  });

  it("replays the entire edit chain on the same file after a rename", async () => {
    await using fixture = await setup();
    const original = tex("First.\n\nLast.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path, {});
    const render = await mount(fixture, <Surface lease={selected} />);
    const snapshot = visual.props!.sourceSnapshot;
    const { paper } = createInkSession(
      compileScientex(snapshot.source, 0, snapshot.setupSource),
      snapshot,
      {
        write: (request) => visual.props!.onEdit(request),
        read: () => visual.props!.readLiveProject!(),
        reveal: () => {},
        projectSelection: true,
      },
    );
    const type = (block: number, text: string) =>
      paper.replace(paper.revision, { block, field: 0, caret: text.length }, text);
    await act(async () => {
      expect(type(0, "First.!")).toBe(true);
      expect(paper.transform!(paper.revision, { block: 0, field: 0, caret: 7 }, 7, "split")).toBe(
        true,
      );
      await save(selected);
    });
    await rename(selected, "moved.tex");
    await render(<Surface lease={selected} />);
    await act(async () => {
      expect(paper.history(false)).toBe(true);
      expect(paper.history(false)).toBe(true);
      expect(selected.getSnapshot().draftSource).toBe(original);
      expect(paper.history(true)).toBe(true);
      expect(paper.history(true)).toBe(true);
      expect(type(2, "Last.?")).toBe(true);
      expect(type(1, "Added.")).toBe(true);
      await save(selected);
    });
    expect(disk.has(path)).toBe(false);
    expect(disk.get("moved.tex")!.source).toBe(tex("First.!\n\nAdded.\n\nLast.?"));
  });

  it("routes pre-rename history inverses to the moved owner after a revision-only save receipt", async () => {
    await using fixture = await setup();

    const original = tex("% exact 😀 bytes\r\nBefore \\textit{original} after.\r\n");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path, {});
    const render = await mount(fixture, <Surface lease={selected} />);
    const history = await act(async () => {
      const result = expectAccepted(replaceVisualText(visual.props!.source, "original", "edited"));
      await save(selected);
      return result;
    });
    expect(history.inverseEdit.physical![0]!.path).toBe(path);
    expect(visual.props!.sourceSnapshot.id).toBe(history.snapshot.id);
    await rename(selected, "history-renamed.tex");
    await render(<Surface lease={selected} />);
    await act(async () => {
      const restored = expectAccepted(undo(history));
      expect(restored.inverseEdit.physical![0]!.path).toBe("history-renamed.tex");
      expect(restored.inverseEdit.physical![0]!.documentId).toBe(selected.documentId);
      await save(selected);
    });
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(writePaths).toEqual([path, "history-renamed.tex"]);
    expect(disk.has(path)).toBe(false);
    expect(disk.get("history-renamed.tex")!.source).toBe(original);
  });

  it("keeps accepted native bytes and undo authority when a render echoes old selected props", async () => {
    await using fixture = await setup();

    const original = tex("Original body.");
    disk.set(path, { source: original, revision: "r1" });
    const selected = acquire(path);
    const render = await mount(fixture, <Surface lease={selected} />);
    const echo = visual.props!.sourceSnapshot;
    const owned = await act(() =>
      expectAccepted(replaceVisualText(echo.source, "Original", "Edited", echo)),
    );
    await render(<Surface lease={selected} echo={echo} />);
    expect(visual.props!.source).toBe(tex("Edited body."));
    expect(visual.props!.sourceSnapshot.id).toBe(owned.snapshot.id);
    await act(() => expect(undo(owned).accepted).toBe(true));
    expect(selected.getSnapshot().draftSource).toBe(original);
    expect(selected.getSnapshot().pending).toBe(false);
    expect(writePaths.length).toBe(0);
  });

  it("keeps the newly included chapter out of root-only recovery before the render catches up", async () => {
    await using fixture = await setup();
    const original = tex("Intro.");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Short.", revision: "c1" });
    await mount(fixture, <Surface lease={acquire(path)} />);
    let loaded!: Promise<boolean>;
    await act(() => {
      loaded = visual.props!.prepareIncludedFiles!(["chapter.tex"]);
    });
    await settle(20);
    expect(await loaded).toBe(true);
    using _quota = refuseProjectFiles(SLOT);
    let checkpointRevision: string | undefined;
    await act(() => {
      const props = visual.props!;
      const result = replaceVisualText(props.source, "Intro.", "Intro.\n\n\\input{chapter}");
      if (!result.accepted) throw new Error(result.reason);
      expect(result.snapshot.source).toContain("Short.");
      props.projectRecovery!.checkpoint(result.snapshot);
      expect(flushVisualDraft(KEY)).toBe(true);
      checkpointRevision = readPersistedVisualDraft(KEY)?.baseRevision;
      const offer = readStartupRecovery(KEY, { source: original }).recovery!;
      expect(offer.source).toContain("Short.");
      expect(canApplyRecovery(offer, original, { source: original, singleFile: true })).toBe(false);
    });
    await settle(5);
    expect(checkpointRevision).toBe(visual.props!.fileRevision);
  });

  it("adds a result to a chapter and its declaration to the root as one edit", async () => {
    await using fixture = await setup();
    const original = tex("Start.\n\n\\input{chapter}");
    const values = "results/fit/values.tex";
    const line = `\\input{${values}}`;
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Ratio", revision: "c1" });
    const root = acquire(path, {});
    const chapter = acquire("chapter.tex", {});
    await mount(fixture, <Surface lease={root} />);
    await settle(20);
    // Placed beside the paper, as the server does before the page includes it.
    disk.set(values, { source: "\\newcommand{\\resultHr}{0.72}\n", revision: "v1" });
    let loaded!: Promise<boolean>;
    await act(() => {
      loaded = visual.props!.prepareIncludedFiles!([values]);
    });
    await settle(20);
    expect(await loaded).toBe(true);
    const open = () => {
      const snapshot = visual.props!.sourceSnapshot;
      return createInkSession(compileScientex(snapshot.source, 0, snapshot.setupSource), snapshot, {
        write: (request) => visual.props!.onEdit(request),
        read: () => visual.props!.readLiveProject!(),
        reveal: () => {},
        projectSelection: true,
      });
    };
    const insert = (session: ReturnType<typeof open>, name = "resultHr") =>
      session.insertSource(
        { point: { block: 1, field: 0, caret: 5 }, end: 5 },
        { name, display: false, packages: [], preamble: line },
        session.current(),
      );
    const drafts = () => [root.getSnapshot().draftSource, chapter.getSnapshot().draftSource];
    const inserted = [
      original.replace("\\begin{document}", `${line}\n\\begin{document}`),
      "Ratio \\resultHr{}",
    ];

    const stale = open();
    await act(() => chapter.change("Ratios", chapter.getSnapshot().editVersion));
    await act(() => expect(insert(stale)).toBe(false));
    expect(drafts()).toEqual([original, "Ratios"]);
    await act(() => chapter.change("Ratio", chapter.getSnapshot().editVersion));

    // The files can be readable and still belong to a run without this output.
    const unready = open();
    await act(() => expect(insert(unready, "resultNew")).toBe(false));
    expect(drafts()).toEqual([original, "Ratio"]);
    expect(unready.paper.history(false)).toBe(false);

    const session = open();
    // Each edit reads the project it leaves once, before any file is written.
    const once = async (edit: () => boolean) => {
      vi.mocked(assembleVisualProject).mockClear();
      await act(() => expect(edit()).toBe(true));
      expect(vi.mocked(assembleVisualProject)).toHaveBeenCalledTimes(1);
    };
    await once(() => insert(session));
    expect(drafts()).toEqual(inserted);
    expect(visual.props!.source).toContain("{0.72}");
    await once(() => session.paper.history(false));
    expect(drafts()).toEqual([original, "Ratio"]);
    await once(() => session.paper.history(true));
    expect(drafts()).toEqual(inserted);
  });

  it("recovers both physical edits before the file timers and retires only after both receipts", async () => {
    await using fixture = await setup();
    const original = tex("Intro.\n\n\\input{chapter}\n\n\\input{other}");
    disk.set(path, { source: original, revision: "r1" });
    disk.set("chapter.tex", { source: "Chapter.", revision: "c1" });
    disk.set("other.tex", { source: "Unchanged.".repeat(3000), revision: "o1" });
    const root = acquire(path);
    const chapter = acquire("chapter.tex");
    await mount(fixture, <Surface lease={root} />);
    await settle(20);
    const before = visual.props!;
    const edit = (from: string, to: string) => {
      const props = visual.props!;
      const result = replaceVisualText(props.source, from, to);
      if (!result.accepted) throw new Error(result.reason);
      // As Visual does before retiring typing or on exit, before the React echo.
      props.projectRecovery!.checkpoint(result.snapshot);
      expect(flushVisualDraft(KEY)).toBe(true);
      return result.snapshot.source;
    };
    await act(() => edit("Intro.", "Root edit."));
    const first = localStorage.getItem(SLOT)!;
    expect(first).toContain("Root edit.");
    expect(first).not.toContain("Unchanged.");
    const edited = await act(() => edit("Chapter.", "Second edit."));
    const second = localStorage.getItem(SLOT)!;
    expect(second).not.toContain("Unchanged.");
    expect(writePaths.length).toBe(0);
    const reload = (value: string) => {
      const key = KEY + "-reload";
      localStorage.setItem("scient:latex-visual-draft:source:" + key, value);
      return readStartupRecovery(key, { source: before.source, project: before.projectRecovery! })
        .recovery;
    };
    expect(reload(first)?.source).toBe(before.source.replace("Intro.", "Root edit."));
    const recovered = reload(second)!;
    expect(recovered.source).toBe(edited);
    expect(
      canApplyRecovery(recovered, before.source, { source: before.source, singleFile: true }),
    ).toBe(false);
    // Reopen after an outside revision. Never mix that text into the recovered book.
    const stale = reload(second.replace("o1", "o2"));
    expect(stale?.source).toBeNull();
    expect(stale?.text).toContain(original.replace("Intro.", "Root edit."));
    expect(stale?.text).toContain("Second edit.");
    expect(readPersistedVisualDraft(KEY)).toMatchObject({
      files: [
        { path, source: original.replace("Intro.", "Root edit."), baseRevision: "r1" },
        { path: "chapter.tex", source: "Second edit.", baseRevision: "c1" },
      ],
    });
    for (const lease of [root, chapter]) {
      await act(() => save(lease));
      await settle(1);
      if (lease === root) expect(localStorage.getItem(SLOT)).toBe(second);
    }
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  /** With a longer file nobody edits, unsaved work is stored file by file, not as one text. */
  function setAlphaAndBeta() {
    const root = tex("Intro alpha.\n\n\\input{chapter}\n\n\\input{long}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Opening beta.\n", revision: "c1" });
    disk.set("long.tex", { source: "Unchanged. ".repeat(200), revision: "l1" });
  }

  // regression: the draft given up for the file's version was offered as unsaved work
  it.each([
    [path, "local"],
    [path, "disk"],
    ["chapter.tex", "local"],
    ["chapter.tex", "disk"],
  ] as const)("offers nothing on reopening after a choice (%s, %s)", async (file, kept) => {
    await using fixture = await setup();
    setAlphaAndBeta();
    const sessions = [acquire(path), acquire("chapter.tex")];
    const lease = sessions[file === path ? 0 : 1]!;
    await mount(
      fixture,
      <>
        <Surface lease={sessions[0]!} />
        <FileRecovery lease={lease} />
      </>,
    );
    await settle(20);
    const word = file === path ? "alpha." : "beta.";
    await act(async () => {
      const edit = replaceVisualText(visual.props!.source, word, `${word} MINE`);
      visual.props!.projectRecovery!.checkpoint(expectAccepted(edit).snapshot);
      expect(flushVisualDraft(KEY)).toBe(true);
    });
    const theirs = disk.get(file)!.source.replace(word, `${word} THEIRS`);
    disk.set(file, { source: theirs, revision: "outside" });
    await act(async () => expect(await lease.flushNow({ stopOnConflict: true })).toBe(false));
    expect(localStorage.getItem(SLOT)).toContain("MINE");
    await act(async () => {
      const chosen =
        kept === "disk" ? lease.resolveWithDisk("outside") : lease.resolveWithLocal("outside");
      if (kept === "local") await acknowledge();
      expect(await chosen).toBe(true);
    });
    await settle(20);
    expect(disk.get(file)!.source.includes("MINE")).toBe(kept === "local");
    flushVisualDraft(KEY);
    const { source, projectRecovery: project } = visual.props!;
    expect(localStorage.getItem(SLOT)).toBeNull();
    expect(readStartupRecovery(KEY, { source, project }).recovery).toBeNull();
  });

  // regression: the choice was skipped while another file was unsaved, and never made up for
  it.each(["per file", "whole book", "queued edit"])(
    "drops only the rejected file and keeps checkpointing the other chapter (%s)",
    async (mode) => {
      await using fixture = await setup();
      setAlphaAndBeta();
      if (mode === "whole book") disk.set("long.tex", { source: "Short.", revision: "l1" });
      const [root, chapter] = [acquire(path), acquire("chapter.tex")];
      await mount(
        fixture,
        <>
          <Surface lease={root} />
          <FileRecovery lease={root} />
        </>,
      );
      await settle(20);
      const editVisual = (from: string, to: string) =>
        act(async () => {
          const edit = replaceVisualText(visual.props!.source, from, to);
          visual.props!.projectRecovery!.checkpoint(expectAccepted(edit).snapshot);
        });
      using quota = mode === "whole book" ? refuseProjectFiles(SLOT) : undefined;
      for (const word of ["alpha.", "beta."]) {
        await editVisual(word, `${word} MINE`);
        expect(flushVisualDraft(KEY)).toBe(true);
      }
      expect(typeof readPersistedVisualDraft(KEY)?.source === "string").toBe(mode === "whole book");
      quota?.mockRestore();
      const queued = mode === "queued edit";
      if (queued) await editVisual("beta. MINE", "beta. MINE queued");
      const theirs = disk.get(path)!.source.replace("alpha.", "alpha. THEIRS");
      disk.set(path, { source: theirs, revision: "outside" });
      await act(async () => expect(await root.flushNow({ stopOnConflict: true })).toBe(false));
      await act(async () => expect(await root.resolveWithDisk("outside")).toBe(true));
      await settle(20);
      expect(chapter.getSnapshot().pending).toBe(true);
      const offered = () => {
        const { source, projectRecovery: project } = visual.props!;
        return readStartupRecovery(KEY, { source, project }).recovery;
      };
      expect(flushVisualDraft(KEY)).toBe(true);
      const kept = queued ? "beta. MINE queued" : "beta. MINE";
      expect(localStorage.getItem(SLOT)).toContain(kept);
      expect(localStorage.getItem(SLOT)).not.toContain("alpha. MINE");
      expect(offered()).toBeNull();
      await editVisual(kept, "beta. NEXT");
      expect(flushVisualDraft(KEY)).toBe(true);
      expect(localStorage.getItem(SLOT)).toContain("beta. NEXT");
      expect(localStorage.getItem(SLOT)).not.toContain("alpha. MINE");
      await act(() => save(chapter));
      await settle(20);
      expect(localStorage.getItem(SLOT)).toBeNull();
      expect(offered()).toBeNull();
    },
  );

  it("clears a stored copy that equals a file with nothing unsaved", async () => {
    await using fixture = await setup();

    disk.set(path, { source: RECOVERED, revision: "r1" });
    localStorage.setItem(SLOT, record);
    await mount(fixture, <Surface lease={acquire(path)} />);
    expect(localStorage.getItem(SLOT)).toBeNull();
  });

  // Keep the receipt pending across act so tests can inspect the in-flight write.
  const beginConfirmation = () =>
    act(() => {
      let completed = false;
      const flushed = visual.props!.flushReferenceEdits!().then((saved) => {
        completed = true;
        return saved;
      });
      return { flushed, completed: () => completed };
    });
  const confirm = (flushed: Promise<boolean>) =>
    act(async () => {
      await acknowledge();
      expect(await flushed).toBe(true);
    });

  it("reference confirmation flushes the selected file's actual session", async () => {
    await using fixture = await setup();

    disk.set(path, { source: tex("File"), revision: "r1" });
    const lease = acquire(path);
    await mount(fixture, <Surface lease={lease} />);
    await act(() => lease.change(tex("Edited"), 0));
    const { flushed, completed } = await beginConfirmation();
    expect(writePaths.length).toBe(1);
    expect(completed()).toBe(false);
    await confirm(flushed);
    expect(completed()).toBe(true);
  });

  it("assembles reference confirmation from selected and included confirmed baselines", async () => {
    await using fixture = await setup();

    const manual = (body: string) =>
      `\\begin{thebibliography}{99}\n\\bibitem{known} ${body}\n\\end{thebibliography}\n`;
    disk.set(path, { source: tex("Root intro.\n\\input{chapter}"), revision: "r1" });
    disk.set("chapter.tex", { source: manual("Original entry"), revision: "c1" });
    const selected = acquire(path);
    const chapter = acquire("chapter.tex");
    await mount(fixture, <Surface lease={selected} />);
    await act(() => chapter.change(manual("Entry A"), 0));
    expect(visual.props!.source).toContain("Entry A");
    expect(visual.props!.confirmedReferenceSource!()).toContain("Original entry");
    const { flushed } = await beginConfirmation();
    await confirm(flushed);
    expect(visual.props!.confirmedReferenceSource!()).toContain("Entry A");
    // An accepted but unconfirmed edit must never be used as publication evidence.
    await act(() => selected.change(tex("Changed root.\n\\input{chapter}"), 0));
    expect(visual.props!.confirmedReferenceSource!()).toContain("Root intro.");
    await act(() => save(selected));
    expect(visual.props!.confirmedReferenceSource!()).toContain("Changed root.");
  });

  it("confirms a saved manual reference in a writable root with a read-only TeX include", async () => {
    await using fixture = await setup();

    disk.set(path, {
      source: tex(
        "\\input{chapter}\n\\begin{thebibliography}{99}\n\\bibitem{known} Original entry\n\\end{thebibliography}",
      ),
      revision: "r1",
    });
    disk.set("chapter.tex", { source: "Read-only chapter.\n", revision: "c1", readOnly: true });
    await openRoot(fixture);
    const before = visual.props!.source;
    const next = before.replace("Original entry", "Updated entry");
    expect(before).toContain("Read-only chapter.");
    expect(visual.props!.confirmedReferenceSource!()).toBe(before);
    await act(() =>
      expect(replaceVisualText(before, "Original entry", "Updated entry").accepted).toBe(true),
    );
    expect(visual.props!.confirmedReferenceSource!()).toBe(before);
    const { flushed } = await beginConfirmation();
    expect(writePaths.length).toBe(1);
    await confirm(flushed);
    const published = visual.props!.confirmedReferenceSource!();
    expect(published).toBe(next);
    expect(bibliographyChangePublished(before, next, published!, "bibitem")).toBe(true);
    expect(disk.get(path)!.source).toContain("Updated entry");
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\n");
    expect(transportsFor("chapter.tex")).toHaveLength(0);
  });

  it("confirms a reference without saving another file's draft it does not prove it reads", async () => {
    await using fixture = await setup();

    // The review's probe: `\input{a}` inside an import may read x/a.tex or a.tex, so neither is
    // shown, and a draft of a.tex in another tab is not the reference's to publish.
    disk.set(path, {
      source: tex(
        "\\import{x/}{b}\n\\begin{thebibliography}{99}\n\\bibitem{known} Entry\n\\end{thebibliography}",
      ).replace("\\begin{document}", "\\usepackage{import}\n\\begin{document}"),
      revision: "r1",
    });
    disk.set("x/b.tex", { source: "\\input{a}\n", revision: "b1" });
    disk.set("x/a.tex", { source: "Inner.\n", revision: "x1" });
    disk.set("a.tex", { source: "Outer.\n", revision: "a1" });
    const selected = acquire(path);
    const candidate = acquire("a.tex");
    await mount(fixture, <Surface lease={selected} />);
    await settle(20);
    await act(() => candidate.change("Outer, edited.\n", 0));
    const { flushed } = await beginConfirmation();
    expect(await flushed).toBe(false);
    expect(writePaths).toEqual([]);
    expect(disk.get("a.tex")!.source).toBe("Outer.\n");
  });

  async function expectRetiredAfterWrite(copy: string) {
    await settle(600);
    expect(writePaths.length).toBe(1);
    expect(localStorage.getItem(SLOT)).toBe(copy);
    await act(async () => acknowledge());
    await settle(20);
    expect(localStorage.getItem(SLOT)).toBeNull();
  }

  it("keeps it when a second view opens while the file's session still has that source unsaved", async () => {
    await using fixture = await setup();

    disk.set(path, { source: tex("File"), revision: "r1" });
    // A first view put the source into the file's session; its write has not returned.
    const first = acquire(path);
    await mount(fixture, <Surface lease={first} />);
    await act(async () => {
      first.change(RECOVERED, first.getSnapshot().editVersion);
    });
    localStorage.setItem(SLOT, record);

    // A second view of the same file shares that session and its unsaved work.
    await mount(fixture, <Surface lease={acquire(path)} />);
    expect(localStorage.getItem(SLOT)).toBe(record);

    // The copy goes only once the write is acknowledged.
    await expectRetiredAfterWrite(record);
  });

  it.each(["single file", "included file"])(
    "advances a second view's checkpoint to the newer edit in a %s",
    async (kind) => {
      await using fixture = await setup();
      const withChapter = kind === "included file";
      disk.set(path, {
        source: tex(
          withChapter ? `${"Unchanged root. ".repeat(30)}\n\n\\input{chapter}` : "Original.",
        ),
        revision: "r1",
      });
      if (withChapter) disk.set("chapter.tex", { source: "Original.", revision: "c1" });
      const chapter = withChapter ? acquire("chapter.tex") : null;
      const firstView = await openRoot(fixture);
      await settle(20);
      const edit = (from: string, to: string) => {
        const props = visual.props!;
        const outcome = expectAccepted(replaceVisualText(props.source, from, to));
        props.projectRecovery!.checkpoint(outcome.snapshot);
        return outcome.snapshot.source;
      };
      const expectCopy = (source: string, chapterSource: string) => {
        const stored = readPersistedVisualDraft(KEY);
        if (withChapter) {
          expect(stored).toMatchObject({
            source: null,
            files: [{ path: "chapter.tex", source: chapterSource }],
          });
        } else expect(stored?.source).toBe(source);
      };
      const first = await act(() => edit("Original.", "First draft."));
      expect(flushVisualDraft(KEY)).toBe(true);
      expectCopy(first, "First draft.");
      const latest = await act(() => edit("First draft.", "Latest draft."));
      expectCopy(first, "First draft.");

      await mount(fixture, <Surface lease={acquire(path)} />);
      const reopened = visual.props!;
      expect(reopened.source).toBe(latest);
      expect(
        readStartupRecovery(KEY, { source: reopened.source, project: reopened.projectRecovery! })
          .recovery,
      ).toBeNull();
      expectCopy(latest, "Latest draft.");
      await act(() => save(chapter ?? firstView));
    },
  );

  it("recovers a detached chapter even when its replacement starts with identical text", async () => {
    await using fixture = await setup();
    const rootSource = tex(`${"Unchanged introduction. ".repeat(20)}\n\n\\input{a}`);
    disk.set(path, { source: rootSource, revision: "r1" });
    disk.set("a.tex", { source: "Original chapter.", revision: "a1" });
    disk.set("b.tex", { source: "Shared chapter.", revision: "b1" });
    acquire("a.tex");
    const root = await openRoot(fixture);
    await settle(20);
    const edit = (from: string, to: string) => {
      const props = visual.props!;
      const outcome = expectAccepted(replaceVisualText(props.source, from, to));
      props.projectRecovery!.checkpoint(outcome.snapshot);
      return outcome.snapshot.source;
    };
    const first = await act(() => edit("Original chapter.", "Shared chapter."));
    expect(flushVisualDraft(KEY)).toBe(true);
    const detached = readPersistedVisualDraft(KEY);
    expect(detached).toMatchObject({
      source: null,
      files: [{ path: "a.tex", source: "Shared chapter." }],
    });

    await act(() => {
      expect(
        root.change(rootSource.replace("\\input{a}", "\\input{b}"), root.getSnapshot().editVersion),
      ).toBe(true);
    });
    await settle(20);
    expect(visual.props!.source).toBe(first);
    const latest = await act(() => edit("Shared chapter.", "New chapter draft."));
    expect(flushVisualDraft(KEY)).toBe(false);
    expect(readPersistedVisualDraft(KEY)).toEqual(detached);

    const reopened = visual.props!;
    expect(reopened.source).toBe(latest);
    expect(
      readStartupRecovery(KEY, { source: latest, project: reopened.projectRecovery! }).recovery,
    ).toMatchObject({ source: null, text: "% a.tex\nShared chapter.", parked: true });
    const replacement = readPersistedVisualDraft(KEY);
    expect(replacement?.baseRevision).toContain("b.tex");
    if (replacement?.source === null) {
      expect(replacement.files).toContainEqual({
        path: "b.tex",
        source: "New chapter draft.",
        baseRevision: "b1",
      });
    } else expect(replacement?.source).toBe(latest);
  });

  it("keeps it when an included file returns while its session has unsaved work", async () => {
    await using fixture = await setup();

    const withChapter = tex("Root intro.\n\n\\input{chapter}");
    const withoutChapter = tex("Root intro.");
    const unsaved = "Chapter text, not saved yet.\n";
    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const assembled = assembleVisualProject(
      path,
      new Map([
        [path, { contents: withChapter, revision: "r1", truncated: false }],
        ["chapter.tex", { contents: unsaved, revision: "c1", truncated: false }],
      ]),
    ).source;
    const copy = JSON.stringify({ source: assembled, baseRevision: "r1" });

    // The project shows the chapter, then the include is removed and the
    // project lets go of the chapter's session.
    const render = await mount(fixture, <FixedSurface source={withChapter} />);
    await settle(20);
    await render(<FixedSurface source={withoutChapter} />);

    // Meanwhile another view of the chapter types into its session.
    const chapter = acquire("chapter.tex");
    await act(async () => {
      chapter.change(unsaved, chapter.getSnapshot().editVersion);
    });
    localStorage.setItem(SLOT, copy);

    // The include returns, with the chapter's work still unsaved.
    await render(<FixedSurface source={withChapter} />);
    await settle(20);
    expect(localStorage.getItem(SLOT)).toBe(copy);

    await expectRetiredAfterWrite(copy);
  });

  it("does not open a second saver for an included file another view already has open", async () => {
    await using fixture = await setup();

    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const chapter = acquire("chapter.tex");
    await mount(fixture, <FixedSurface source={tex("Root intro.\n\n\\input{chapter}")} />);
    await settle(20);
    // One transport for the chapter: the project joined the session that was there.
    expect(transportsFor("chapter.tex")).toHaveLength(1);
    expect(chapter.getSnapshot().draftSource).toBe("Chapter text.\n");
  });

  function proseRequest(from: string, to: string) {
    const { source, sourceSnapshot: snapshot } = visual.props!;
    const { projection, content } = project(source);
    const node = walk(content).find((node) => node.type === "text" && node.text === from);
    if (!node) throw new Error("Missing fixture prose: " + from);
    node.text = to;
    const change = applyLatexVisualDocumentChange(source, projection, content);
    if (!change) throw new Error("The prose edit was refused before the project saw it");
    return { snapshot, edit: change.edit };
  }

  async function applyProse(request: LatexVisualEditRequest) {
    const outcome = await act(() => visual.props!.onEdit(request));
    expect(outcome).toMatchObject({ accepted: true });
    if (!outcome.accepted) throw new Error(outcome.reason);
    return outcome;
  }

  async function openChapter(fixture: AsyncDisposableStack, original = "Ending.") {
    const root = tex("Root intro.\n\n\\input{chapter}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: original, revision: "c1" });
    const chapter = acquire("chapter.tex");
    await mount(fixture, <Surface lease={chapter} root={path} />);
    await settle(20);
    return { root, chapter };
  }

  describe("typing at the very edge of a chapter opened through its root", () => {
    it.for(chapterEdges)(
      "%j %s reaches the chapter's own session",
      async ([original, side, expected]) => {
        await using fixture = await setup();

        const { root, chapter } = await openChapter(fixture, original);
        expect(visual.props!.source).toContain("Ending.");
        const request = proseRequest(
          "Ending.",
          side === "append" ? "Ending. More." : "New Ending.",
        );
        const history = await applyProse(request);
        expect(chapter.getSnapshot().draftSource).toBe(expected);
        expect(disk.get(path)!.source).toBe(root);

        await act(() => expect(undo(history).accepted).toBe(true));
        expect(chapter.getSnapshot().draftSource).toBe(original);
        // The same bytes again do not revive the first request: its version has passed.
        await act(() => expect(visual.props!.onEdit(request).accepted).toBe(false));
        expect(chapter.getSnapshot().draftSource).toBe(original);
      },
    );
  });

  it("takes each keystroke typed at a newline-free chapter end, with no error or root draft", async () => {
    await using fixture = await setup();

    const { root, chapter } = await openChapter(fixture);
    // The reported run kept " M" and dropped "ore.": each part is its own request, from the
    // snapshot the previous one left.
    let typed = "Ending.";
    for (const keystroke of [" M", "o", "re."]) {
      await applyProse(proseRequest(typed, typed + keystroke));
      typed += keystroke;
      expect(chapter.getSnapshot().draftSource).toBe(typed);
      expect(visual.props!.sourceError).toBeNull();
    }
    // Only the chapter changed: the root's own session holds no draft.
    expect(acquire(path).getSnapshot().draftSource).toBe(root);
    expect(disk.get(path)!.source).toBe(root);
  });

  it("assembles the project once for each accepted keystroke", async () => {
    await using fixture = await setup();

    const { chapter } = await openChapter(fixture);
    const request = proseRequest("Ending.", "Ending. More.");
    vi.mocked(assembleVisualProject).mockClear();
    await act(() => {
      visual.props!.onEdit(request);
    });
    await settle(20);
    expect(chapter.getSnapshot().draftSource).toBe("Ending. More.");
    // The accepted edit assembles the result; the render that follows reuses it.
    expect(vi.mocked(assembleVisualProject)).toHaveBeenCalledTimes(1);
  });

  describe("editing an included file from the root's Visual view", () => {
    const root = tex("Root intro.\n\n\\input{chapter}");
    const edited = (from: string, to: string) => visual.props!.source.replace(from, to);
    async function showChapter(fixture: AsyncDisposableStack, source: string, chapter: string) {
      disk.set("chapter.tex", { source: chapter, revision: "c1" });
      await mount(fixture, <FixedSurface source={source} />);
      await settle(20);
    }

    async function mountRootWithChapter(fixture: AsyncDisposableStack) {
      await showChapter(fixture, root, "Chapter text.\n");
      expect(visual.props!.source).toContain("Chapter text.");
    }

    function format(edit: LatexVisualEditRequest["edit"], quiet = false) {
      return act(
        () =>
          visual.props!.onEdit({
            snapshot: visual.props!.sourceSnapshot,
            edit,
            ...(quiet ? { quiet } : {}),
          }).accepted,
      );
    }

    it("refuses a root declaration plus chapter edit before changing either file", async () => {
      await using fixture = await setup();
      await mountRootWithChapter(fixture);

      const chapter = acquire("chapter.tex");
      const before = visual.props!.source;
      const snapshot = visual.props!.sourceSnapshot;
      const chapterAt = before.indexOf("Chapter text.");
      await act(async () => {
        expect(
          visual.props!.onEdit({
            snapshot,
            edit: {
              source: before,
              patches: [
                {
                  start: chapterAt,
                  end: chapterAt + "Chapter text.".length,
                  expected: "Chapter text.",
                  replacement: "Chapter text, edited.",
                },
              ],
              root: addPackage(root, "amsmath"),
            },
          }).accepted,
        ).toBe(false);
      });
      expect(chapter.getSnapshot().draftSource).toBe("Chapter text.\n");
      expect(visual.props!.source).toBe(before);
      expect(writePaths.length).toBe(0);
    });

    it("keeps a refused quiet edit out of the project's error state", async () => {
      await using fixture = await setup();

      // A typed prefix's conversion of a paragraph that continues into the chapter.
      const root = tex("Alpha \\input{chapter}");
      await showChapter(fixture, root, "Beta.");
      const chapter = acquire("chapter.tex");
      const source = visual.props!.source;
      const from = source.indexOf("Alpha");
      const to = source.indexOf("Beta.") + "Beta.".length;
      expect(visual.props!.resolveSourceOwner!(source, from, to)).toBeNull();
      const edit = latexBlockReplacement(source, from, to, `\\section{${source.slice(from, to)}}`);
      expect(await format(edit, true)).toBe(false);
      expect(visual.props!.sourceError).toBeNull();
      expect(chapter.getSnapshot().draftSource).toBe("Beta.");
      expect(visual.props!.source).toBe(source);
      // The same edit asked for directly is still reported.
      expect(await format(edit)).toBe(false);
      expect(visual.props!.sourceError).toContain("included-file boundaries");
    });

    it("refuses one formatting range across two copies of a chapter, and takes it within one", async () => {
      await using fixture = await setup();

      const root = tex("\\input{chapter}\n\n\\input{chapter}");
      await showChapter(fixture, root, "Alpha.\n\nBeta.");
      const chapter = acquire("chapter.tex");
      const source = visual.props!.source;
      const wrap = (from: number, to: number) =>
        latexBlockReplacement(
          source,
          from,
          to,
          `\\begin{flushleft}\n${source.slice(from, to)}\n\\end{flushleft}`,
        );
      // From the first Beta to the second Alpha: one file, two occurrences.
      const firstBeta = source.indexOf("Beta.");
      const secondAlpha = source.indexOf("Alpha.", firstBeta);
      const across = { from: firstBeta, to: secondAlpha + "Alpha.".length };
      expect(visual.props!.resolveSourceOwner!(source, across.from, across.to)).toBeNull();
      expect(await format(wrap(across.from, across.to), true)).toBe(false);
      expect(chapter.getSnapshot().draftSource).toBe("Alpha.\n\nBeta.");
      expect(visual.props!.sourceError).toBeNull();

      const within = { from: firstBeta, to: firstBeta + "Beta.".length };
      expect(visual.props!.resolveSourceOwner!(source, within.from, within.to)).toMatchObject({
        path: "chapter.tex",
        from: "Alpha.\n\n".length,
        to: "Alpha.\n\nBeta.".length,
      });
      expect(await format(wrap(within.from, within.to))).toBe(true);
      expect(chapter.getSnapshot().draftSource).toBe(
        "Alpha.\n\n\\begin{flushleft}\nBeta.\n\\end{flushleft}",
      );
    });

    it("keeps the project's recovery copy until that file's save lands", async () => {
      await using fixture = await setup();
      await mountRootWithChapter(fixture);

      // The Visual editor stores its copy when an edit is accepted; the project
      // must not retire it in the same update, before the session reports pending.
      let accepted = false;
      const previousSourceKey = projectState.current.sourceKey;
      await act(async () => {
        const next = edited("Chapter text.", "Chapter text, edited.");
        accepted = replaceVisualText(
          visual.props!.source,
          "Chapter text.",
          "Chapter text, edited.",
        ).accepted;
        localStorage.setItem(SLOT, JSON.stringify({ source: next, baseRevision: "r1" }));
      });
      expect(accepted).toBe(true);
      expect(projectState.current.sourceKey).not.toBe(previousSourceKey);
      expect(localStorage.getItem(SLOT)).not.toBeNull();
      await settle(600);
      expect(writePaths.length).toBe(1);
      expect(localStorage.getItem(SLOT)).not.toBeNull();
      await act(async () => acknowledge());
      await settle(20);
      expect(localStorage.getItem(SLOT)).toBeNull();
    });

    it("refuses an edit made on text another view has since changed", async () => {
      await using fixture = await setup();
      await mountRootWithChapter(fixture);

      const chapter = acquire("chapter.tex");
      const stale = visual.props!.source;
      // The same tick: the project has not rendered the other view's edit yet.
      let accepted = true;
      await act(async () => {
        chapter.change("Chapter text, from its own tab.\n", chapter.getSnapshot().editVersion);
        accepted = replaceVisualText(stale, "Chapter text.", "Visual.").accepted;
      });
      expect(accepted).toBe(false);
      expect(chapter.getSnapshot().draftSource).toBe("Chapter text, from its own tab.\n");
    });
  });

  it.each([path, "one.tex"])(
    "takes edits in every file while %s waits on a conflict, and leaves that file as it is",
    async (held) => {
      await using fixture = await setup();
      disk.set(path, { source: tex("Root.\n\n\\input{one}\n\n\\input{two}"), revision: "r1" });
      disk.set("one.tex", { source: "One.\n", revision: "o1" });
      disk.set("two.tex", { source: "Two.\n", revision: "t1" });
      await openRoot(fixture);
      await settle(20);
      const [conflicted, other] = [acquire(held), acquire("two.tex")];
      const passage = held === path ? "Root" : "One";
      await editCurrent(`${passage}.`, `${passage}, mine.`);
      const theirs = disk.get(held)!.source.replace(`${passage}.`, `${passage}, theirs.`);
      disk.set(held, { source: theirs, revision: "outside" });
      // Preparing a build saves every file, and stops at the first conflict.
      await act(async () => {
        expect(await conflicted.flushNow({ stopOnConflict: true })).toBe(false);
      });
      await settle(2000);
      const conflict = { externalSource: theirs, externalRevision: "outside" };
      expect(conflicted.getSnapshot().conflict).toEqual(conflict);

      await editCurrent("Two.", "Two, edited.");
      await act(() => save(other));
      expect(disk.get("two.tex")!.source).toBe("Two, edited.\n");
      expect(conflicted.getSnapshot().conflict).toEqual(conflict);

      await editCurrent(`${passage}, mine.`, `${passage}, mine too.`);
      const mine = theirs.replace("theirs", "mine too");
      expect(conflicted.getSnapshot().draftSource).toBe(mine);
      await settle(5000);
      expect(disk.get(held)!.source).toBe(theirs);
      expect(conflicted.getSnapshot()).toMatchObject({ conflict, draftSource: mine });
    },
  );

  it("opens around a chapter that is not there and a file of the TeX distribution", async () => {
    await using fixture = await setup();

    // The review's probe and the lab manual's `\input epsf`: TeX's own epsf.tex is not a file
    // of the project. Both commands stay in place; the rest of the document opens.
    const root = tex("\\input epsf\nBefore.\n\n\\input{gone}\n\n\\input{chapter}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Chapter.\n", revision: "c1" });
    await openRoot(fixture);
    expect(visual.props?.source).toBe(root.replace("\\input{chapter}", "Chapter.\n"));
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
  });

  it("lets a clean chapter deleted on disk go and keeps the rest editable", async () => {
    await using fixture = await setup();

    // The review's probe: a chapter is there, then deleted, then back.
    const root = tex("Before.\n\n\\input{a}\n\n\\input{b}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: "Chapter.\n", revision: "a1" });
    disk.set("a", { source: "Bare.\n", revision: "x1" });
    disk.set("b.tex", { source: "Second.\n", revision: "b1" });
    await openRoot(fixture);
    expect(visual.props?.source).toContain("Chapter.");
    // Deleted: the next file TeX tries is read; the rest stays editable.
    await changed(() => disk.delete("a.tex"));
    expect(visual.props?.source).not.toContain("Chapter.");
    expect(visual.props?.source).toContain("Bare.");
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
    await editCurrent("Second.", "Edited.");
    // With no file left, the command stays in place.
    await changed(() => disk.delete("a"));
    expect(visual.props?.source).toContain("\\input{a}");
    expect(visual.props?.disabled).toBe(false);
    // Back again, it is read again and opens a session of its own.
    await changed(() => disk.set("a.tex", { source: "Restored.\n", revision: "a2" }));
    expect(visual.props?.source).toContain("Restored.");
    await editCurrent("Restored.", "Again.");
  });

  it("keeps chapter owners while other chapters are still arriving", async () => {
    await using fixture = await setup();
    disk.set(path, { source: tex("\\input{a}\n\n\\input{b}"), revision: "r1" });
    disk.set("a.tex", { source: "First.", revision: "a1" });
    disk.set("b.tex", { source: "Second.", revision: "b1" });
    const second = Promise.withResolvers<void>();
    const open = markdownPersistenceRegistry.open.bind(markdownPersistenceRegistry);
    const requested = new Set<string>();
    using opens = vi
      .spyOn(markdownPersistenceRegistry, "open")
      .mockImplementation(async (target, owner) => {
        // Bound a regression that otherwise keeps opening alternate chapters forever.
        if (requested.has(target.relativePath)) throw new Error("Repeated admission");
        requested.add(target.relativePath);
        if (target.relativePath === "b.tex") await second.promise;
        return open(target, owner);
      });
    await mount(fixture, <Surface lease={acquire(path)} />);
    await settle(5);
    expect(visual.props).toBeNull();
    second.resolve();
    await settle(5);
    expect(visual.props?.source).toContain("First.");
    expect(visual.props?.source).toContain("Second.");
    expect(opens).toHaveBeenCalledTimes(2);
  });

  it("opens no session for a chapter past the text limit", async () => {
    await using fixture = await setup();

    const root = tex("\\input{a}\n\n\\input{b}\n\n\\input{c}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: `${"x".repeat(3_990_000)}\n`, revision: "a1" });
    disk.set("b.tex", { source: "Too much.\n".repeat(2_000), revision: "b1" });
    disk.set("c.tex", { source: "Small.\n", revision: "c1" });
    await openRoot(fixture);
    expect(visual.props?.source).toContain("\\input{b}");
    expect(visual.props?.disabled).toBe(false);
    // A session no one holds is let go after a while; the shown chapter's is held.
    await settle(60_001);
    const has = (file: string) =>
      markdownPersistenceRegistry.has({ environmentId, cwd, relativePath: file });
    expect(has("a.tex")).toBe(true);
    expect(has("b.tex")).toBe(false);
  });

  it("keeps a deleted chapter's unsaved text", async () => {
    await using fixture = await setup();

    const root = tex("Before.\n\n\\input{a}\n\nAfter.");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: "Chapter.\n", revision: "a1" });
    await openRoot(fixture);
    await editCurrent("Chapter.", "Draft.");
    await changed(() => disk.delete("a.tex"));
    expect(visual.props?.source).toContain("Draft.");
  });

  it("reads a package created after the document opened", async () => {
    await using fixture = await setup();

    // The review's probe: notes.sty is not there when the document opens, then is created.
    const root =
      "\\documentclass{article}\n\\usepackage{notes}\n\\begin{document}\n$\\myop$\n\\end{document}";
    disk.set(path, { source: root, revision: "r1" });
    await openRoot(fixture);
    expect(visual.props?.sourceSnapshot.setupSource).not.toContain("\\newcommand");
    await changed(() =>
      disk.set("notes.sty", { source: "\\newcommand{\\myop}{x}\n", revision: "n1" }),
    );
    expect(visual.props?.sourceSnapshot.setupSource).toContain("\\newcommand{\\myop}{x}");
  });

  it("opens a sibling subfile inside its root and saves an edit to it", async () => {
    await using fixture = await setup();

    // The review's probe: \subfile{a} with a.tex beside the root.
    const root = tex("Before.\n\n\\subfile{a}\n\nAfter.").replace(
      "\\begin{document}",
      "\\usepackage{subfiles}\n\\begin{document}",
    );
    const chapter =
      "\\documentclass[main]{subfiles}\n\\begin{document}\nChapter text.\n\\end{document}\n";
    disk.set(path, { source: root, revision: "r1" });
    disk.set("a.tex", { source: chapter, revision: "a1" });
    const selected = await openRoot(fixture);
    await settle(20);
    expect(visual.props?.source).toContain("Chapter text.");
    expect(visual.props?.source).not.toContain("\\subfile{a}");

    await applyProse(proseRequest("Chapter text.", "Chapter words."));
    expect(acquire("a.tex").getSnapshot().draftSource).toBe(
      chapter.replace("Chapter text.", "Chapter words."),
    );
    expect(selected.getSnapshot().draftSource).toBe(root);
  });

  it("opens a chapter no document is found for on its own, its includes in place", async () => {
    await using fixture = await setup();

    // Two documents include the chapter, with different preambles: no root is chosen. TeX's
    // directory is not known, so \input{other} could be either file.
    const chapter = "\\section{Sequences}\nA sequence.\n\n\\input{other}\n";
    disk.set("chapters/seq.tex", { source: chapter, revision: "s1" });
    disk.set("chapters/other.tex", { source: "Near.\n", revision: "o1" });
    disk.set("other.tex", { source: "Far.\n", revision: "o2" });
    const selected = acquire("chapters/seq.tex");
    await mount(fixture, <Surface lease={selected} root={null} />);
    await settle(20);
    expect(visual.props?.source).toBe(chapter);
    expect(visual.props?.disabled).toBe(false);

    await applyProse(proseRequest("A sequence.", "A real sequence."));
    expect(selected.getSnapshot().draftSource).toBe(
      chapter.replace("A sequence.", "A real sequence."),
    );
  });

  /** The real page over the real project writer: only the workspace is synthetic. */
  async function openPage(fixture: AsyncDisposableStack, file: string, root: string | null) {
    vi.useRealTimers();
    visual.real = true;
    const { formattingRowVisible } = getClientSettings();
    await updateClientSettings({ formattingRowVisible: true });
    fixture.defer(async () => {
      visual.real = false;
      await updateClientSettings({ formattingRowVisible });
    });
    const lease = acquire(file);
    await mount(
      fixture,
      <div data-partial-page style={{ width: 960, height: 640 }}>
        <Surface lease={lease} root={root} />
      </div>,
    );
    const host = document.querySelector<HTMLElement>("[data-partial-page]")!;
    const find = () => host.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea");
    await expect.poll(find, { timeout: 8000 }).toBeTruthy();
    const input = find()!;
    return {
      input,
      draft: () => lease.getSnapshot().draftSource,
      button: (label: string) =>
        host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!,
      /** Places the caret after the field's text, tabbing down the page or back up. */
      async focus(text: string, key = "{Tab}") {
        input.focus();
        for (let step = 0; input.value !== text && step < 4; step++) await userEvent.keyboard(key);
        expect(input.value).toBe(text);
        await userEvent.keyboard("{End}");
      },
    };
  }

  it("types on the page of a chapter opened alone, its include left as source", async () => {
    await using fixture = await setup();

    const chapter = "\\section{Sequences}\n\nA sequence.\n\n\\input{other}\n";
    disk.set("chapters/seq.tex", { source: chapter, revision: "s1" });
    disk.set("chapters/other.tex", { source: "Near.\n", revision: "o1" });
    disk.set("other.tex", { source: "Far.\n", revision: "o2" });
    const { input, draft, button, focus } = await openPage(fixture, "chapters/seq.tex", null);
    expect(visual.props!.projectIncomplete).toBe(true);
    expect(input.readOnly).toBe(false);

    await focus("A sequence.");
    await userEvent.keyboard(" More");
    const edited = chapter.replace("A sequence.", "A sequence. More");
    expect(draft()).toBe(edited);
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(draft()).toBe(chapter);
    await userEvent.keyboard("{Control>}y{/Control}");
    expect(draft()).toBe(edited);

    // The toolbar offers the same undo and no command that changes structure.
    await expect.poll(() => button("Undo").disabled).toBe(false);
    expect(button("Text").disabled).toBe(true);
    button("Undo").click();
    await expect.poll(draft).toBe(chapter);

    // Enter would make a paragraph, and a heading's text is a command's argument.
    await focus("A sequence.");
    await userEvent.keyboard("{ArrowLeft}{Enter}");
    expect(draft()).toBe(chapter);
    await focus("Sequences", "{Shift>}{Tab}{/Shift}");
    await userEvent.keyboard("x");
    expect(draft()).toBe(chapter);
    // What was typed is held, not lost, and the page works on once it is dismissed.
    expect(input.value).toBe("Sequencesx");
    await userEvent.keyboard("{Escape}");
    await focus("A sequence.");
    await userEvent.keyboard("!");
    expect(draft()).toBe(chapter.replace("A sequence.", "A sequence.!"));
  });

  it("keeps the page read-only when which text TeX reads is not known", async () => {
    await using fixture = await setup();

    const root = tex("Before.\n\n\\fi\n\n\\input{other}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("other.tex", { source: "Other.\n", revision: "o1" });
    const { input, draft } = await openPage(fixture, path, path);
    expect(visual.props!.projectIncomplete).toBe(true);
    expect(input.readOnly).toBe(true);
    input.focus();
    await userEvent.keyboard("{Tab}x");
    expect(draft()).toBe(root);
  });

  it("opens around a chapter it may not read, never reading another file in its place", async () => {
    await using fixture = await setup();

    // TeX would read locked.tex, not the bare `locked` it tries after a missing one.
    const root = tex("Before.\n\n\\input{locked}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("locked.tex", { source: "Locked.\n", revision: "l1" });
    disk.set("locked", { source: "Elsewhere.\n", revision: "e1" });
    denied.add("locked.tex");
    await openRoot(fixture);
    await settle(20);
    expect(visual.props?.source).toBe(root);
    expect(visual.props?.disabled).toBe(false);
    expect(visual.props?.sourceError).toBeNull();
  });

  it("keeps the includes in place when a package of the document may not be read", async () => {
    await using fixture = await setup();

    // The review's probe: the package may set a search path, so `\input{a}` may not be a.tex.
    const root = tex("Before.\n\n\\input{a}").replace(
      "\\begin{document}",
      "\\usepackage{notes}\n\\begin{document}",
    );
    disk.set(path, { source: root, revision: "r1" });
    disk.set("notes.sty", { source: "\\def\\input@path{{shared/}}\n", revision: "n1" });
    disk.set("a.tex", { source: "Wrong.\n", revision: "a1" });
    disk.set("shared/a.tex", { source: "Right.\n", revision: "s1" });
    denied.add("notes.sty");
    await openRoot(fixture);
    await settle(20);
    expect(visual.props?.source).toContain("\\input{a}");
    expect(visual.props?.source).not.toMatch(/Wrong\.|Right\./u);
  });

  it("opens a file on its own when the document chosen for it never reaches it", async () => {
    await using fixture = await setup();

    // The review's probe: a bare `\input a` in skipped text named main.tex as the document.
    disk.set(path, { source: tex("Other book.\n\\iffalse\n\\input a\n\\fi"), revision: "r1" });
    disk.set("a.tex", { source: "My chapter.\n", revision: "a1" });
    const selected = acquire("a.tex");
    await mount(fixture, <Surface lease={selected} root={path} />);
    await settle(20);
    expect(visual.props?.source).toBe("My chapter.\n");
    expect(visual.props?.disabled).toBe(false);
  });

  it("still saves and builds after an include is removed", async () => {
    await using fixture = await setup();

    disk.set("chapter.tex", { source: "Chapter text.\n", revision: "c1" });
    const render = await mount(
      fixture,
      <FixedSurface source={tex("Root intro.\n\n\\input{chapter}")} />,
    );
    await settle(20);
    expect(await saveProject.current!()).toBe(true);
    await render(<FixedSurface source={tex("Root intro.")} />);
    await settle(20);
    // The project keeps the chapter's last text, not a session it has let go of.
    expect(await saveProject.current!()).toBe(true);
  });

  it("shows an included file of another kind without taking over its saving", async () => {
    await using fixture = await setup();

    disk.set("data.txt", { source: "Plain data.\n", revision: "d1" });
    const render = await mount(
      fixture,
      <FixedSurface source={tex("Root intro.\n\n\\input{data.txt}")} />,
    );
    await settle(20);
    expect(visual.props!.source).toContain("Plain data.");
    // Text its own editor has not saved yet is not part of this document.
    optimistic.set("data.txt", "Typed elsewhere, unsaved.\n");
    await render(<FixedSurface source={tex("Root intro.\n\n\\input{data.txt}")} />);
    expect(visual.props!.source).toContain("Plain data.");
    expect(visual.props!.source).not.toContain("Typed elsewhere");
    // No session: opened on its own, the file is saved by the generic editor alone.
    expect(transportsFor("data.txt")).toHaveLength(0);
    let accepted = true;
    await act(async () => {
      accepted = replaceVisualText(visual.props!.source, "Plain data.", "Edited data.").accepted;
    });
    expect(accepted).toBe(false);
    expect(disk.get("data.txt")!.source).toBe("Plain data.\n");
  });

  it.each(["\\input{chapter}", "\\include{gone}"])(
    "releases shared history after project discovery settles for %s",
    async (addition) => {
      await using fixture = await setup();
      const root = tex("Intro.\n\n\\input{chapter}");
      disk.set(path, { source: root, revision: "r1" });
      disk.set("chapter.tex", { source: "Chapter.\n", revision: "c1" });
      const lease = acquire(path, {});
      const history = new SourceSessionHistory(lease);
      await mount(fixture, <Surface lease={lease} history={history} />);
      await settle(20);
      expect(visual.props!.sourceOwner).toBeDefined();
      history.registerHistory(() => true);
      history.registerHistory(null);
      expect(history.ownsHistory).toBe(true);
      await act(async () => {
        expect(
          lease.change(
            tex("Intro.\n\n\\input{chapter}\n" + addition),
            lease.getSnapshot().editVersion,
          ),
        ).toBe(true);
      });
      await settle(20);
      expect(visual.props!.sourceOwner).toBeUndefined();
      expect(history.historyState()).toEqual({ shared: false, generation: 1 });
    },
  );
  it("updates repeated appearances from one native edit and undoes exact bytes before rendering", async () => {
    await using fixture = await setup();

    const root = tex("Root intro.\n\n\\input{chapter}\n\\input{chapter}");
    const original = "Before \\textit{original} after.\r\n";
    disk.set("chapter.tex", { source: original, revision: "c1" });
    await mount(fixture, <FixedSurface source={root} />);
    const chapter = acquire("chapter.tex");
    const before = visual.props!.source;
    await act(async () => {
      const first = expectAccepted(replaceVisualText(before, "original", "edited"));
      expect(first.snapshot.source).toBe(before.replaceAll("original", "edited"));
      expect(chapter.getSnapshot().draftSource).toBe(original.replace("original", "edited"));
      expect(undo(first).accepted).toBe(true);
    });
    expect(chapter.getSnapshot().draftSource).toBe(original);
    expect(visual.props!.source).toBe(before);
    expect(writePaths.length).toBe(0);
  });

  it("saves only the mixed chapter after changing its second appearance", async () => {
    await using fixture = await setup();
    const root = tex("Root intro.\n\n\\input{chapter}\n\\input{chapter}");
    const original =
      "\\section{Data}\r\nOriginal. $x^2$\r\n\r\n\\begin{tabular}{cc}A & B\\end{tabular}\r\n\r\n\\mystery{keep} % exact\r\n";
    disk.set("chapter.tex", { source: original, revision: "c1" });
    await mount(fixture, <FixedSurface source={root} />);
    const chapter = acquire("chapter.tex");
    const before = visual.props!.source;
    const start = before.lastIndexOf("Original.");
    expect(start).toBeGreaterThan(before.indexOf("Original."));
    const patch = latexOwnedSourcePatch(before, start, start + 9, "Edited.");
    if (!patch) throw new Error("Missing second occurrence");
    await act(async () => {
      const result = expectAccepted(
        visual.props!.onEdit({
          snapshot: visual.props!.sourceSnapshot,
          edit: { source: before, patches: [patch] },
        }),
      );
      expect(result.snapshot.source).toBe(before.replaceAll("Original.", "Edited."));
      await save(chapter);
    });
    expect(writePaths).toEqual(["chapter.tex"]);
    expect(disk.get("chapter.tex")!.source).toBe(original.replace("Original.", "Edited."));
    expect(visual.props!.source).toBe(before.replaceAll("Original.", "Edited."));
  });

  it("edits a raw included block at native offsets without rewriting root or neighboring source", async () => {
    await using fixture = await setup();

    const root = tex("Root intro.\n\n\\input{chapter}");
    const original = "% keep 😀 comment\r\n\\unknown{original}\r\n";
    disk.set("chapter.tex", { source: original, revision: "c1" });
    await mount(fixture, <FixedSurface source={root} />);
    const chapter = acquire("chapter.tex");
    await act(async () => {
      expect(
        replaceVisualText(visual.props!.source, "\\unknown{original}", "\\unknown{edited}")
          .accepted,
      ).toBe(true);
    });
    expect(chapter.getSnapshot().draftSource).toBe(original.replace("original", "edited"));
    expect(visual.props!.source).toBe(
      root.replace("\\input{chapter}", original.replace("original", "edited")),
    );
  });

  it("edits native root declarations with a read-only include and restores exact source on undo", async () => {
    await using fixture = await setup();

    const root = tex("Root intro.\n\n\\input{chapter}");
    disk.set(path, { source: root, revision: "r1" });
    disk.set("chapter.tex", { source: "Read-only chapter.\n", revision: "c1", readOnly: true });
    const selected = await openRoot(fixture);
    const snapshot = visual.props!.sourceSnapshot;
    await act(async () => {
      const first = visual.props!.onEdit({
        snapshot,
        edit: {
          source: snapshot.source,
          patches: [],
          root: addPackage(root, "xcolor"),
        },
      });
      expect(first.accepted).toBe(true);
      if (!first.accepted) throw new Error("Owned root fixture edit refused");
      expect(selected.getSnapshot().draftSource).toBe(
        root.replace("\\begin{document}", "\\usepackage{xcolor}\n\\begin{document}"),
      );
      expect(undo(first).accepted).toBe(true);
    });
    expect(selected.getSnapshot().draftSource).toBe(root);
    expect(disk.get("chapter.tex")!.source).toBe("Read-only chapter.\n");
    expect(writePaths.length).toBe(0);
  });
});
