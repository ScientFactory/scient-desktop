import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  DocumentPersistenceCoordinator,
  type DocumentPersistenceFailureKind,
  type DocumentPersistenceOptions,
  type DocumentPersistenceReadResult,
  type DocumentPersistenceCurrentReview,
  type DocumentPersistenceSnapshot,
  type ReconcileDocument,
} from "./persistenceCoordinator.ts";
import type { DocumentSaveIntent } from "./session.ts";
import { reconcileKeyedLines, type KeyedLinesReconciliation } from "./testing/keyedLines.ts";

const debounceMs = 100;

function installSaveClock() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
}

const classifyFailure = (error: unknown): DocumentPersistenceFailureKind =>
  error === "conflict" ? "conflict" : "terminal";

function fixture(
  overrides: Partial<DocumentPersistenceOptions<KeyedLinesReconciliation>> & {
    readonly source?: string;
  } = {},
) {
  const initial = overrides.source ?? "a=1\nb=1\n";
  let disk = { source: initial, revision: "r0" };
  let revisions = 0;
  const write = vi.fn(async (intent: DocumentSaveIntent) => {
    if (intent.expectedRevision !== disk.revision) throw "conflict";
    revisions += 1;
    disk = { source: intent.source, revision: `r${revisions}` };
    return { revision: disk.revision };
  });
  const read = vi.fn(async (): Promise<DocumentPersistenceReadResult> => disk);
  const reconcile = vi.fn<ReconcileDocument<KeyedLinesReconciliation>>(reconcileKeyedLines);
  let checkpoint: DocumentPersistenceSnapshot | null = null;
  const coordinator = new DocumentPersistenceCoordinator<KeyedLinesReconciliation>({
    source: initial,
    revision: "r0",
    write,
    read,
    classifyFailure,
    reconcile,
    persistAuthorizedCurrentReview: async (snapshot) => {
      checkpoint = snapshot;
    },
    debounceMs,
    maxWaitMs: 500,
    ...overrides,
  });
  return {
    coordinator,
    write,
    read,
    reconcile,
    checkpoint: () => checkpoint,
    disk: () => disk,
    setDisk: (source: string) => {
      revisions += 1;
      disk = { source, revision: `r${revisions}` };
    },
  };
}

/** Retained attention arrives with an ordered read of a clean file; typing after it stays local. */
async function observeAttention(h: ReturnType<typeof fixture>, draftSource?: string) {
  expect(await h.coordinator.refresh()).toBe(false);
  expect(h.coordinator.getSnapshot().attention).toBe("recovery_required");
  if (draftSource !== undefined) h.coordinator.change(draftSource);
}

describe("DocumentPersistenceCoordinator with an injected reconciliation", () => {
  it("passes the baseline, local draft, and verified disk bytes to the format's strategy", async () => {
    const h = fixture();
    h.setDisk("a=1\nb=agent\n");
    h.coordinator.change("a=mine\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.reconcile).toHaveBeenCalledWith(
      "a=1\nb=1\n",
      "a=mine\nb=1\n",
      "a=1\nb=agent\n",
      expect.objectContaining({
        localPatches: [{ start: 2, end: 3, removed: "1", replacement: "mine" }],
      }),
    );
    expect(h.disk().source).toBe("a=mine\nb=agent\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=mine\nb=agent\n",
      pending: false,
      conflict: null,
    });
  });

  it("keeps both versions as an explicit conflict when the strategy cannot combine them", async () => {
    const h = fixture();
    h.setDisk("a=agent\nb=1\n");
    h.coordinator.change("a=mine\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=mine\nb=1\n",
      conflict: { externalSource: "a=agent\nb=1\n" },
    });
    expect(h.disk().source).toBe("a=agent\nb=1\n");
  });

  it("treats a throwing strategy like an unmergeable change and keeps both versions", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = fixture({
      reconcile: () => {
        throw new Error("strategy defect");
      },
    });
    h.setDisk("a=1\nb=agent\n");
    h.coordinator.change("a=mine\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=mine\nb=1\n",
      error: null,
      conflict: { externalSource: "a=1\nb=agent\n" },
    });
    expect(report).toHaveBeenCalledWith("Document reconciliation failed:", expect.any(Error));
    report.mockRestore();
  });

  it("adopts an external change while clean even when the strategy declines to merge", async () => {
    const h = fixture({ reconcile: () => null });
    h.setDisk("a=agent\nb=1\n");
    h.coordinator.noteFreshnessHint();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=agent\nb=1\n",
      baselineSource: "a=agent\nb=1\n",
      pending: false,
    });
  });

  it("does not let an older save acknowledgement clear newer edits", async () => {
    const held = Promise.withResolvers<{ readonly revision: string }>();
    const writes: DocumentSaveIntent[] = [];
    const h = fixture({
      write: (intent) => {
        writes.push(intent);
        return writes.length === 1 ? held.promise : Promise.resolve({ revision: "r2" });
      },
    });
    h.coordinator.change("a=2\nb=1\n");
    const first = h.coordinator.flushNow();
    await Promise.resolve();
    h.coordinator.change("a=3\nb=1\n");
    held.resolve({ revision: "r1" });
    expect(await first).toBe(true);
    expect(writes.map((intent) => intent.source)).toEqual(["a=2\nb=1\n", "a=3\nb=1\n"]);
    expect(writes[1]?.expectedRevision).toBe("r1");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: "a=3\nb=1\n",
      draftSource: "a=3\nb=1\n",
      pending: false,
    });
  });

  it("rejects a change based on a stale edit version without replacing newer text", () => {
    const h = fixture();
    const base = h.coordinator.getSnapshot().editVersion;
    expect(h.coordinator.change("a=2\nb=1\n", base)).toBe(true);
    expect(h.coordinator.change("a=stale\nb=1\n", base)).toBe(false);
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=2\nb=1\n");
  });

  it.each([
    { outcome: "merges once the steps leave text it fits", left: "a=1\nb=1\n", conflict: null },
    {
      outcome: "is a conflict once the steps leave text it does not fit",
      left: "a=2\nb=1\n",
      conflict: { externalSource: "a=agent\nb=1\n" },
    },
  ])(
    "has a change it cannot merge wait for a view's steps, and $outcome",
    async ({ left, conflict }) => {
      let stepping = true;
      const h = fixture({ holdsExternalChange: () => stepping });
      h.coordinator.change("a=2\nb=1\n");
      h.setDisk("a=agent\nb=1\n");
      // The save is refused, the file having changed; what the read finds then waits.
      const saved = h.coordinator.flushNow();
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(h.coordinator.getSnapshot().reading).toBe(false));
      expect(h.coordinator.getSnapshot()).toMatchObject({
        draftSource: "a=2\nb=1\n",
        conflict: null,
        pending: true,
      });
      // Asked again while the steps go on, it still waits.
      h.coordinator.resumeExternalUpdates();
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(h.coordinator.getSnapshot().reading).toBe(false));
      expect(h.coordinator.getSnapshot().conflict).toBeNull();

      h.coordinator.change(left);
      stepping = false;
      h.coordinator.resumeExternalUpdates();
      expect(await saved).toBe(conflict === null);
      expect(h.coordinator.getSnapshot()).toMatchObject({
        draftSource: conflict === null ? "a=agent\nb=1\n" : left,
        conflict,
      });
      // Nothing was saved over the change while it waited.
      expect(h.disk().source).toBe("a=agent\nb=1\n");
      h.coordinator.dispose();
    },
  );
});

