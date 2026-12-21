import { EnvironmentId, type ProjectReadFileResult } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { reconcileMarkdown, type MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import {
  applyExactSourcePatches,
  DocumentPersistenceCoordinator,
  type DocumentSourceChange,
} from "@scientfactory/scient-document";
import type { MarkdownPersistenceTransport } from "./markdownPersistenceTransport";
import type {
  MarkdownDraftCheckpoint,
  MarkdownDraftCheckpointStore,
} from "./markdownDraftCheckpoint";

import {
  coordinatorHistoryLeaseMembers,
  documentReconcileStrategy,
  documentTracksSourceChanges,
  keepBothVersions,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceTarget,
  reconcileMarkdownDocument,
} from "./markdownPersistenceRegistry";

const target: MarkdownPersistenceTarget = {
  environmentId: EnvironmentId.make("synthetic-environment"),
  cwd: "/synthetic-workspace",
  relativePath: "notes.md",
};

function setup(
  contents: string,
  options: ConstructorParameters<typeof MarkdownPersistenceRegistry>[0] = {},
) {
  let source = contents;
  let revision = "r0";
  const values = new Map<string, MarkdownDraftCheckpoint>();
  const store: MarkdownDraftCheckpointStore = {
    read: async (key) => values.get(key),
    replace: async (key, expected, next) => {
      if (values.get(key)?.token !== expected) return false;
      if (next) values.set(key, next);
      else values.delete(key);
      return true;
    },
  };
  const transport: MarkdownPersistenceTransport = {
    write: vi.fn(async (intent: MarkdownSaveIntent) => {
      if (intent.expectedRevision !== revision) throw "conflict";
      source = intent.source;
      revision = `r${source.length}-${Math.random()}`;
      return { revision };
    }),
    read: vi.fn(async () => ({ source, revision })),
    classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
    subscribe: vi.fn(() => vi.fn()),
    project: vi.fn(),
  };
  const registry = new MarkdownPersistenceRegistry({
    keepLocalOverConflicts: false,
    checkpointStore: store,
    createTransport: () => transport,
    debounceMs: 250,
    ...options,
  });
  const initial: ProjectReadFileResult = {
    relativePath: target.relativePath,
    contents,
    revision,
    byteLength: contents.length,
    truncated: false,
  };
  return {
    registry,
    transport,
    initial,
    disk: () => source,
    /** Someone else writes the file. */
    setDisk: (next: string) => {
      source = next;
      revision = `outside-${next.length}`;
    },
  };
}

describe("Markdown document history through leases", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shares one history between the Source and Rendered leases of a document", () => {
    const { registry, initial } = setup("Intro\r\n\r\nBody text.\r\n");
    const owner = {};
    const rendered = registry.acquire(target, initial, undefined, owner)!;
    const source = registry.acquire(target, null, undefined, owner)!;
    rendered.applyEdit({
      basedOnVersion: 0,
      patches: [{ start: 9, end: 13, replacement: "Main" }],
      origin: "rendered",
    });
    rendered.closeHistoryGroup();
    source.applyEdit({
      basedOnVersion: 1,
      patches: [{ start: 0, end: 5, replacement: "Preface" }],
      origin: "source",
    });
    expect(source.getSnapshot().canUndo).toBe(true);
    // Undo from Rendered undoes the Source edit first.
    expect(rendered.undo({ origin: "rendered" })).toMatchObject({ applied: true });
    expect(rendered.getSnapshot().draftSource).toBe("Intro\r\n\r\nMain text.\r\n");
    expect(source.undo({ origin: "source" })).toMatchObject({ applied: true });
    expect(source.getSnapshot().draftSource).toBe("Intro\r\n\r\nBody text.\r\n");
    rendered.release();
    source.release();
  });

  it("refuses undo and redo while unconverted rich input holds the document", () => {
    const { registry, initial } = setup("A paragraph.\n");
    const lease = registry.acquire(target, initial)!;
    lease.change("A changed paragraph.\n", 0, { origin: "rendered" });
    expect(lease.retainPendingInput({ message: "Not representable", payload: null })).toBe(true);
    expect(lease.undo()).toEqual({ applied: false, reason: "unavailable" });
    // Not offered either, so a planned step never waits on input that holds the document.
    expect(lease.planUndo()).toBeNull();
    expect(lease.undo({ basedOnVersion: 1 })).toEqual({ applied: false, reason: "unavailable" });
    expect(lease.getSnapshot().draftSource).toBe("A changed paragraph.\n");
    expect(lease.retainPendingInput(null)).toBe(true);
    expect(lease.planUndo()).toMatchObject({ basedOnVersion: 1 });
    expect(lease.undo({ basedOnVersion: 0 })).toEqual({ applied: false, reason: "stale" });
    expect(lease.undo({ basedOnVersion: 1 })).toMatchObject({ applied: true });
    expect(lease.getSnapshot().draftSource).toBe("A paragraph.\n");
    lease.release();
  });

  it("lets a dormant view catch up from its version with exact patches", () => {
    const { registry, initial } = setup("one\ntwo\nthree\n");
    const owner = {};
    const rendered = registry.acquire(target, initial, undefined, owner)!;
    const source = registry.acquire(target, null, undefined, owner)!;
    const renderedVersion = rendered.getSnapshot().editVersion;
    const renderedSource = rendered.getSnapshot().draftSource;
    source.applyEdit({
      basedOnVersion: 0,
      patches: [{ start: 4, end: 7, replacement: "TWO" }],
      origin: "source",
    });
    source.applyEdit({
      basedOnVersion: 1,
      patches: [{ start: 14, end: 14, replacement: "four\n" }],
      origin: "source",
    });
    const span = rendered.getChangesSince(renderedVersion)!;
    expect(span.toVersion).toBe(rendered.getSnapshot().editVersion);
    expect(applyExactSourcePatches(renderedSource, span.patches)).toBe(
      rendered.getSnapshot().draftSource,
    );
    expect(rendered.getDraftText().lineCount).toBe(5);
    rendered.release();
    source.release();
  });

  it("stops announcing changes to a released lease", () => {
    const { registry, initial } = setup("x\n");
    const owner = {};
    const keeper = registry.acquire(target, initial, undefined, owner)!;
    const leaving = registry.acquire(target, null, undefined, owner)!;
    const heard: DocumentSourceChange[] = [];
    leaving.subscribeChanges((change) => heard.push(change));
    keeper.change("y\n", 0, { origin: "source" });
    leaving.release();
    keeper.change("z\n", 1, { origin: "source" });
    expect(heard.map((change) => change.toVersion)).toEqual([1]);
    expect(leaving.undo()).toEqual({ applied: false, reason: "unavailable" });
    keeper.release();
  });

  it("does not save when a switch closes the history group", async () => {
    const { registry, initial, transport } = setup("A\n");
    const lease = registry.acquire(target, initial)!;
    lease.closeHistoryGroup();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(transport.write).not.toHaveBeenCalled();
    expect(lease.getSnapshot().editVersion).toBe(0);
    lease.release();
  });

  it("gives fixtures the same history members a registry lease has", () => {
    const coordinator = new DocumentPersistenceCoordinator({
      source: "a",
      revision: "r",
      write: async () => ({ revision: "r2" }),
      read: async () => ({ source: "a", revision: "r" }),
      classifyFailure: () => "terminal",
      reconcile: () => null,
    });
    const members = coordinatorHistoryLeaseMembers(coordinator);
    coordinator.change("ab");
    expect(members.getChangesSince(0)?.patches).toEqual([
      { start: 1, end: 1, removed: "", replacement: "b" },
    ]);
    expect(members.planUndo()).toMatchObject({ basedOnVersion: 1 });
    expect(members.undo({ basedOnVersion: 1 })).toMatchObject({ applied: true });
    expect(members.planRedo()).toMatchObject({ basedOnVersion: 2 });
    expect(coordinator.getSnapshot().draftSource).toBe("a");
    coordinator.dispose();
  });

  it("takes a clean outside change as exact separate patches, without a merge", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `Line ${index}.\n`).join("");
    const disk = `Top.\n${lines.replace("Line 1999.", "Last line.")}`;
    const context = { localPatches: [] };
    expect(reconcileMarkdownDocument(lines, lines, disk, context)).toEqual({
      source: disk,
      patches: [
        { start: 0, end: 0, replacement: "Top.\n" },
        // "Line 1999." to "Last line.": the shared "L" and "." stay.
        { start: lines.indexOf("Line 1999.") + 1, end: lines.length - 2, replacement: "ast line" },
      ],
    });
    // A draft with its own edits keeps Markdown's three-way merge.
    const local = lines.replace("Line 7.", "Line seven.");
    expect(reconcileMarkdownDocument(lines, local, disk, context)).toEqual(
      reconcileMarkdown(lines, local, disk, context),
    );
  });

  it("keeps undo of an earlier edit through a clean outside change at both ends", async () => {
    const lines = Array.from({ length: 400 }, (_, index) => `Line ${index}.\n`).join("");
    const { registry, initial, setDisk } = setup(lines);
    const lease = registry.acquire(target, initial)!;
    const at = lines.indexOf("Line 200.");
    lease.applyEdit({
      basedOnVersion: 0,
      patches: [{ start: at, end: at + 4, replacement: "Row" }],
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lease.getSnapshot().pending).toBe(false);
    const saved = lease.getSnapshot().draftSource;
    setDisk(`Top.\n${saved}Bottom.\n`);
    await lease.refresh();
    expect(lease.getSnapshot().draftSource).toBe(`Top.\n${saved}Bottom.\n`);
    // The outside change came as two patches around the edit, so undo still finds it.
    expect(lease.undo()).toMatchObject({ applied: true });
    expect(lease.getSnapshot().draftSource).toBe(`Top.\n${lines}Bottom.\n`);
    lease.release();
  });

  it("uses one Markdown merge for every Markdown path, and leaves other formats theirs", () => {
    const { registry, initial } = setup("A\n", { reconcile: documentReconcileStrategy });
    const owner = {};
    const notes = registry.acquire(target, initial, undefined, owner)!;
    // Same strategy at both paths: an in-place rename is allowed.
    const move = notes.beginMove({ ...target, relativePath: "renamed.md" });
    expect(move).not.toBeNull();
    move?.finish();
    expect(documentReconcileStrategy({ ...target, relativePath: "paper.tex" })).toBe(
      keepBothVersions,
    );
    expect(documentReconcileStrategy(target)).toBeUndefined();
    notes.release();
  });

  it("keeps no shared history for formats whose editors keep their own", () => {
    const { registry, initial } = setup("\\section{A}\n", {
      reconcile: documentReconcileStrategy,
      tracksSourceChanges: documentTracksSourceChanges,
    });
    const owner = {};
    const latex = registry.acquire(
      { ...target, relativePath: "paper.tex" },
      initial,
      undefined,
      owner,
    )!;
    const notes = registry.acquire(target, initial, undefined, owner)!;
    const heard: DocumentSourceChange[] = [];
    latex.subscribeChanges((change) => heard.push(change));
    expect(
      latex.applyEdit({ basedOnVersion: 0, patches: [{ start: 9, end: 10, replacement: "B" }] }),
    ).toEqual({ accepted: true, version: 1, change: null });
    expect(latex.getSnapshot()).toMatchObject({ canUndo: false, draftSource: "\\section{B}\n" });
    expect(latex.undo()).toEqual({ applied: false, reason: "unavailable" });
    expect(latex.getChangesSince(0)).toBeNull();
    expect(heard).toEqual([]);
    expect(
      notes.applyEdit({ basedOnVersion: 0, patches: [{ start: 9, end: 10, replacement: "B" }] }),
    ).toMatchObject({ accepted: true, change: { toVersion: 1 } });
    expect(notes.getSnapshot().canUndo).toBe(true);
    expect(notes.undo()).toMatchObject({ applied: true });
  });
});
