import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  DocumentPersistenceCoordinator,
  type DocumentPersistenceOptions,
  type DocumentPersistenceReadResult,
} from "./persistenceCoordinator.ts";
import { applyExactSourcePatches, type DocumentSourceChange } from "./sourceChange.ts";
import type { DocumentSaveIntent } from "./session.ts";
import { reconcileKeyedLines, type KeyedLinesReconciliation } from "./testing/keyedLines.ts";

function installClock() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
}

function fixture(
  overrides: Partial<DocumentPersistenceOptions<KeyedLinesReconciliation>> & {
    readonly source?: string;
  } = {},
) {
  const initial = overrides.source ?? "a=1\nb=1\n";
  let disk = { source: initial, revision: "r0" };
  let revisions = 0;
  let time = 0;
  const write = vi.fn(async (intent: DocumentSaveIntent) => {
    if (intent.expectedRevision !== disk.revision) throw "conflict";
    revisions += 1;
    disk = { source: intent.source, revision: `r${revisions}` };
    return { revision: disk.revision };
  });
  const read = vi.fn(async (): Promise<DocumentPersistenceReadResult> => disk);
  const coordinator = new DocumentPersistenceCoordinator<KeyedLinesReconciliation>({
    source: initial,
    revision: "r0",
    write,
    read,
    classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
    reconcile: reconcileKeyedLines,
    debounceMs: 100,
    maxWaitMs: 500,
    now: () => time,
    ...overrides,
  });
  return {
    coordinator,
    write,
    read,
    setDisk: (source: string) => {
      revisions += 1;
      disk = { source, revision: `r${revisions}` };
    },
    advance: (ms: number) => {
      time += ms;
    },
    draft: () => coordinator.getSnapshot().draftSource,
    version: () => coordinator.getSnapshot().editVersion,
    /** An edit by one view at the current version, at `at`, replacing `length` characters. */
    edit: (
      at: number,
      length: number,
      replacement: string,
      origin = "source",
      history?: "auto" | "new",
    ) =>
      coordinator.applyEdit({
        basedOnVersion: coordinator.getSnapshot().editVersion,
        patches: [{ start: at, end: at + length, replacement }],
        origin,
        ...(history ? { history } : {}),
      }),
  };
}