describe("DocumentPersistenceCoordinator flushes that stop on a conflict", () => {
  it.each(["terminal", "transient", "disconnected"] as const)(
    "leaves a failed preparation pending through timers and reconnect (%s)",
    async (failure) => {
      installSaveClock();
      const h = fixture({
        keepLocalOverConflicts: true,
        classifyFailure: (error) => (error === "conflict" ? "conflict" : failure),
      });
      h.coordinator.change("a=mine\nb=1\n");
      h.write.mockRejectedValueOnce("failed");
      const prepared = h.coordinator.flushNow({ stopOnConflict: true });
      await vi.advanceTimersByTimeAsync(0);
      h.setDisk("a=theirs\nb=1\n");
      await vi.advanceTimersByTimeAsync(30_000);
      h.coordinator.setConnected(false);
      h.coordinator.setConnected(true);
      h.coordinator.noteFreshnessHint();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.write).toHaveBeenCalledTimes(1);
      expect(await prepared).toBe(false);
      expect(h.disk().source).toBe("a=theirs\nb=1\n");
      expect(h.coordinator.getSnapshot()).toMatchObject({
        draftSource: "a=mine\nb=1\n",
        pending: true,
        error: "failed",
      });
      expect(await h.coordinator.flushNow({ stopOnConflict: true })).toBe(false);
      expect(h.write).toHaveBeenCalledTimes(1);
      void h.coordinator.flushNow();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.disk().source).toBe("a=mine\nb=1\n");
      expect(h.coordinator.getSnapshot().recoverySource).toBe("a=theirs\nb=1\n");
    },
  );

  it.each([
    { read: "came back cut short", disk: { truncated: true } },
    { read: "found the file read-only", disk: { readOnly: true } },
    { read: "worked", disk: {} },
  ])("writes nothing over the file after a background read that $read", async ({ disk }) => {
    installSaveClock();
    const h = fixture({
      keepLocalOverConflicts: true,
      reconcile: () => null,
      trackSourceChanges: false,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "disconnected"),
    });
    h.coordinator.change("a=mine\nb=1\n");
    h.setDisk("a=theirs\nb=1\n");
    h.read.mockRejectedValueOnce("offline");
    expect(await h.coordinator.flushNow({ stopOnConflict: true })).toBe(false);
    h.read.mockImplementationOnce(async () => ({ ...h.disk(), ...disk }));
    h.coordinator.setConnected(true);
    h.coordinator.noteFreshnessHint();
    await vi.advanceTimersByTimeAsync(60_000);
    h.coordinator.noteFreshnessHint();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.disk().source).toBe("a=theirs\nb=1\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({ pending: true, savePaused: true });
    expect(h.coordinator.getSnapshot().error).not.toBeNull();

    void h.coordinator.flushNow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.disk().source).toBe("a=mine\nb=1\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      pending: false,
      savePaused: false,
      error: null,
      recoverySource: "a=theirs\nb=1\n",
    });
  });

  it("verifies the failed intent before publishing a later edit", async () => {
    installSaveClock();
    const h = fixture();
    h.coordinator.change("a=mine\nb=1\n");
    h.write.mockRejectedValueOnce("failed");
    expect(await h.coordinator.flushNow({ stopOnConflict: true })).toBe(false);
    expect(h.coordinator.getSnapshot().publicationIntent).toBe(h.write.mock.calls[0]?.[0]);
    h.coordinator.change("a=latest\nb=1\n");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.disk().source).toBe("a=latest\nb=1\n");
  });

  it("ends unsaved on a conflict, which then waits for the next ordinary save", async () => {
    const h = fixture({ keepLocalOverConflicts: true });
    h.coordinator.change("a=mine\nb=1\n");
    h.setDisk("a=theirs\nb=1\n");
    const paused: boolean[] = [];
    h.coordinator.subscribe(() => {
      const { conflict, savePaused } = h.coordinator.getSnapshot();
      if (conflict !== null) paused.push(savePaused);
    });
    expect(await h.coordinator.flushNow({ stopOnConflict: true })).toBe(false);
    expect(paused[0]).toBe(true);
    expect(h.disk().source).toBe("a=theirs\nb=1\n");
    expect(h.write).toHaveBeenCalledTimes(1);
    // The review's step (M3): nothing is written once the flush has ended.
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.coordinator.getSnapshot().conflict).not.toBeNull();
    // The next ordinary save keeps the local text, with what it replaced kept.
    void h.coordinator.flushNow();
    await vi.waitFor(() => expect(h.disk().source).toBe("a=mine\nb=1\n"));
    expect(h.coordinator.getSnapshot().recoverySource).toBe("a=theirs\nb=1\n");
  });
});

describe("DocumentPersistenceCoordinator offering what the local text replaced", () => {
  const theirs = "a=theirs\nb=1\n";
  /** The local text wins over `theirs`, and the write that puts it there fails once. */
  async function failReplacing(landed: boolean) {
    installSaveClock();
    const h = fixture({ keepLocalOverConflicts: true });
    h.setDisk(theirs);
    h.coordinator.change("a=mine\nb=1\n");
    h.write.mockRejectedValueOnce("conflict").mockImplementationOnce(async (intent) => {
      if (landed) h.setDisk(intent.source);
      throw "failed";
    });
    void h.coordinator.flushNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      error: "failed",
      conflict: null,
      recoverySource: null,
    });
    return h;
  }

  const mine = "a=mine\nb=1\n";
  const more = "a=more\nb=1\n";
  const updated = "a=theirs\nb=2\n";
  const merged = "a=mine\nb=2\n";
  it.each([
    { landed: false, typed: null, disk: null, saved: mine, offered: theirs },
    { landed: false, typed: more, disk: null, saved: more, offered: theirs },
    { landed: true, typed: null, disk: null, saved: mine, offered: theirs },
    { landed: true, typed: more, disk: null, saved: more, offered: theirs },
    { landed: false, typed: null, disk: updated, saved: merged, offered: updated },
    { landed: true, typed: null, disk: merged, saved: merged, offered: theirs },
    { landed: false, typed: theirs, disk: null, saved: theirs, offered: null },
  ])(
    "offers only displaced text after a retry (landed $landed, typed $typed, disk $disk)",
    async ({ landed, typed, disk, saved, offered }) => {
      const h = await failReplacing(landed);
      if (typed !== null) h.coordinator.change(typed);
      if (disk !== null) h.setDisk(disk);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.disk().source).toBe(saved);
      expect(h.coordinator.getSnapshot()).toMatchObject({
        pending: false,
        error: null,
        recoverySource: offered,
        recoveryFromElsewhere: offered !== null,
      });
      // New typing clears the offer. A cancelled replacement must not resurface.
      h.coordinator.change("a=later\nb=1\n");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.coordinator.getSnapshot().recoverySource).toBeNull();
    },
  );

  it("offers the outside version if a late write overtakes the next save", async () => {
    const h = await failReplacing(false);
    const save = h.write.getMockImplementation()!;
    h.coordinator.change("a=mine\nb=2\n");
    h.write.mockImplementationOnce(async (intent) => {
      // The unanswered save lands after the retry read but before the newer write.
      h.setDisk("a=mine\nb=1\n");
      return save(intent);
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.disk().source).toBe("a=mine\nb=2\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      pending: false,
      recoverySource: theirs,
      recoveryFromElsewhere: true,
    });
  });

  it("still offers it when a further change merges into typing that went on", async () => {
    installSaveClock();
    const h = fixture({ keepLocalOverConflicts: true });
    const save = h.write.getMockImplementation()!;
    h.setDisk(theirs);
    h.coordinator.change("a=mine\nb=1\n");
    h.write.mockRejectedValueOnce("conflict").mockImplementationOnce(async (intent) => {
      const saved = await save(intent);
      h.coordinator.change("a=more\nb=1\n");
      h.setDisk("a=mine\nb=2\n");
      return saved;
    });
    void h.coordinator.flushNow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.disk().source).toBe("a=more\nb=2\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({ pending: false, recoverySource: theirs });
  });
});

describe("DocumentPersistenceCoordinator pending-input holds", () => {
  it("defers an in-flight clean refresh and re-reads the latest disk after release", async () => {
    const firstRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockResolvedValue({ source: "a=newest\nb=1\n", revision: "r2" });
    const h = fixture({ read });
    h.coordinator.noteFreshnessHint();
    const release = h.coordinator.suspendExternalUpdates();
    firstRead.resolve({ source: "a=older\nb=1\n", revision: "r1" });
    await Promise.resolve();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: "a=1\nb=1\n",
      baselineRevision: "r0",
      draftSource: "a=1\nb=1\n",
      pending: true,
    });
    expect(read).toHaveBeenCalledTimes(1);
    release();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineRevision: "r2",
      draftSource: "a=newest\nb=1\n",
      pending: false,
    });
    expect(h.write).not.toHaveBeenCalled();
  });

  it("reads again on a hint after a failed read, so a file that came back recovers", async () => {
    const gone = new Error("the file is not there");
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockRejectedValueOnce(gone)
      .mockRejectedValueOnce(gone)
      .mockResolvedValue({ source: "a=back\nb=1\n", revision: "r9" });
    const h = fixture({ read, classifyFailure: () => "operation" });

    h.coordinator.noteFreshnessHint();
    await vi.waitFor(() => expect(h.coordinator.getSnapshot().error).toBe(gone));
    // Still gone: the failure stays on show, and nothing is written.
    h.coordinator.noteFreshnessHint();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(h.coordinator.getSnapshot().error).toBe(gone));

    h.coordinator.noteFreshnessHint();
    await vi.waitFor(() =>
      expect(h.coordinator.getSnapshot()).toMatchObject({
        error: null,
        baselineRevision: "r9",
        draftSource: "a=back\nb=1\n",
        pending: false,
      }),
    );
    expect(h.write).not.toHaveBeenCalled();
  });

  it("leaves a failed save for the person: a hint neither reads nor clears it", async () => {
    installSaveClock();
    const refused = new Error("the disk refused");
    const read = vi.fn<() => Promise<DocumentPersistenceReadResult>>();
    const write = vi.fn<(intent: DocumentSaveIntent) => Promise<{ revision: string }>>();
    write.mockRejectedValue(refused);
    const h = fixture({ read, write, classifyFailure: () => "operation" });

    h.coordinator.change("a=mine\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.coordinator.getSnapshot().error).toBe(refused);

    h.coordinator.noteFreshnessHint();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      error: refused,
      draftSource: "a=mine\nb=1\n",
    });
  });

  it("stops adoption when a projection preparation acquires a hold synchronously", async () => {
    let release: (() => void) | undefined;
    const applyProjection = vi.fn();
    const prepare = vi.fn(() => {
      release ??= h.coordinator.suspendExternalUpdates();
      return applyProjection;
    });
    const h = fixture({ prepareExternalUpdate: prepare });
    h.setDisk("a=agent\nb=1\n");
    h.coordinator.noteFreshnessHint();
    await Promise.resolve();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineRevision: "r0",
      draftSource: "a=1\nb=1\n",
      pending: true,
    });
    expect(applyProjection).not.toHaveBeenCalled();
    release?.();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=agent\nb=1\n");
    expect(applyProjection).toHaveBeenCalledTimes(1);
  });

  it("does not update a presented conflict from a read resolving during a hold", async () => {
    const firstRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockResolvedValue({ source: "a=newest\nb=1\n", revision: "r2" });
    const h = fixture({
      read,
      draftSource: "a=mine\nb=1\n",
      initialConflict: { externalSource: "a=agent\nb=1\n", externalRevision: "r1" },
    });
    const refresh = h.coordinator.refresh();
    const release = h.coordinator.suspendExternalUpdates();
    firstRead.resolve({ source: "a=intermediate\nb=1\n", revision: "r-intermediate" });
    await Promise.resolve();
    expect(h.coordinator.getSnapshot().conflict?.externalRevision).toBe("r1");
    release();
    expect(await refresh).toBe(false);
    await Promise.resolve();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=mine\nb=1\n",
      conflict: { externalSource: "a=newest\nb=1\n", externalRevision: "r2" },
    });
    expect(h.write).not.toHaveBeenCalled();
  });

  it("invalidates a read begun before the hold even if it resolves after release", async () => {
    const firstRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const nextRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockImplementationOnce(() => nextRead.promise);
    const h = fixture({ read });
    h.coordinator.noteFreshnessHint();
    const release = h.coordinator.suspendExternalUpdates();
    release();
    firstRead.resolve({ source: "a=stale\nb=1\n", revision: "r1" });
    await Promise.resolve();
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=1\nb=1\n");
    expect(read).toHaveBeenCalledTimes(2);
    nextRead.resolve({ source: "a=newest\nb=1\n", revision: "r2" });
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=newest\nb=1\n");
  });

  it("hands late input to the kept draft only over the reviewed disk revision", async () => {
    const h = fixture({
      draftSource: "a=mine\nb=1\n",
      initialConflict: { externalSource: "a=other\nb=1\n", externalRevision: "r1" },
    });
    h.setDisk("a=other\nb=1\n");
    h.setDisk("a=newer\nb=1\n");
    const commit = vi.fn(() => h.coordinator.change("a=mine plus typing\nb=1\n"));
    expect(await h.coordinator.resolveWithLocal("r1", commit)).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(await h.coordinator.resolveWithLocal("r2", () => false)).toBe(false);
    expect(h.write).not.toHaveBeenCalled();
    expect(await h.coordinator.resolveWithLocal("r2", commit)).toBe(true);
    expect(h.disk().source).toBe("a=mine plus typing\nb=1\n");
  });

  it("does not adopt a disk-resolution read while input is held", async () => {
    const firstRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const nextRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockImplementationOnce(() => nextRead.promise);
    const h = fixture({
      read,
      draftSource: "a=mine\nb=1\n",
      initialConflict: { externalSource: "a=agent\nb=1\n", externalRevision: "r1" },
    });
    const chosenDisk = h.coordinator.resolveWithDisk();
    const release = h.coordinator.suspendExternalUpdates();
    firstRead.resolve({ source: "a=agent\nb=1\n", revision: "r1" });
    await Promise.resolve();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineRevision: "r0",
      draftSource: "a=mine\nb=1\n",
      recoverySource: null,
    });
    h.coordinator.change("a=corrected\nb=1\n");
    release();
    nextRead.resolve({ source: "a=newest\nb=1\n", revision: "r2" });
    expect(await chosenDisk).toBe(false);
    await Promise.resolve();
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=corrected\nb=1\n");
    expect(h.write).not.toHaveBeenCalled();
  });

  it("drops a read failure from before a hold instead of blocking the corrected input", async () => {
    const firstRead = Promise.withResolvers<DocumentPersistenceReadResult>();
    const read = vi
      .fn<() => Promise<DocumentPersistenceReadResult>>()
      .mockImplementationOnce(() => firstRead.promise)
      .mockResolvedValue({ source: "a=1\nb=1\n", revision: "r0" });
    const h = fixture({ read });
    h.coordinator.noteFreshnessHint();
    const release = h.coordinator.suspendExternalUpdates();
    firstRead.reject(new Error("superseded read failed"));
    await Promise.resolve();
    expect(h.coordinator.getSnapshot().error).toBeNull();
    h.coordinator.change("a=corrected\nb=1\n");
    release();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.disk().source).toBe("a=corrected\nb=1\n");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("verifies disk and combines a corrected source before publishing it", async () => {
    const h = fixture();
    const release = h.coordinator.suspendExternalUpdates();
    h.setDisk("a=1\nb=agent\n");
    h.coordinator.noteFreshnessHint();
    expect(h.coordinator.change("a=corrected\nb=1\n")).toBe(true);
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    release();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.read.mock.invocationCallOrder[0]).toBeLessThan(h.write.mock.invocationCallOrder[0]!);
    expect(h.write).toHaveBeenCalledWith(
      expect.objectContaining({ source: "a=corrected\nb=agent\n", expectedRevision: "r1" }),
    );
    expect(h.disk().source).toBe("a=corrected\nb=agent\n");
  });

  it("waits for all holders, releases idempotently, and prevents clean eviction", async () => {
    const h = fixture();
    const firstRelease = h.coordinator.suspendExternalUpdates();
    const lastRelease = h.coordinator.suspendExternalUpdates();
    h.coordinator.noteFreshnessHint();
    expect(h.coordinator.dispose()).toBe(false);
    expect(h.coordinator.retireClean()).toBe(false);
    expect(h.coordinator.holdForRename()).toBeNull();
    firstRelease();
    firstRelease();
    expect(h.coordinator.getSnapshot().pending).toBe(true);
    expect(h.read).not.toHaveBeenCalled();
    h.coordinator.change("a=mine\nb=1\n");
    expect(h.write).not.toHaveBeenCalled();
    lastRelease();
    lastRelease();
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.coordinator.dispose()).toBe(true);
  });

  it("allows an accepted in-flight publication to acknowledge without starting newer work", async () => {
    const acknowledged = Promise.withResolvers<{ readonly revision: string }>();
    const write = vi.fn(() => acknowledged.promise);
    const h = fixture({
      write,
      read: async () => ({ source: "a=accepted\nb=1\n", revision: "r1" }),
    });
    h.coordinator.change("a=accepted\nb=1\n");
    const saved = h.coordinator.flushNow();
    const release = h.coordinator.suspendExternalUpdates();
    acknowledged.resolve({ revision: "r1" });
    await Promise.resolve();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: "a=accepted\nb=1\n",
      baselineRevision: "r1",
      pending: true,
      inFlight: false,
    });
    expect(write).toHaveBeenCalledTimes(1);
    release();
    expect(await saved).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("DocumentPersistenceCoordinator.applyEdit", () => {
  it("takes a planned edit into the working source and saves it like any change", async () => {
    const h = fixture();
    const version = h.coordinator.getSnapshot().editVersion;
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: version,
        patches: [{ start: 2, end: 3, replacement: "mine", expected: "1" }],
      }),
    ).toMatchObject({ accepted: true });
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=mine\nb=1\n",
      editVersion: version + 1,
      pending: true,
    });
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.disk().source).toBe("a=mine\nb=1\n");
  });

  it("refuses a plan made against an older working source", () => {
    const h = fixture();
    const planned = h.coordinator.getSnapshot().editVersion;
    h.coordinator.change("a=1\nb=typed since\n");
    const before = h.coordinator.getSnapshot();
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: planned,
        patches: [{ start: 2, end: 3, replacement: "mine" }],
      }),
    ).toEqual({ accepted: false, reason: "version" });
    expect(h.coordinator.getSnapshot()).toBe(before);
  });

  it.each([
    ["stale", [{ start: 2, end: 3, replacement: "x", expected: "9" }]],
    ["bounds", [{ start: 2, end: 99, replacement: "x" }]],
    [
      "overlap",
      [
        { start: 0, end: 3, replacement: "x" },
        { start: 2, end: 4, replacement: "y" },
      ],
    ],
  ] as const)(
    "refuses an unsafe plan (%s) and leaves the working source untouched",
    (reason, patches) => {
      const h = fixture();
      const before = h.coordinator.getSnapshot();
      expect(h.coordinator.applyEdit({ basedOnVersion: before.editVersion, patches })).toEqual({
        accepted: false,
        reason,
      });
      expect(h.coordinator.getSnapshot()).toBe(before);
      expect(h.write).not.toHaveBeenCalled();
    },
  );

  it("refuses while the document cannot take edits", () => {
    const h = fixture();
    const version = h.coordinator.getSnapshot().editVersion;
    const release = h.coordinator.holdForRename();
    expect(release).not.toBeNull();
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: version,
        patches: [{ start: 2, end: 3, replacement: "mine" }],
      }),
    ).toEqual({ accepted: false, reason: "unavailable" });
    release?.();
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: version,
        patches: [{ start: 2, end: 3, replacement: "mine" }],
      }),
    ).toMatchObject({ accepted: true });
  });

  it("keeps taking edits during a conflict, without publishing them", async () => {
    const h = fixture();
    h.setDisk("a=agent\nb=1\n");
    h.coordinator.change("a=mine\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(false);
    const conflicted = h.coordinator.getSnapshot();
    expect(conflicted.conflict).not.toBeNull();
    const writes = h.write.mock.calls.length;
    expect(
      h.coordinator.applyEdit({
        basedOnVersion: conflicted.editVersion,
        patches: [{ start: 9, end: 10, replacement: "2", expected: "1" }],
      }),
    ).toMatchObject({ accepted: true });
    expect(h.coordinator.getSnapshot()).toMatchObject({ draftSource: "a=mine\nb=2\n" });
    expect(h.coordinator.getSnapshot().conflict).not.toBeNull();
    expect(h.write.mock.calls.length).toBe(writes);
    expect(h.disk().source).toBe("a=agent\nb=1\n");
  });
});