describe("one document history across views", () => {
  it("undoes Rendered and Source edits in reverse order with byte-identical source", () => {
    const h = fixture({ source: "Title\r\n\r\nA sentence.\r\n[^1]: note\n" });
    const original = h.draft();
    h.edit(9, 1, "The", "rendered");
    const afterRendered = h.draft();
    h.coordinator.closeHistoryGroup(); // the view switch
    h.edit(afterRendered.indexOf("note"), 4, "footnote", "source");
    expect(h.draft()).toBe("Title\r\n\r\nThe sentence.\r\n[^1]: footnote\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({ canUndo: true, canRedo: false });

    const firstUndo = h.coordinator.undo({ origin: "rendered" });
    expect(firstUndo).toMatchObject({
      applied: true,
      change: { kind: "undo", origin: "rendered" },
    });
    expect(h.draft()).toBe(afterRendered);
    h.coordinator.undo();
    expect(h.draft()).toBe(original);
    expect(h.coordinator.undo()).toEqual({ applied: false, reason: "empty" });
    expect(h.coordinator.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true });
    h.coordinator.redo();
    h.coordinator.redo();
    expect(h.draft()).toBe("Title\r\n\r\nThe sentence.\r\n[^1]: footnote\n");
    // Versions only move forward: undo and redo are new versions, not old ones.
    expect(h.version()).toBe(6);
  });

  it("returns the selection the step started from, mapped to the restored text", () => {
    const h = fixture({ source: "one two" });
    h.coordinator.applyEdit({
      basedOnVersion: 0,
      patches: [{ start: 4, end: 7, replacement: "three" }],
      origin: "rendered",
      selectionBefore: { anchor: 4, head: 7 },
      selectionAfter: { anchor: 9, head: 9 },
    });
    expect(h.coordinator.undo()).toMatchObject({ selection: { anchor: 4, head: 7 } });
    expect(h.coordinator.redo()).toMatchObject({ selection: { anchor: 9, head: 9 } });
  });

  it("never makes a step or a version from a view switch, a save or a refresh", async () => {
    installClock();
    const h = fixture();
    h.edit(2, 1, "2");
    h.coordinator.closeHistoryGroup();
    h.coordinator.closeHistoryGroup();
    const version = h.version();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(await h.coordinator.refresh()).toBe(true);
    expect(h.version()).toBe(version);
    expect(h.coordinator.undo()).toMatchObject({ applied: true });
    expect(h.coordinator.undo()).toEqual({ applied: false, reason: "empty" });
  });

  it("undo back to the saved text leaves nothing to save, and works offline", async () => {
    installClock();
    const h = fixture();
    expect(await h.coordinator.flushNow()).toBe(true);
    h.coordinator.setConnected(false);
    h.edit(2, 1, "offline");
    expect(h.coordinator.getSnapshot().pending).toBe(true);
    expect(h.coordinator.undo()).toMatchObject({ applied: true });
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=1\nb=1\n",
      pending: false,
    });
    h.coordinator.setConnected(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.write).not.toHaveBeenCalled();
  });

  it("joins typing into one step and splits it at a view switch", () => {
    const h = fixture({ source: "" });
    for (const char of "abc") h.edit(h.draft().length, 0, char);
    h.coordinator.closeHistoryGroup();
    for (const char of "de") h.edit(h.draft().length, 0, char);
    h.coordinator.undo();
    expect(h.draft()).toBe("abc");
    h.coordinator.undo();
    expect(h.draft()).toBe("");
  });

  it("refuses undo while the document is held, without changing anything", () => {
    const h = fixture();
    h.edit(2, 1, "2");
    const release = h.coordinator.holdForRename();
    // A pending edit refuses a rename hold; save first.
    expect(release).toBeNull();
    const clean = fixture();
    clean.edit(2, 1, "2", "source", "new");
    clean.coordinator.undo();
    const hold = clean.coordinator.holdForRename();
    expect(hold).not.toBeNull();
    expect(clean.coordinator.redo()).toEqual({ applied: false, reason: "unavailable" });
    hold!();
    expect(clean.coordinator.redo()).toMatchObject({ applied: true });
  });

  it("keeps local steps across a merged outside change and undoes onto the merged text", async () => {
    installClock();
    const h = fixture();
    h.edit(2, 1, "mine");
    h.setDisk("a=1\nb=agent\n");
    expect(await h.coordinator.refresh()).toBe(true);
    expect(h.draft()).toBe("a=mine\nb=agent\n");
    expect(h.coordinator.undo()).toMatchObject({ applied: true });
    expect(h.draft()).toBe("a=1\nb=agent\n");
    h.coordinator.redo();
    expect(h.draft()).toBe("a=mine\nb=agent\n");
  });

  it("drops a step whose text an adopted outside change replaced", async () => {
    installClock();
    const h = fixture();
    h.edit(2, 1, "mine");
    expect(await h.coordinator.flushNow()).toBe(true);
    h.setDisk("a=theirs\nb=1\n");
    expect(await h.coordinator.refresh()).toBe(true);
    expect(h.draft()).toBe("a=theirs\nb=1\n");
    expect(h.coordinator.undo()).toEqual({ applied: false, reason: "empty" });
  });

  it("announces each change with its exact patches before snapshot subscribers", () => {
    const h = fixture();
    const order: string[] = [];
    const changes: DocumentSourceChange[] = [];
    h.coordinator.subscribeChanges((change) => {
      changes.push(change);
      order.push(`change ${change.toVersion}`);
      // The snapshot already shows the new text.
      expect(h.coordinator.getSnapshot().editVersion).toBe(change.toVersion);
    });
    h.coordinator.subscribe(() => order.push(`snapshot ${h.version()}`));
    const before = h.draft();
    h.edit(2, 1, "2", "source");
    h.coordinator.change("a=2\nb=3\n", h.version(), { origin: "rendered" });
    expect(order.slice(0, 2)).toEqual(["change 1", "snapshot 1"]);
    expect(changes.map((change) => [change.origin, change.kind])).toEqual([
      ["source", "edit"],
      ["rendered", "edit"],
    ]);
    let replay = before;
    for (const change of changes) replay = applyExactSourcePatches(replay, change.patches);
    expect(replay).toBe(h.draft());
  });

  it("composes the changes a dormant view missed, and says when the log no longer reaches", () => {
    const h = fixture({ source: "0123456789", changeLog: { maxEntries: 3 } });
    h.edit(0, 1, "A");
    h.edit(5, 0, "--");
    const span = h.coordinator.getChangesSince(0);
    expect(span).toMatchObject({ fromVersion: 0, toVersion: 2 });
    expect(applyExactSourcePatches("0123456789", span!.patches)).toBe(h.draft());
    h.edit(1, 1, "B");
    h.edit(2, 1, "C");
    expect(h.coordinator.getChangesSince(0)).toBeNull();
    expect(h.coordinator.getChangesSince(h.version())).toEqual({
      fromVersion: 4,
      toVersion: 4,
      patches: [],
    });
    expect(h.coordinator.getChangesSince(99)).toBeNull();
  });

  it("keeps the indexed draft text in step without rebuilding it", () => {
    const h = fixture({ source: "line one\r\nline two\n" });
    const first = h.coordinator.getDraftText();
    expect(h.coordinator.getDraftText()).toBe(first);
    h.edit(4, 0, " number");
    h.edit(0, 0, "\r\n");
    const next = h.coordinator.getDraftText();
    expect(next.toString()).toBe(h.draft());
    expect(next.lineCount).toBe(4);
    expect(next.lineEndingOf(1)).toBe("\r\n");
  });

  it("passes the local changes from the log to a format's merge", async () => {
    installClock();
    const seen: unknown[] = [];
    const h = fixture({
      reconcile: (base, draft, disk, context) => {
        seen.push(context?.localPatches);
        return reconcileKeyedLines(base, draft, disk);
      },
    });
    h.edit(2, 1, "x", "source", "new");
    h.edit(6, 1, "y", "rendered", "new");
    h.setDisk("a=1\nb=1\nc=1\n");
    expect(await h.coordinator.refresh()).toBe(true);
    expect(seen).toEqual([
      [
        { start: 2, end: 3, removed: "1", replacement: "x" },
        { start: 6, end: 7, removed: "1", replacement: "y" },
      ],
    ]);
  });

  it("makes restoring a discarded draft an undoable step", async () => {
    installClock();
    const h = fixture();
    h.edit(2, 1, "mine");
    h.setDisk("a=theirs\nb=1\n");
    // Without a merge (same key changed), the person chooses the file's version.
    await h.coordinator.refresh();
    expect(await h.coordinator.resolveWithDisk()).toBe(true);
    expect(h.coordinator.restoreRecovery()).toBe(true);
    expect(h.draft()).toBe("a=mine\nb=1\n");
    h.coordinator.undo();
    expect(h.draft()).toBe("a=theirs\nb=1\n");
  });

  it("stays exact through random edits from two views, undos, redos, saves and switches", async () => {
    installClock();
    for (let seed = 1; seed <= 40; seed += 1) {
      let state = seed;
      const rand = (max: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % max;
      };
      const h = fixture({ source: "# T\r\n\r\nשלום world 😀\n" });
      const undoStates: string[] = [];
      const redoStates: string[] = [];
      for (let action = 0; action < 80; action += 1) {
        const roll = rand(12);
        if (roll < 6) {
          const source = h.draft();
          const start = rand(source.length + 1);
          const outcome = h.edit(
            start,
            Math.min(rand(3), source.length - start),
            ["", "x", "\r\n", "😀", "א"][rand(5)]!,
            rand(2) === 0 ? "source" : "rendered",
            "new",
          );
          if (outcome.accepted && outcome.change !== null) {
            undoStates.push(source);
            redoStates.length = 0;
          }
        } else if (roll < 8) {
          const before = h.draft();
          // Planned, then taken at the planned version: exactly the planned step.
          const plan = h.coordinator.planUndo();
          const outcome = h.coordinator.undo({ basedOnVersion: h.version() });
          if (undoStates.length === 0) {
            expect(plan).toBeNull();
            expect(outcome).toEqual({ applied: false, reason: "empty" });
          } else {
            expect(h.draft(), `seed ${seed}`).toBe(undoStates.pop());
            expect(h.draft()).toBe(applyExactSourcePatches(before, plan!.patches));
            expect(outcome).toMatchObject({ change: { patches: plan!.patches } });
            redoStates.push(before);
          }
        } else if (roll < 9) {
          const before = h.draft();
          const plan = h.coordinator.planRedo();
          const outcome = h.coordinator.redo({ basedOnVersion: h.version() });
          if (redoStates.length === 0) {
            expect(plan).toBeNull();
            expect(outcome).toEqual({ applied: false, reason: "empty" });
          } else {
            expect(h.draft(), `seed ${seed}`).toBe(redoStates.pop());
            expect(h.draft()).toBe(applyExactSourcePatches(before, plan!.patches));
            undoStates.push(before);
          }
        } else if (roll < 10) h.coordinator.closeHistoryGroup();
        else await h.coordinator.flushNow();
        // Whatever happened, the indexed text and the log agree with the draft.
        expect(h.coordinator.getDraftText().toString()).toBe(h.draft());
      }
    }
  });
});