describe("DocumentPersistenceCoordinator.pendingOnlyForRename", () => {
  it("is true only while a rename alone holds a clean document", () => {
    const h = fixture();
    expect(h.coordinator.pendingOnlyForRename()).toBe(false);
    const release = h.coordinator.holdForRename()!;
    expect(h.coordinator.getSnapshot().pending).toBe(true);
    expect(h.coordinator.pendingOnlyForRename()).toBe(true);
    // Another reason to be pending alongside the rename: no longer rename-only.
    const resume = h.coordinator.suspendExternalUpdates();
    expect(h.coordinator.pendingOnlyForRename()).toBe(false);
    resume();
    expect(h.coordinator.pendingOnlyForRename()).toBe(true);
    release();
    expect(h.coordinator.pendingOnlyForRename()).toBe(false);
  });
});

describe("DocumentPersistenceCoordinator.replaceIo", () => {
  it("lets only the current rename's holder redirect saves and reads", async () => {
    const h = fixture();
    const io = {
      write: vi.fn(async () => ({ revision: "moved-1" })),
      read: vi.fn(async () => ({ source: "a=1\nb=1\n", revision: "r0" })),
      classifyFailure,
    };
    expect(h.coordinator.replaceIo(() => {}, io)).toBe(false);
    const release = h.coordinator.holdForRename()!;
    expect(h.coordinator.replaceIo(() => {}, io)).toBe(false);
    expect(h.coordinator.replaceIo(release, io)).toBe(true);
    release();
    expect(h.coordinator.replaceIo(release, io)).toBe(false);
    h.coordinator.change("a=2\nb=1\n");
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(io.write).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
  });

  it("forgets a save sent to the old path", async () => {
    installSaveClock();
    const h = fixture({ keepLocalOverConflicts: true });
    h.write.mockRejectedValueOnce("lost");
    h.coordinator.change("a=2\nb=1\n");
    await vi.advanceTimersByTimeAsync(debounceMs);
    h.coordinator.change("a=1\nb=1\n");
    await vi.advanceTimersByTimeAsync(1_000);
    const release = h.coordinator.holdForRename()!;
    const { write, read } = h;
    expect(h.coordinator.replaceIo(release, { write, read, classifyFailure })).toBe(true);
    release();
    // The same text at the new path is someone else's.
    h.setDisk("a=2\nb=1\n");
    h.coordinator.noteFreshnessHint();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.coordinator.getSnapshot().draftSource).toBe("a=2\nb=1\n");
    // So a change there merges with typing that goes on past the save it refuses.
    h.write.mockImplementationOnce(async () => {
      h.setDisk("a=2\nb=9\n");
      h.coordinator.change("a=4\nb=1\n");
      throw "conflict";
    });
    h.coordinator.change("a=3\nb=1\n");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.disk().source).toBe("a=4\nb=9\n");
  });
});

describe("DocumentPersistenceCoordinator mutation outcomes", () => {
  it("replays an ambiguous logical intent but assigns a new ID to a later identical pair", async () => {
    vi.useFakeTimers();
    try {
      let disk = { source: "key=A\n", revision: "rA" };
      const intents: DocumentSaveIntent[] = [];
      const h = fixture({
        source: "key=A\n",
        revision: "rA",
        read: async () => disk,
        classifyFailure: (error) => (error === "transient" ? "transient" : "terminal"),
        write: async (intent) => {
          intents.push(intent);
          if (intents.length === 1) throw "transient";
          disk = { source: intent.source, revision: "rB" };
          return { revision: disk.revision };
        },
        retryDelaysMs: [1],
      });
      h.coordinator.change("key=B\n");
      const saved = h.coordinator.flushNow();
      await vi.advanceTimersByTimeAsync(1);
      expect(await saved).toBe(true);
      expect(intents[1]).toBe(intents[0]);
      disk = { source: "key=A\n", revision: "rA" };
      h.coordinator.noteFreshnessHint();
      expect(await h.coordinator.flushNow()).toBe(true);
      h.coordinator.change("key=B\n");
      expect(await h.coordinator.flushNow()).toBe(true);
      expect(intents[2]?.source).toBe(intents[0]?.source);
      expect(intents[2]?.expectedRevision).toBe(intents[0]?.expectedRevision);
      expect(intents[2]?.mutationId).not.toBe(intents[0]?.mutationId);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("restores a pending publication identity without inferring success from equal disk bytes", async () => {
    const intent: DocumentSaveIntent = {
      mutationId: "ambiguous-old",
      source: "a=mine\nb=1\n",
      expectedRevision: "r0",
      editVersion: 3,
    };
    const write = vi.fn(async (_intent: DocumentSaveIntent) => ({ revision: "r1" }));
    const h = fixture({ initialPublication: intent, draftSource: intent.source, write });
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(write.mock.calls[0]?.[0]).toBe(intent);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: intent.source,
      pending: false,
      publicationIntent: null,
    });
  });

  it("goes on saving when another editor takes a draft whose conflict could not be replaced", async () => {
    installSaveClock();
    const h = fixture({
      keepLocalOverConflicts: true,
      draftSource: "a=2\nb=1\n",
      initialConflict: { externalSource: "a=9\nb=1\n", externalRevision: "earlier" },
    });
    h.setDisk("a=8\nb=1\n");
    h.coordinator.change("a=2\nb=3\n");
    await vi.advanceTimersByTimeAsync(100);
    expect(h.coordinator.getSnapshot().error).not.toBeNull();
    h.coordinator.yieldToOtherEditor();
    await vi.advanceTimersByTimeAsync(60_000);
    // The other editor's "a" stands; only what was typed here is added.
    expect(h.disk().source).toBe("a=8\nb=3\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({ pending: false, error: null });
  });

  it("asks, rather than bring back undone text, when an earlier session's save had landed", async () => {
    const landed: DocumentSaveIntent = {
      mutationId: "landed-before-restart",
      source: "a=2\nb=1\n",
      expectedRevision: "r0",
      editVersion: 1,
    };
    // The person undid a=2 before the app closed, and another program then set b=9.
    const h = fixture({
      initialPublication: landed,
      draftSource: "a=1\nb=1\n",
      keepLocalOverConflicts: true,
    });
    h.setDisk("a=2\nb=9\n");
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.disk().source).toBe("a=2\nb=9\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: "a=1\nb=1\n",
      restoredDraft: true,
      conflict: { externalSource: "a=2\nb=9\n" },
    });
  });

  it.each(["target_changed", "operation"] as const)(
    "goes on saving after %s, showing the failure only once it lasts",
    async (kind) => {
      installSaveClock();
      let healed = false;
      const h = fixture({
        retryDelaysMs: [0],
        write: async () => {
          if (!healed) throw kind;
          return { revision: "saved" };
        },
        classifyFailure: () => kind,
      });
      h.coordinator.change("a=mine\nb=1\n");
      await vi.advanceTimersByTimeAsync(debounceMs);
      expect(h.coordinator.getSnapshot().error).toBe(kind);
      expect(h.coordinator.change("a=mine\nb=2\n")).toBe(true);
      healed = true;
      await vi.runAllTimersAsync();
      expect(h.coordinator.getSnapshot()).toMatchObject({
        error: null,
        attention: null,
        pending: false,
        draftSource: "a=mine\nb=2\n",
        baselineSource: "a=mine\nb=2\n",
      });
    },
  );

  it("backs off and shows a lasting failure once while the person goes on typing", async () => {
    installSaveClock();
    let full = true;
    const h = fixture({ classifyFailure: () => "transient" });
    const save = h.write.getMockImplementation()!;
    h.write.mockImplementation((intent) => (full ? Promise.reject("full") : save(intent)));
    const shown: unknown[] = [];
    h.coordinator.subscribe(() => {
      const { error } = h.coordinator.getSnapshot();
      if (error !== (shown.at(-1) ?? null)) shown.push(error);
    });
    const typeFor = async (seconds: number) => {
      for (let second = 0; second < seconds; second += 1) {
        h.coordinator.change(`${h.coordinator.getSnapshot().draftSource}k${second}=1\n`);
        await vi.advanceTimersByTimeAsync(1_000);
      }
    };
    await typeFor(4);
    expect(shown).toEqual([]);
    await typeFor(56);
    expect(h.write).toHaveBeenCalledTimes(6);
    expect(shown).toEqual(["full"]);
    full = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shown).toEqual(["full", null]);
    expect(h.disk().source).toBe(h.coordinator.getSnapshot().draftSource);
    // The next save that fails is a new one: quiet and quick again.
    full = true;
    h.write.mockClear();
    await typeFor(4);
    expect(h.write).toHaveBeenCalledTimes(3);
    expect(shown).toEqual(["full", null]);
    // So does text whose check fails before any save of it, asked for before or after typing.
    full = false;
    const read = h.read.getMockImplementation()!;
    for (const check of [
      () => h.coordinator.noteFreshnessHint(),
      () => h.coordinator.noteMutationFailure("unknown"),
    ]) {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.coordinator.getSnapshot()).toMatchObject({ pending: false, error: null });
      h.write.mockClear();
      h.read.mockImplementation(() => Promise.reject("closed"));
      check();
      h.coordinator.change("a=2\n");
      check();
      await vi.advanceTimersByTimeAsync(4_500);
      expect(h.write).not.toHaveBeenCalled();
      h.read.mockImplementation(read);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.disk().source).toBe("a=2\n");
      h.coordinator.change("a=3\n");
    }
  });

  it("goes on after a conflict meets a save already failing", async () => {
    installSaveClock();
    let attempts = 0;
    const read = vi.fn(async () => ({ source: "a=1\nb=1\n", revision: "same" }));
    const h = fixture({
      retryDelaysMs: [0],
      write: async () => {
        attempts += 1;
        if (attempts <= 1) throw "operation";
        if (attempts === 2) throw "conflict";
        return { revision: "saved" };
      },
      read,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "operation"),
    });
    h.coordinator.change("a=mine\nb=1\n");
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalled();
    expect(h.coordinator.getSnapshot()).toMatchObject({
      error: null,
      pending: false,
      baselineRevision: "saved",
    });
  });

  // The save of a=2 fails, the person goes on, and the file meanwhile holds `theirs`.
  it.each([
    [
      "changed nothing, so typing on merges",
      ["unchanged"],
      "a=1\nb=9\n",
      "a=5\nb=1\n",
      "a=5\nb=9\n",
    ],
    [
      "changed nothing, so an undo takes the same text from elsewhere",
      ["unchanged"],
      "a=2\nb=1\n",
      "a=1\nb=1\n",
      "a=2\nb=1\n",
    ],
    ["changed nothing, so an undo merges", ["unchanged"], "a=1\nb=9\n", "a=1\nb=1\n", "a=1\nb=9\n"],
    [
      "may have landed, before another that changed nothing",
      ["lost", "unchanged"],
      "a=2\nb=9\n",
      "a=1\nb=1\n",
      "a=1\nb=1\n",
    ],
  ])("after a failed save that %s", async (_, failures, theirs, next, saved) => {
    installSaveClock();
    const h = fixture({
      keepLocalOverConflicts: true,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "transient"),
      describeOutcome: (error) => (error === "unchanged" ? "unchanged" : null),
    });
    for (const failure of failures) h.write.mockRejectedValueOnce(failure);
    h.coordinator.change("a=2\nb=1\n");
    await vi.advanceTimersByTimeAsync(debounceMs);
    if (failures.length > 1) {
      h.coordinator.change("a=3\nb=1\n");
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(h.write).toHaveBeenCalledTimes(failures.length);
    h.setDisk(theirs);
    h.coordinator.change(next);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.disk().source).toBe(saved);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      draftSource: saved,
      pending: false,
      // What a save replaced is offered back.
      recoverySource: saved === next ? theirs : null,
    });
  });

  it.each([
    { since: "" },
    { since: " and the app reconnected", reconnects: true },
    { since: " and a check failed", checkFails: true },
    { since: " and the edit was undone", next: "a=1\n" },
  ])(
    "settles once a merge the view put off twice is taken, after a save failed for long$since",
    async ({ next = "a=3\n", reconnects = false, checkFails = false }) => {
      installSaveClock();
      let full = true;
      let composing = true;
      const h = fixture({
        classifyFailure: () => "transient",
        describeOutcome: () => "unchanged",
        prepareExternalUpdate: () => (composing ? "defer" : () => {}),
      });
      const save = h.write.getMockImplementation()!;
      h.write.mockImplementation((intent) => (full ? Promise.reject("full") : save(intent)));
      h.coordinator.change("a=2\nb=1\n");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(h.coordinator.getSnapshot().error).toBe("full");
      h.coordinator.change(`${next}b=1\n`);
      h.setDisk("a=1\nb=9\n");
      full = false;
      if (checkFails) h.read.mockRejectedValueOnce("unreadable");
      if (reconnects) {
        h.coordinator.setConnected(false);
        h.coordinator.setConnected(true);
      }
      await vi.advanceTimersByTimeAsync(60_000);
      h.coordinator.resumeExternalUpdates();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.write).toHaveBeenCalledTimes(4);
      composing = false;
      h.coordinator.resumeExternalUpdates();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.disk().source).toBe(`${next}b=9\n`);
      expect(h.coordinator.getSnapshot()).toMatchObject({
        draftSource: `${next}b=9\n`,
        pending: false,
        error: null,
      });
    },
  );

  it.each([
    ["the version", false],
    ["the newest of two versions", true],
  ])("offers back %s that a save replaced after failing for long", async (_, again) => {
    installSaveClock();
    let full = false;
    const h = fixture({
      keepLocalOverConflicts: true,
      reconcile: () => null,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "transient"),
    });
    const save = h.write.getMockImplementation()!;
    h.write.mockImplementation((intent) => (full ? Promise.reject("full") : save(intent)));
    h.setDisk("b=8\n");
    h.read.mockImplementationOnce(async () => {
      full = true;
      return h.disk();
    });
    h.coordinator.change("a=2\n");
    await vi.advanceTimersByTimeAsync(1_000);
    if (again) {
      h.setDisk("b=9\n");
      h.coordinator.change("a=3\n");
    }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.coordinator.getSnapshot()).toMatchObject({ error: "full", recoverySource: null });
    full = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.disk().source).toBe(again ? "a=3\n" : "a=2\n");
    expect(h.coordinator.getSnapshot()).toMatchObject({
      pending: false,
      recoverySource: again ? "b=9\n" : "b=8\n",
    });
  });

  async function waitingToRetry() {
    installSaveClock();
    const write = vi.fn(async () => ({ revision: "saved" })).mockRejectedValueOnce("operation");
    const { coordinator } = fixture({
      retryDelaysMs: [3_600_000],
      write,
      classifyFailure: () => "operation",
    });
    coordinator.change("a=mine\nb=1\n");
    await vi.advanceTimersByTimeAsync(debounceMs);
    expect(write).toHaveBeenCalledOnce();
    expect(coordinator.getSnapshot()).toMatchObject({
      error: "operation",
      inFlight: false,
      retrying: true,
    });
    return { coordinator, write };
  }

  it("goes on after reconnecting during a failed save's delay", async () => {
    const { coordinator, write } = await waitingToRetry();
    coordinator.setConnected(false);
    coordinator.setConnected(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(2);
    expect(coordinator.getSnapshot()).toMatchObject({ error: null, pending: false });
  });

  it("saves at once when asked, without waiting out a failed save's delay", async () => {
    const { coordinator, write } = await waitingToRetry();
    expect(await coordinator.flushNow()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(coordinator.getSnapshot()).toMatchObject({ error: null, pending: false });
  });

  it("releases only the exact recovered namespace holder and preserves newer source through destination publication", async () => {
    let destination = { source: "frozen", revision: "r-frozen" };
    const coordinator = new DocumentPersistenceCoordinator({
      source: "frozen",
      revision: "r-frozen",
      draftSource: "newer working source",
      initialCurrentMissing: true,
      initialAttention: "outcome_unknown",
      initialAttentionMutationId: "rename-id",
      reconcile: () => null,
      read: async () => {
        throw new Error("The missing original path must not be read");
      },
      write: async () => {
        throw new Error("The missing original path must not be written");
      },
      classifyFailure: () => "terminal",
    });
    expect(coordinator.holdForRecoveredRename("other-id", "r-frozen")).toBeNull();
    expect(coordinator.holdForRecoveredRename("rename-id", "different-revision")).toBeNull();
    const release = coordinator.holdForRecoveredRename("rename-id", "r-frozen")!;
    expect(coordinator.acknowledgeRecoveredRename(() => {}, "rename-id")).toBe(false);
    expect(coordinator.acknowledgeRecoveredRename(release, "other-id")).toBe(false);
    expect(coordinator.getSnapshot()).toMatchObject({
      currentMissing: true,
      attention: "outcome_unknown",
      draftSource: "newer working source",
    });
    expect(coordinator.acknowledgeRecoveredRename(release, "rename-id")).toBe(true);
    expect(
      coordinator.replaceIo(release, {
        read: async () => destination,
        write: async (intent) => {
          if (intent.expectedRevision !== destination.revision)
            throw new Error("wrong destination baseline");
          destination = { source: intent.source, revision: "r-newer" };
          return { revision: destination.revision };
        },
        classifyFailure: () => "terminal",
      }),
    ).toBe(true);
    release();
    expect(coordinator.acknowledgeRecoveredRename(release, "rename-id")).toBe(false);
    expect(await coordinator.flushNow()).toBe(true);
    expect(destination).toEqual({ source: "newer working source", revision: "r-newer" });
    expect(coordinator.getSnapshot()).toMatchObject({
      currentMissing: false,
      attention: null,
      draftSource: "newer working source",
      pending: false,
    });
  });
  it("does not infer a matching disk snapshot is saved while retained attention exists", async () => {
    const attention = {
      recoveryId: "recovery",
      mutationId: "save",
      retainedPaths: ["/private/A"],
      message: "Review.",
    };
    const h = fixture({
      source: "C",
      revision: "rC",
      read: async () => ({ source: "C", revision: "rC", publicationAttention: attention }),
    });
    await observeAttention(h);
    h.coordinator.noteFreshnessHint();
    h.coordinator.setConnected(false);
    h.coordinator.setConnected(true);
    expect(await h.coordinator.flushNow()).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      attention: "recovery_required",
      publicationAttention: attention,
      pending: true,
    });
    expect(h.write).not.toHaveBeenCalled();
  });

  it("requires the displayed revision and durable resolution, retaining newer draft and pending input", async () => {
    const attention = {
      recoveryId: "review",
      mutationId: "old",
      retainedPaths: ["/private/A"],
      message: "Review.",
    };
    let disk: DocumentPersistenceReadResult = {
      source: "C",
      revision: "rC",
      publicationAttention: attention,
    };
    const resolve = vi.fn(async () => {
      disk = { source: "C", revision: "rC" };
      return { revision: "rC" };
    });
    const h = fixture({
      source: "A",
      read: async () => disk,
      resolve,
    });
    await observeAttention(h, "D");
    expect(await h.coordinator.resolveRetainedAttention("review", "old-presented-revision")).toBe(
      false,
    );
    expect(resolve).not.toHaveBeenCalled();
    const release = h.coordinator.suspendExternalUpdates();
    expect(await h.coordinator.resolveRetainedAttention("review", "rC")).toBe(false);
    release();
    h.coordinator.change("E");
    expect(await h.coordinator.resolveRetainedAttention("review", "rC")).toBe(true);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: "C",
      draftSource: "E",
      attention: null,
      conflict: { externalSource: "C", externalRevision: "rC" },
      pending: true,
    });
    expect(h.write).not.toHaveBeenCalled();
  });

  it("confirms the durable authorized revision on a second try without resolving twice", async () => {
    const attention = {
      recoveryId: "review",
      mutationId: "old",
      retainedPaths: ["/private/A"],
      message: "Review.",
    };
    let resolved = false;
    let loseConfirmation = true;
    const resolve = async () => {
      if (resolved) throw new Error("Resolution is not repeatable");
      resolved = true;
      return { revision: "rC" };
    };
    const read = async () => {
      if (resolved && loseConfirmation) {
        loseConfirmation = false;
        throw new Error("Disconnected");
      }
      return {
        source: "C",
        revision: "rC",
        ...(resolved ? {} : { publicationAttention: attention }),
      };
    };
    const h = fixture({ source: "A", resolve, read });
    await observeAttention(h, "D");
    expect(await h.coordinator.resolveRetainedAttention("review", "rC")).toBe(false);
    const durable = h.checkpoint()!;
    expect(durable.authorizedCurrentReview).toEqual({
      recoveryId: "review",
      currentRevision: "rC",
    });
    expect(durable).toMatchObject({
      baselineSource: "A",
      draftSource: "D",
      publicationAttention: attention,
    });
    expect(await h.coordinator.resolveRetainedAttention("review", "rC")).toBe(true);
    expect(h.checkpoint()).toMatchObject({
      authorizedCurrentReview: null,
      attention: null,
      baselineSource: "C",
      draftSource: "D",
      conflict: { externalSource: "C", externalRevision: "rC" },
    });
  });

  it("keeps reviewed absence pending even for equal historical source, then creates only through a distinct exclusive intent", async () => {
    vi.useFakeTimers();
    try {
      const source = "key=A\n";
      const attention = {
        recoveryId: "absent",
        mutationId: "old",
        retainedPaths: ["/private/A"],
        message: "Review.",
      };
      let current: DocumentPersistenceCurrentReview = {
        source,
        revision: "r0",
        publicationAttention: attention,
      };
      const write = vi.fn(async (intent: DocumentSaveIntent) => {
        if (!intent.createOnly || !current.missing) throw "conflict";
        current = { source: intent.source, revision: "created" };
        return { revision: "created" };
      });
      const resolve = vi.fn(async () => {
        if (!current.missing) throw "conflict";
        current = { missing: true, revision: null };
        return { revision: null };
      });
      const h = fixture({
        source,
        write,
        resolve,
        readForReview: async () => current,
        read: async () => {
          if (current.missing) throw "not_found";
          return current;
        },
      });
      await observeAttention(h);
      current = { missing: true, revision: null, publicationAttention: attention };
      expect(await h.coordinator.resolveRetainedAttention("absent", null)).toBe(true);
      expect(h.coordinator.getSnapshot()).toMatchObject({
        baselineSource: source,
        baselineRevision: "r0",
        draftSource: source,
        currentMissing: true,
        pending: true,
        attention: null,
        publicationIntent: null,
      });
      h.coordinator.change("key=typed\n");
      h.coordinator.noteFreshnessHint();
      h.coordinator.setConnected(false);
      h.coordinator.setConnected(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await h.coordinator.flushNow()).toBe(false);
      expect(write).not.toHaveBeenCalled();
      const release = h.coordinator.suspendExternalUpdates();
      expect(await h.coordinator.recreateMissingCurrent()).toBe(false);
      release();
      expect(await h.coordinator.recreateMissingCurrent()).toBe(true);
      expect(write.mock.calls[0]?.[0]).toMatchObject({ source: "key=typed\n", createOnly: true });
      expect(write.mock.calls[0]?.[0].mutationId).not.toBe(attention.mutationId);
      expect(current).toEqual({ source: "key=typed\n", revision: "created" });
      expect(h.coordinator.getSnapshot()).toMatchObject({
        currentMissing: false,
        pending: false,
        draftSource: "key=typed\n",
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("requires absent current before and after nullable resolution, including explicit replay after lost confirmation", async () => {
    const attention = {
      recoveryId: "absence-replay",
      mutationId: "old",
      retainedPaths: ["/private/A"],
      message: "Review.",
    };
    let current: DocumentPersistenceCurrentReview = {
      source: "key=C\n",
      revision: "present",
      publicationAttention: attention,
    };
    let loseConfirmation = false;
    let resolved = false;
    const resolve = vi.fn(async () => {
      resolved = true;
      loseConfirmation = true;
      return { revision: null };
    });
    const h = fixture({
      source: "key=A\n",
      resolve,
      read: async () => ({
        source: "key=C\n",
        revision: "present",
        publicationAttention: attention,
      }),
      readForReview: async () => {
        if (loseConfirmation) {
          loseConfirmation = false;
          throw new Error("Confirmation lost");
        }
        return current.missing
          ? { ...current, publicationAttention: resolved ? null : attention }
          : current;
      },
    });
    await observeAttention(h, "key=B\n");
    expect(await h.coordinator.resolveRetainedAttention("absence-replay", null)).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    current = { missing: true, revision: null };
    expect(await h.coordinator.resolveRetainedAttention("absence-replay", null)).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      attention: "recovery_required",
      draftSource: "key=B\n",
      pending: true,
    });
    expect(h.coordinator.getSnapshot().authorizedCurrentReview).toEqual({
      recoveryId: "absence-replay",
      currentRevision: null,
    });
    expect(await h.coordinator.resolveRetainedAttention("absence-replay", null)).toBe(true);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      currentMissing: true,
      pending: true,
      baselineSource: "key=A\n",
      draftSource: "key=B\n",
      attention: null,
    });
    expect(h.write).not.toHaveBeenCalled();
  });
  it("replays a recovered create-only intent while current is missing without requiring a new edit or mutation ID", async () => {
    const source = "key=A\n";
    const intent: DocumentSaveIntent = {
      mutationId: "recovered-exclusive-create",
      source,
      expectedRevision: "r0",
      editVersion: 1,
      createOnly: true,
    };
    const acknowledgement = Promise.withResolvers<{ readonly revision: string }>();
    const write = vi.fn(() => acknowledgement.promise);
    const h = fixture({
      source,
      initialCurrentMissing: true,
      initialPublication: intent,
      write,
    });
    const replay = h.coordinator.flushNow();
    await Promise.resolve();
    expect(write).toHaveBeenCalledExactlyOnceWith(intent);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      currentMissing: true,
      pending: true,
      inFlight: true,
      publicationIntent: intent,
      draftSource: source,
    });
    acknowledgement.resolve({ revision: "created" });
    expect(await replay).toBe(true);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      currentMissing: false,
      pending: false,
      publicationIntent: null,
      baselineRevision: "created",
      draftSource: source,
    });
    expect(h.read).not.toHaveBeenCalled();
    h.coordinator.dispose();
  });
});