describe("a planned undo or redo", () => {
  it("is worked out without moving anything, then taken exactly", () => {
    const h = fixture({ source: "Title\r\n\r\nBody.\r\n" });
    h.edit(9, 4, "Text", "rendered", "new");
    const snapshot = h.coordinator.getSnapshot();
    const plan = h.coordinator.planUndo()!;
    expect(plan).toMatchObject({
      basedOnVersion: 1,
      patches: [{ start: 9, end: 13, replacement: "Body", removed: "Text" }],
      selection: { anchor: 13, head: 13 },
    });
    // A peek: same snapshot object, nothing announced, still undoable.
    expect(h.coordinator.getSnapshot()).toBe(snapshot);
    expect(h.coordinator.planRedo()).toBeNull();
    // A group boundary is a flag, not a change: the step is the same.
    h.coordinator.closeHistoryGroup();
    expect(h.coordinator.planUndo()).toEqual(plan);
    const outcome = h.coordinator.undo({ origin: "rendered", basedOnVersion: 1 });
    expect(outcome).toEqual({
      applied: true,
      change: {
        fromVersion: 1,
        toVersion: 2,
        patches: plan.patches,
        origin: "rendered",
        kind: "undo",
      },
      selection: plan.selection,
    });
    const redo = h.coordinator.planRedo()!;
    expect(redo.basedOnVersion).toBe(2);
    expect(h.coordinator.redo({ basedOnVersion: 2 })).toMatchObject({
      applied: true,
      change: { patches: redo.patches, kind: "redo" },
    });
    expect(h.draft()).toBe("Title\r\n\r\nText.\r\n");
  });

  it("is refused as stale once the document moved on, and changes nothing", () => {
    const h = fixture({ source: "abc" });
    h.edit(1, 1, "B", "source", "new");
    const plan = h.coordinator.planUndo()!;
    h.edit(3, 0, "d", "rendered", "new");
    const heard: DocumentSourceChange[] = [];
    h.coordinator.subscribeChanges((change) => heard.push(change));
    expect(h.coordinator.undo({ basedOnVersion: plan.basedOnVersion })).toEqual({
      applied: false,
      reason: "stale",
    });
    expect(h.coordinator.redo({ basedOnVersion: plan.basedOnVersion })).toEqual({
      applied: false,
      reason: "stale",
    });
    expect(heard).toEqual([]);
    expect(h.draft()).toBe("aBcd");
    expect(h.coordinator.getSnapshot()).toMatchObject({ editVersion: 2, canUndo: true });
    // Planned again at the new version: the newer step comes first.
    expect(h.coordinator.planUndo()).toMatchObject({
      basedOnVersion: 2,
      patches: [{ start: 3, end: 4, replacement: "" }],
    });
  });

  it("is stale after an outside change, and planned again over the merged text", async () => {
    installClock();
    const h = fixture();
    h.edit(2, 1, "mine");
    const plan = h.coordinator.planUndo()!;
    h.setDisk("a=1\nb=agent\n");
    expect(await h.coordinator.refresh()).toBe(true);
    expect(h.coordinator.undo({ basedOnVersion: plan.basedOnVersion })).toMatchObject({
      reason: "stale",
    });
    expect(h.draft()).toBe("a=mine\nb=agent\n");
    const rebased = h.coordinator.planUndo()!;
    expect(rebased.basedOnVersion).toBe(h.version());
    expect(h.coordinator.undo({ basedOnVersion: rebased.basedOnVersion })).toMatchObject({
      applied: true,
    });
    expect(h.draft()).toBe("a=1\nb=agent\n");
  });

  it("is not offered while the document is held, disposed or keeps no history", () => {
    const h = fixture();
    h.edit(2, 1, "2", "source", "new");
    h.coordinator.undo();
    const hold = h.coordinator.holdForRename()!;
    expect(h.coordinator.planRedo()).toBeNull();
    // Held: unavailable whatever version is asked.
    expect(h.coordinator.redo({ basedOnVersion: 0 })).toEqual({
      applied: false,
      reason: "unavailable",
    });
    hold();
    const plan = h.coordinator.planRedo()!;
    expect(h.coordinator.redo({ basedOnVersion: plan.basedOnVersion })).toMatchObject({
      applied: true,
    });
    // Back to the saved text, so the session can be disposed; its redo is then not offered.
    h.coordinator.undo();
    expect(h.coordinator.dispose()).toBe(true);
    expect(h.coordinator.planRedo()).toBeNull();
    expect(h.coordinator.redo({ basedOnVersion: h.version() })).toEqual({
      applied: false,
      reason: "unavailable",
    });
    const untracked = fixture({ trackSourceChanges: false });
    untracked.edit(2, 1, "2");
    expect(untracked.coordinator.planUndo()).toBeNull();
    expect(untracked.coordinator.undo({ basedOnVersion: 1 })).toEqual({
      applied: false,
      reason: "unavailable",
    });
  });
});

describe("change delivery when an observer edits", () => {
  it("returns each caller its own change and announces changes in version order", () => {
    const h = fixture({ source: "abc" });
    const first: number[] = [];
    const later: number[] = [];
    const snapshots: number[] = [];
    let nested: ReturnType<typeof h.edit> | null = null;
    h.coordinator.subscribeChanges((change) => {
      first.push(change.toVersion);
      // An observer that edits while hearing version 1.
      if (change.toVersion === 1) nested = h.edit(0, 0, ">", "observer");
    });
    h.coordinator.subscribeChanges((change) => later.push(change.toVersion));
    h.coordinator.subscribe(() => snapshots.push(h.version()));

    const outer = h.edit(3, 0, "!", "source");

    expect(outer).toMatchObject({ accepted: true, version: 1 });
    expect(outer.accepted && outer.change).toMatchObject({
      fromVersion: 0,
      toVersion: 1,
      origin: "source",
      patches: [{ start: 3, end: 3, removed: "", replacement: "!" }],
    });
    expect(nested).toMatchObject({ accepted: true, version: 2, change: { fromVersion: 1 } });
    expect(first).toEqual([1, 2]);
    expect(later).toEqual([1, 2]);
    expect(h.draft()).toBe(">abc!");
    expect(snapshots.at(-1)).toBe(2);
  });

  it("returns the undo's own change when an observer edits during it", () => {
    const h = fixture({ source: "abc" });
    h.edit(1, 1, "B");
    let react = false;
    h.coordinator.subscribeChanges((change) => {
      if (react && change.kind === "undo") {
        react = false;
        h.edit(0, 0, "!", "observer");
      }
    });
    react = true;
    const outcome = h.coordinator.undo();
    expect(outcome).toMatchObject({
      applied: true,
      change: { kind: "undo", fromVersion: 1, toVersion: 2 },
    });
    expect(h.draft()).toBe("!abc");
    expect(h.version()).toBe(3);
  });

  it("skips an observer removed during delivery and survives one that throws", () => {
    const h = fixture({ source: "abc" });
    const heard: string[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => errors.mockRestore());
    let removeLast = () => {};
    h.coordinator.subscribeChanges(() => {
      heard.push("first");
      removeLast();
      throw new Error("observer failed");
    });
    removeLast = h.coordinator.subscribeChanges(() => heard.push("last"));
    expect(h.edit(0, 1, "A")).toMatchObject({ accepted: true, version: 1 });
    expect(heard).toEqual(["first"]);
    expect(errors).toHaveBeenCalledOnce();
  });
});