describe("durable authorized current confirmation", () => {
  const attention = {
    recoveryId: "authorized",
    mutationId: "old",
    retainedPaths: ["/private/A"],
    message: "Review.",
  };

  /** The server accepted revision rC, but the read confirming it was lost. */
  async function authorizedFixture(confirm: () => Promise<DocumentPersistenceReadResult>) {
    let confirmations = 0;
    const resolve = vi.fn(async () => ({ revision: "rC" }));
    const h = fixture({
      source: "A",
      resolve,
      read: async () => {
        if (resolve.mock.calls.length === 0)
          return { source: "C", revision: "rC", publicationAttention: attention };
        confirmations += 1;
        if (confirmations === 1) throw new Error("Disconnected");
        return confirm();
      },
    });
    await observeAttention(h, "D");
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(false);
    expect(h.coordinator.getSnapshot().authorizedCurrentReview).toEqual({
      recoveryId: "authorized",
      currentRevision: "rC",
    });
    return { ...h, resolve };
  }

  it("does not move an authorization to another revision or adopt changed current bytes", async () => {
    const h = await authorizedFixture(async () => ({ source: "new current", revision: "rNew" }));
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rNew")).toBe(false);
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      baselineSource: "A",
      draftSource: "D",
      publicationAttention: attention,
      authorizedCurrentReview: { recoveryId: "authorized", currentRevision: "rC" },
    });
    expect(h.resolve).toHaveBeenCalledOnce();
  });

  it("invalidates old authorization when confirmation discovers a new retained publication", async () => {
    const next = { ...attention, recoveryId: "new-recovery", mutationId: "new-mutation" };
    const h = await authorizedFixture(async () => ({
      source: "new current",
      revision: "rNew",
      publicationAttention: next,
    }));
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      authorizedCurrentReview: null,
      publicationAttention: next,
      baselineSource: "A",
      draftSource: "D",
    });
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(false);
    expect(h.resolve).toHaveBeenCalledOnce();
  });

  it("blocks confirmation at failed durable admission while retaining the resolved phase for retry", async () => {
    let resolved = false;
    let failAdmission = true;
    const h = fixture({
      source: "A",
      resolve: async () => {
        if (resolved) throw new Error("Resolution cannot be repeated");
        resolved = true;
        return { revision: "rC" };
      },
      read: async () => {
        if (resolved && failAdmission)
          throw new Error("Confirmation crossed failed journal admission");
        return {
          source: "C",
          revision: "rC",
          ...(resolved ? {} : { publicationAttention: attention }),
        };
      },
      persistAuthorizedCurrentReview: async () => {
        if (failAdmission) throw new Error("Quota");
      },
    });
    await observeAttention(h, "D");
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      authorizedCurrentReview: { recoveryId: "authorized", currentRevision: "rC" },
      baselineSource: "A",
      draftSource: "D",
      attention: "recovery_required",
    });
    failAdmission = false;
    expect(await h.coordinator.resolveRetainedAttention("authorized", "rC")).toBe(true);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      authorizedCurrentReview: null,
      baselineSource: "C",
      draftSource: "D",
      attention: null,
    });
  });

  it("settles the journal with newer typing made during guarded confirmation", async () => {
    const entered = Promise.withResolvers<void>();
    const confirmation = Promise.withResolvers<DocumentPersistenceReadResult>();
    const h = await authorizedFixture(() => {
      entered.resolve();
      return confirmation.promise;
    });
    const accepting = h.coordinator.resolveRetainedAttention("authorized", "rC");
    await entered.promise;
    h.coordinator.change("new typing");
    confirmation.resolve({ source: "C", revision: "rC" });
    expect(await accepting).toBe(true);
    expect(h.checkpoint()).toMatchObject({
      authorizedCurrentReview: null,
      baselineSource: "C",
      draftSource: "new typing",
      pending: true,
      conflict: { externalSource: "C", externalRevision: "rC" },
    });
    expect(h.coordinator.getSnapshot().draftSource).toBe("new typing");
    expect(h.resolve).toHaveBeenCalledOnce();
  });
});