describe("a format that keeps its own history", () => {
  it("saves edits without a change log, undo steps or merge context", async () => {
    installClock();
    const contexts: number[] = [];
    const h = fixture({
      trackSourceChanges: false,
      reconcile: (...args) => {
        contexts.push(args.length);
        return reconcileKeyedLines(args[0], args[1], args[2]);
      },
    });
    const heard: DocumentSourceChange[] = [];
    h.coordinator.subscribeChanges((change) => heard.push(change));
    expect(h.edit(2, 1, "x")).toEqual({ accepted: true, version: 1, change: null });
    expect(h.coordinator.change("a=x\nb=y\n", 1)).toBe(true);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      editVersion: 2,
      canUndo: false,
      canRedo: false,
    });
    expect(h.coordinator.undo()).toEqual({ applied: false, reason: "unavailable" });
    expect(h.coordinator.redo()).toEqual({ applied: false, reason: "unavailable" });
    expect(h.coordinator.getChangesSince(0)).toBeNull();
    expect(heard).toEqual([]);
    expect(h.coordinator.getDraftText().toString()).toBe("a=x\nb=y\n");
    // Merges still run, with only the three texts.
    h.setDisk("a=1\nb=1\nc=1\n");
    expect(await h.coordinator.refresh()).toBe(true);
    expect(contexts).toEqual([3]);
    expect(h.draft()).toBe("a=x\nb=y\nc=1\n");
    expect(h.coordinator.getChangesSince(h.version())).toMatchObject({ patches: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "a=x\nb=y\nc=1\n" }),
    );
  });

  it("still refuses stale and invalid edits", () => {
    const h = fixture({ trackSourceChanges: false, source: "abc" });
    expect(h.edit(1, 1, "B")).toMatchObject({ accepted: true, version: 1 });
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: 0,
        patches: [{ start: 0, end: 0, replacement: "x" }],
      }),
    ).toMatchObject({ accepted: false });
    expect(h.edit(2, 5, "")).toMatchObject({ accepted: false });
    expect(h.edit(1, 1, "B")).toEqual({ accepted: true, version: 1, change: null });
    expect(h.draft()).toBe("aBc");
  });
});
