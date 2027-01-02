import { latexDocumentInputs } from "../../latex/latexDocumentInputs";
import { restoreComparedText } from "../../fileSurfaces/restoreComparedText";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import type { MarkdownPersistenceTransport } from "./markdownPersistenceTransport";
import {
  asRecoveryCopyFailure,
  RecoveryCopyFailure,
  recoveryCopyFailureKind,
  type MarkdownDraftCheckpoint,
  type MarkdownDraftCheckpointStore,
} from "./markdownDraftCheckpoint";

vi.mock("./markdownPersistenceTransport", () => ({ createMarkdownPersistenceTransport: vi.fn() }));

import {
  adoptRendererRegistry,
  documentKeepsCheckpoint,
  documentReconcileStrategy,
  documentTracksSourceChanges,
  keepBothVersions,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceTarget,
} from "./markdownPersistenceRegistry";

const target: MarkdownPersistenceTarget = {
  environmentId: EnvironmentId.make("synthetic-environment"),
  cwd: "/synthetic-workspace",
  relativePath: "notes.md",
};
const initial: ProjectReadFileResult = {
  relativePath: target.relativePath,
  contents: "A",
  revision: "rA",
  byteLength: 1,
  truncated: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function durableStore() {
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
  return { store, values };
}

function setup(options: { cleanTtlMs?: number; cleanLimit?: number } = {}) {
  let source = "A";
  let revision = "rA";
  const transport: MarkdownPersistenceTransport = {
    write: vi.fn(async (intent: MarkdownSaveIntent) => {
      if (intent.expectedRevision !== revision) throw "conflict";
      source = intent.source;
      revision = `r${source}`;
      return { revision };
    }),
    read: vi.fn(async () => ({ source, revision })),
    classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
    subscribe: vi.fn(() => vi.fn()),
    project: vi.fn(),
  };
  const createTransport = vi.fn(() => transport);
  const registry = new MarkdownPersistenceRegistry({
    keepLocalOverConflicts: false,
    checkpointStore: durableStore().store,
    createTransport,
    debounceMs: 250,
    ...options,
  });
  return {
    registry,
    transport,
    createTransport,
    externalChange(next: string) {
      source = next;
      revision = `r${next}`;
    },
  };
}

describe("MarkdownPersistenceRegistry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("restores only the two compared complete TeX versions through the existing lease", async () => {
    const { registry, transport } = setup();
    const file = { ...target, relativePath: "paper.tex" };
    const lease = await registry.open(file);
    const a = { contents: "A", revision: "rA", truncated: false };
    const b = { contents: "% opaque\r\n\\mystery{🌍}\n", revision: "history", truncated: false };
    const attempt = (disk = a, retained = b, available = true) =>
      restoreComparedText(
        lease,
        file.relativePath,
        a,
        "old.tex",
        b,
        async (path) => (path === "old.tex" ? retained : disk),
        () => available,
      );
    try {
      expect(await attempt({ ...a, revision: "rB" })).toBe(false);
      expect(await attempt(a, { ...b, contents: "mutated inode" })).toBe(false);
      expect(await attempt(a, { ...b, truncated: true })).toBe(false);
      expect(await attempt(a, b, false)).toBe(false);
      let pending = true;
      const unregister = latexDocumentInputs.register({
        target: file,
        root: file.relativePath,
        finish: () => false,
        pending: () => pending,
        inspect: () => "unconverted",
        commit: () => "unconverted",
      });
      try {
        expect(await attempt()).toBe(false);
        pending = false;
        const restoring = attempt();
        pending = true;
        expect(await restoring).toBe(false);
      } finally {
        unregister();
      }
      expect(transport.write).not.toHaveBeenCalled();
      expect(await attempt()).toBe(true);
      expect(await transport.read()).toMatchObject({ source: b.contents });
      expect(await attempt()).toBe(false);
      expect(transport.write).toHaveBeenCalledTimes(1);
    } finally {
      lease.release();
    }
  });

  it.each(["before comparison reads", "during the final read"])(
    "blocks a chapter restore if the root pane holds Visual input %s",
    async (when) => {
      const { registry, transport } = setup();
      const chapter = { ...target, relativePath: "walk-details.tex" };
      const root = { ...target, relativePath: "Complex paper.tex" };
      const lease = await registry.open(chapter);
      const current = { contents: "A", revision: "rA", truncated: false };
      const retained = { contents: "B\r\n", revision: "old", truncated: false };
      const finish = vi.fn(() => false);
      const commit = vi.fn(() => "unconverted" as const);
      const register = (owner: MarkdownPersistenceTarget, pending: () => boolean) =>
        latexDocumentInputs.register({
          target: owner,
          root: owner.relativePath,
          pending,
          finish,
          commit,
          inspect: () => "unconverted",
        });
      let pending = when === "before comparison reads";
      const releases = [
        register(chapter, () => false),
        register(root, () => pending),
        register({ ...root, cwd: "/other" }, () => true),
        register({ ...root, environmentId: EnvironmentId.make("other") }, () => true),
      ];
      const read = vi.fn(async (path: string) => {
        if (path === "old.tex") return retained;
        pending = true;
        return current;
      });
      const attempt = (reader: (path: string) => Promise<typeof current>) =>
        restoreComparedText(
          lease,
          chapter.relativePath,
          current,
          "old.tex",
          retained,
          reader,
          () => true,
        );
      try {
        expect(await attempt(read)).toBe(false);
        expect(read).toHaveBeenCalledTimes(when === "before comparison reads" ? 0 : 2);
        expect(transport.write).not.toHaveBeenCalled();
        expect(lease.getSnapshot()).toMatchObject({
          draftSource: "A",
          editVersion: 0,
          pending: false,
        });
        pending = false;
        expect(await attempt(async (path) => (path === "old.tex" ? retained : current))).toBe(true);
        expect(transport.write).toHaveBeenCalledTimes(1);
        expect(await transport.read()).toMatchObject({ source: retained.contents });
        expect(finish).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
      } finally {
        for (const release of releases) release();
        lease.release();
      }
    },
  );

  it("settles a cached clean session on reopen instead of assuming equal disk bytes are clean", async () => {
    const { registry, transport } = setup();
    const first = registry.acquire(target, initial)!;
    first.release();
    const publicationAttention = {
      recoveryId: "retained-after-close",
      mutationId: "mutation-after-close",
      retainedPaths: [".scient/retained/late-object.md"],
      message: "Another writer displaced this file.",
    };
    vi.mocked(transport.read).mockResolvedValue({
      source: "A",
      revision: "rA",
      publicationAttention,
    });
    const reopened = await registry.open(target);
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.getSnapshot()).toMatchObject({
      publicationAttention,
      attention: "recovery_required",
      draftSource: "A",
      pending: true,
    });
    expect(await reopened.flushNow()).toBe(false);
    expect(transport.write).not.toHaveBeenCalled();
    reopened.release();
  });

  it("reopens a persisted missing-current draft against its historical baseline without fabricating an empty disk file or saving it", async () => {
    const { transport } = setup();
    const { store, values } = durableStore();
    const key = projectFileOperationKey(target);
    const checkpoint: MarkdownDraftCheckpoint = {
      token: "owned-copy",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "A",
      currentMissing: true,
      conflict: false,
    };
    values.set(key, checkpoint);
    const registry = new MarkdownPersistenceRegistry({
      createTransport: () => ({
        ...transport,
        readForReview: async () => ({ missing: true, revision: null }),
      }),
      checkpointStore: store,
      cleanTtlMs: 1,
      cleanLimit: 0,
    });
    const lease = await registry.open(target);
    expect(lease.getSnapshot()).toMatchObject({
      currentMissing: true,
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "A",
      pending: true,
    });
    expect(await lease.flushNow()).toBe(false);
    expect(registry.forgetClean(target)).toBe(false);
    expect(transport.write).not.toHaveBeenCalled();
    lease.release();
    await vi.advanceTimersByTimeAsync(500);
    expect(registry.has(target)).toBe(true);
    expect(registry.forgetClean(target)).toBe(false);
    expect(values.get(key)).toMatchObject({
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "A",
      currentMissing: true,
    });
    const reopened = await registry.open(target);
    expect(reopened.documentId).toBe(lease.documentId);
    expect(reopened.getSnapshot()).toMatchObject({ currentMissing: true, pending: true });
    reopened.release();
  });

  it("retains unconverted input through released views and blocks publication and departure cleanup", async () => {
    const { registry, transport } = setup({ cleanTtlMs: 1, cleanLimit: 0 });
    const first = registry.acquire(target, initial)!;
    const pending = { message: "Cannot safely write this edit.", payload: { text: "Unconverted" } };
    const notify = vi.fn();
    const unsubscribe = first.subscribe(notify);
    first.retainPendingInput(pending);
    expect(notify).toHaveBeenCalled();
    expect(registry.getSnapshot()[0]).toMatchObject({ pending: true, attention: true });
    expect(first.change("Unsafe", 0)).toBe(false);
    expect(
      first.applyEdit({
        basedOnVersion: 0,
        patches: [{ start: 0, end: 1, replacement: "Unsafe", expected: "A" }],
      }),
    ).toEqual({ accepted: false, reason: "unavailable" });
    expect(await first.flushNow()).toBe(false);
    expect(await registry.flushTarget(target)).toBe(false);
    expect(first.holdForRename()).toBeNull();
    expect(registry.forgetClean(target)).toBe(false);
    unsubscribe();
    first.release();
    await vi.advanceTimersByTimeAsync(10);
    expect(registry.has(target)).toBe(true);
    const reopened = registry.acquire(target, null)!;
    expect(reopened.getPendingInput()).toBe(pending);
    expect(reopened.getSnapshot().draftSource).toBe("A");
    expect(transport.write).not.toHaveBeenCalled();
    expect(reopened.claimPendingInput()).toBe(true);
    reopened.retainPendingInput(null);
    expect(registry.getSnapshot()[0]).toMatchObject({ pending: false, attention: false });
    reopened.release();
  });

  it("keeps outside source out of a pending rich input and verifies it before publishing a correction", async () => {
    const { registry, transport, externalChange } = setup();
    const lease = registry.acquire(target, initial)!;
    lease.retainPendingInput({ message: "Pending input", payload: {} });
    externalChange("Agent");
    lease.noteFreshnessHint();
    await vi.advanceTimersByTimeAsync(500);
    expect(lease.getSnapshot().draftSource).toBe("A");
    expect(transport.read).not.toHaveBeenCalled();
    lease.retainPendingInput(null);
    expect(lease.change("Corrected", 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(lease.getSnapshot()).toMatchObject({
      draftSource: "Corrected",
      conflict: { externalSource: "Agent", externalRevision: "rAgent" },
    });
    expect(transport.write).not.toHaveBeenCalled();
    lease.release();
  });

  it("protects a pending buffer from another lease and hands it off only after its owner releases", () => {
    const { registry } = setup();
    const first = registry.acquire(target, initial)!;
    const second = registry.acquire(target, null)!;
    const original = { message: "First pending", payload: { text: "First" } };
    const newer = { message: "Newer pending", payload: { text: "Newer" } };
    expect(first.retainPendingInput(original)).toBe(true);
    expect(second.canEditPendingInput()).toBe(false);
    expect(second.claimPendingInput()).toBe(false);
    expect(second.retainPendingInput(null)).toBe(false);
    expect(second.retainPendingInput(newer)).toBe(false);
    expect(first.retainPendingInput(newer)).toBe(true);
    expect(second.getPendingInput()).toBe(newer);
    first.release();
    expect(second.canEditPendingInput()).toBe(true);
    expect(second.retainPendingInput(null)).toBe(false);
    expect(second.claimPendingInput()).toBe(true);
    expect(first.retainPendingInput(null)).toBe(false);
    expect(second.getPendingInput()).toBe(newer);
    expect(second.retainPendingInput(null)).toBe(true);
    expect(registry.getSnapshot()[0]).toMatchObject({ pending: false, attention: false });
    second.release();
  });

  it("protects pending input between rich editors sharing one lease and releases the claim without discarding input", () => {
    const { registry } = setup();
    const lease = registry.acquire(target, initial)!;
    const firstEditor = {};
    const secondEditor = {};
    const pending = { message: "Pending", payload: {} };
    expect(lease.retainPendingInput(pending, firstEditor)).toBe(true);
    expect(lease.canEditPendingInput(secondEditor)).toBe(false);
    expect(lease.claimPendingInput(secondEditor)).toBe(false);
    expect(lease.retainPendingInput(null, secondEditor)).toBe(false);
    lease.releasePendingInputClaim(secondEditor);
    expect(lease.canEditPendingInput(secondEditor)).toBe(false);
    lease.releasePendingInputClaim(firstEditor);
    expect(lease.getPendingInput()).toBe(pending);
    expect(lease.claimPendingInput(secondEditor)).toBe(true);
    expect(lease.retainPendingInput(null, firstEditor)).toBe(false);
    expect(lease.retainPendingInput(null, secondEditor)).toBe(true);
    lease.release();
  });

  it("releases a detached composing view's deferral without losing the retained draft", async () => {
    const { registry, externalChange, transport } = setup();
    const base = "First\n\nSecond\n";
    const first = registry.acquire(target, { ...initial, contents: base })!;
    const projection = Promise.withResolvers<void>();
    first.registerExternalProjection(() => {
      projection.resolve();
      return "defer";
    });
    first.change(base.replace("First", "Local"), 0);
    externalChange(base + "\nAgent\n");
    const flushed = first.flushNow();
    await projection.promise;
    expect(first.getSnapshot()).toMatchObject({ pending: true, conflict: null });
    first.release();
    expect(await flushed).toBe(true);
    expect(transport.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: base.replace("First", "Local") + "\nAgent\n" }),
    );
  });

  it("retains ancestry over remount while a write is in flight and rejects released callbacks", async () => {
    const { registry, transport, createTransport } = setup();
    const first = registry.acquire(target, initial)!;
    const held = deferred<{ revision: string }>();
    vi.mocked(transport.write).mockImplementationOnce(() => held.promise);
    first.change("B", 0);
    const firstSave = first.flushNow();
    first.release();
    const second = registry.acquire(target, initial, "stale optimistic source")!;
    expect(second.getSnapshot().draftSource).toBe("B");
    expect(second.change("C", 1)).toBe(true);
    expect(first.change("discard C", 2)).toBe(false);
    expect(await first.retry()).toBe(false);
    expect(createTransport).toHaveBeenCalledTimes(1);
    held.resolve({ revision: "rB" });
    // The second invocation is a real CAS lane against the newly confirmed B.
    vi.mocked(transport.write).mockImplementationOnce(async (intent) => {
      expect(intent).toMatchObject({ source: "C", expectedRevision: "rB" });
      return { revision: "rC" };
    });
    await second.flushNow();
    await firstSave;
    expect(transport.write).toHaveBeenCalledTimes(2);
    expect(second.getSnapshot()).toMatchObject({
      draftSource: "C",
      baselineRevision: "rC",
      pending: false,
      conflict: null,
    });
    second.release();
  });

  it("does not let a duplicate view submit an older full document", () => {
    const { registry } = setup();
    const first = registry.acquire(target, initial)!;
    const second = registry.acquire(target, initial)!;
    expect(first.change("B", 0)).toBe(true);
    expect(second.change("stale", 0)).toBe(false);
    expect(second.getSnapshot().draftSource).toBe("B");
    first.release();
    expect(registry.getSnapshot()).toEqual([{ ...target, pending: true, attention: false }]);
    second.release();
    expect(registry.getSnapshot()[0]?.pending).toBe(true);
  });

  it("requires a complete writable baseline only for a new entry", () => {
    const { registry } = setup();
    expect(registry.acquire(target, null)).toBeNull();
    expect(registry.acquire(target, { ...initial, truncated: true })).toBeNull();
    expect(registry.acquire(target, { ...initial, readOnly: true })).toBeNull();
    const lease = registry.acquire(target, initial)!;
    lease.change("B", 0);
    lease.release();
    expect(registry.acquire(target, null)?.getSnapshot().draftSource).toBe("B");
    expect(
      registry.acquire(target, { ...initial, truncated: true })?.getSnapshot().draftSource,
    ).toBe("B");
  });

  it("evicts only unleased clean entries after TTL, never unsaved edits", async () => {
    const { registry, transport } = setup({ cleanTtlMs: 1_000 });
    const clean = registry.acquire(target, initial)!;
    clean.release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(registry.has(target)).toBe(false);
    vi.mocked(transport.write).mockRejectedValue(new Error("permanent failure"));
    const dirty = registry.acquire(target, initial)!;
    dirty.change("B", 0);
    dirty.release();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(registry.has(target)).toBe(true);
    expect(registry.getSnapshot()).toEqual([{ ...target, pending: true, attention: true }]);
  });

  it("does not retry or clear a conflict when its final lease is released", async () => {
    const { registry, transport, externalChange } = setup();
    const lease = registry.acquire(target, initial)!;
    externalChange("external");
    lease.change("B", 0);
    expect(await lease.flushNow()).toBe(false);
    expect(lease.getSnapshot().conflict?.externalSource).toBe("external");
    lease.release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(transport.write).toHaveBeenCalledTimes(1);
    expect(registry.has(target)).toBe(true);
    expect(registry.getSnapshot()[0]?.attention).toBe(true);
  });

  it("flushes a retained pending file even after its views have gone", async () => {
    const { registry } = setup();
    const lease = registry.acquire(target, initial)!;
    lease.change("B", 0);
    lease.release();
    expect(await registry.flushTarget(target)).toBe(true);
    expect(registry.getSnapshot()[0]?.pending).toBe(false);
  });

  it("retires a successfully renamed clean identity even with an ordered read still running", async () => {
    const { registry, transport } = setup();
    const lease = registry.acquire(target, initial)!;
    const read = deferred<{ source: string; revision: string }>();
    vi.mocked(transport.read).mockReturnValueOnce(read.promise);
    lease.noteFreshnessHint("watch-ready");
    expect(lease.getSnapshot().reading).toBe(true);
    expect(registry.forgetClean(target)).toBe(true);
    expect(registry.has(target)).toBe(false);
    expect(lease.change("late callback", 0)).toBe(false);
    const projectCalls = vi.mocked(transport.project).mock.calls.length;
    read.resolve({ source: "obsolete", revision: "obsolete" });
    await Promise.resolve();
    lease.release();
    expect(transport.project).toHaveBeenCalledTimes(projectCalls);
    expect(registry.getSnapshot()).toEqual([]);
    const replacement = registry.acquire(target, {
      ...initial,
      contents: "new document",
      revision: "new revision",
    })!;
    expect(replacement.getSnapshot().draftSource).toBe("new document");
    replacement.release();
  });

  it("shares a new-entry ordered bootstrap and never admits cached stale contents", async () => {
    const { registry, transport, createTransport } = setup();
    const read = deferred<{ source: string; revision: string }>();
    vi.mocked(transport.read).mockReturnValueOnce(read.promise);
    const first = registry.open(target);
    const second = registry.open(target);
    expect(transport.read).toHaveBeenCalledTimes(1);
    expect(registry.has(target)).toBe(false);
    read.resolve({ source: "B", revision: "rB" });
    const [lease1, lease2] = await Promise.all([first, second]);
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(lease1.getSnapshot()).toMatchObject({
      baselineSource: "B",
      draftSource: "B",
      pending: false,
    });
    expect(lease1.getSnapshot()).toBe(lease2.getSnapshot());
    expect(transport.write).not.toHaveBeenCalled();
    lease1.release();
    lease2.release();
  });

  it("freshly bootstraps after clean eviction instead of reviving a stale presentation baseline", async () => {
    const { registry, externalChange } = setup({ cleanTtlMs: 1_000 });
    const first = await registry.open(target);
    first.release();
    await vi.advanceTimersByTimeAsync(1_000);
    externalChange("B");
    const next = await registry.open(target);
    expect(next.getSnapshot().baselineSource).toBe("B");
    next.change("C", 0);
    expect(await next.flushNow()).toBe(true);
    expect(next.getSnapshot().conflict).toBeNull();
    next.release();
  });

  it("fails closed for an incomplete bootstrap and can retry without leaking a rejected initializer", async () => {
    const { registry, transport } = setup();
    vi.mocked(transport.read).mockResolvedValueOnce({
      source: "partial",
      revision: "partial",
      truncated: true,
    });
    await expect(registry.open(target)).rejects.toThrow("too large");
    expect(registry.has(target)).toBe(false);
    vi.mocked(transport.read).mockResolvedValueOnce({
      source: "read-only",
      revision: "locked",
      readOnly: true,
    });
    await expect(registry.open(target)).rejects.toThrow("read-only");
    const lease = await registry.open(target);
    expect(lease.getSnapshot().baselineSource).toBe("A");
    lease.release();
  });

  it("refuses to retire unsaved bytes under the rename cleanup API", () => {
    const { registry } = setup();
    const lease = registry.acquire(target, initial)!;
    lease.change("B", 0);
    expect(registry.forgetClean(target)).toBe(false);
    expect(registry.has(target)).toBe(true);
    expect(lease.change("C", 1)).toBe(true);
    lease.release();
  });

  it("holds a clean document during rename and cannot retire unsaved source under the hold API", async () => {
    const { registry } = setup();
    const lease = registry.acquire(target, initial)!;
    const unlock = lease.holdForRename();
    expect(unlock).not.toBeNull();
    expect(lease.getSnapshot()).toMatchObject({ pending: true, editingBlocked: true });
    expect(lease.change("typed during rename", 0)).toBe(false);
    unlock!();
    expect(lease.change("B", 0)).toBe(true);
    expect(lease.holdForRename()).toBeNull();
    await lease.flushNow();
    const releaseRename = lease.holdForRename();
    expect(registry.forgetClean(target)).toBe(true);
    releaseRename?.();
    expect(lease.change("late", 1)).toBe(false);
    lease.release();
  });

  it("flushes only the exact requested target, leaving other documents debounced", async () => {
    const writes = vi.fn(async () => ({ revision: "next" }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: () => ({
        write: writes,
        read: async () => ({ source: "A", revision: "rA" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const otherTarget = { ...target, relativePath: "other.md" };
    const first = registry.acquire(target, initial)!;
    const other = registry.acquire(otherTarget, { ...initial, relativePath: "other.md" })!;
    first.change("first", 0);
    other.change("other", 0);
    expect(await registry.flushTarget(target)).toBe(true);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(other.getSnapshot().pending).toBe(true);
    first.release();
    other.release();
  });

  it("keeps the watcher and reconnect subscription until an unleased ordered read settles", async () => {
    const { registry, transport } = setup();
    const stop = vi.fn();
    vi.mocked(transport.subscribe).mockReturnValue(stop);
    const read = deferred<{ source: string; revision: string }>();
    vi.mocked(transport.read).mockReturnValue(read.promise);
    const lease = registry.acquire(target, initial)!;
    lease.noteFreshnessHint("file-changed");
    lease.release();
    expect(stop).not.toHaveBeenCalled();
    read.resolve({ source: "A", revision: "rA" });
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it.each([0, 128])(
    "retains a disconnected queued read until reconnect, then evicts (limit %i)",
    async (cleanLimit) => {
      const { registry, transport } = setup({ cleanTtlMs: 100, cleanLimit });
      const stop = vi.fn();
      let connected!: (value: boolean) => void;
      vi.mocked(transport.subscribe).mockImplementation((callbacks) => {
        connected = callbacks.connected;
        return stop;
      });
      const held = deferred<{ source: string; revision: string }>();
      vi.mocked(transport.read).mockReturnValueOnce(held.promise);
      const lease = registry.acquire(target, initial)!;
      lease.noteFreshnessHint("first");
      connected(false);
      lease.noteFreshnessHint("new-generation");
      lease.release();
      held.resolve({ source: "A", revision: "rA" });
      await Promise.resolve();
      expect(lease.getSnapshot()).toMatchObject({ reading: true, pending: false });
      expect(stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(registry.has(target)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(transport.read).toHaveBeenCalledOnce();
      connected(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(transport.read).toHaveBeenCalledTimes(2);
      expect(stop).toHaveBeenCalledOnce();
      expect(registry.has(target)).toBe(false);
    },
  );

  it("acquires a bootstrapped entry atomically under clean-limit pressure", async () => {
    const { registry, transport } = setup({ cleanLimit: 0 });
    const other = registry.acquire({ ...target, relativePath: "other.md" }, initial)!;
    const held = deferred<{ source: string; revision: string }>();
    vi.mocked(transport.read).mockReturnValueOnce(held.promise);
    const opening = registry.open(target);
    held.resolve({ source: "A", revision: "rA" });
    // Exercise the former createEntry -> finally -> acquire admission gap.
    await Promise.resolve();
    await Promise.resolve();
    other.change("B", 0);
    const lease = await opening;
    expect(registry.has(target)).toBe(true);
    expect(lease.change("C", 0)).toBe(true);
    expect(await lease.flushNow()).toBe(true);
    lease.release();
    other.release();
  });

  it("keeps guards and saving correct when cache projection or another observer throws", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { registry, transport } = setup();
      vi.mocked(transport.project).mockImplementation(() => {
        throw new Error("presentation failed");
      });
      registry.subscribe(() => {
        throw new Error("observer failed");
      });
      const laterObserver = vi.fn();
      registry.subscribe(laterObserver);
      const lease = registry.acquire(target, initial)!;
      expect(lease.change("B", 0)).toBe(true);
      expect(registry.getSnapshot()[0]?.pending).toBe(true);
      expect(laterObserver).toHaveBeenCalled();
      expect(lease.getSnapshot().draftSource).toBe("B");
      expect(await registry.flushTarget(target)).toBe(true);
      expect(registry.getSnapshot()[0]?.pending).toBe(false);
      lease.release();
    } finally {
      report.mockRestore();
    }
  });
});

describe("a merge strategy per file", () => {
  const texTarget: MarkdownPersistenceTarget = { ...target, relativePath: "paper.tex" };
  const conflictOnly = vi.fn(keepBothVersions);
  const transport = (disk: () => { source: string; revision: string }) => ({
    read: async () => disk(),
    write: vi.fn(async (intent: MarkdownSaveIntent) => {
      if (intent.expectedRevision !== disk().revision) throw "conflict";
      return { revision: "written" };
    }),
    classifyFailure: (error: unknown): "conflict" | "terminal" =>
      error === "conflict" ? "conflict" : "terminal",
    subscribe: () => () => {},
    project: () => {},
  });

  beforeEach(() => {
    vi.useFakeTimers();
    conflictOnly.mockClear();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    { relativePath: "paper.latex", kept: "local" },
    { relativePath: "paper.LTX", kept: "disk" },
  ])(
    "keeps both versions of $relativePath, reopened too, until a fresh choice of $kept",
    async ({ relativePath, kept }) => {
      let disk = { source: "A\n", revision: "r1" };
      const io = transport(() => ({ ...disk }));
      io.write.mockImplementation(async (intent) => {
        if (intent.expectedRevision !== disk.revision) throw "conflict";
        disk = { source: intent.source, revision: "saved" };
        return { revision: disk.revision };
      });
      const { store, values } = durableStore();
      const open = () =>
        new MarkdownPersistenceRegistry({
          checkpointStore: store,
          createTransport: () => io,
          reconcile: () => conflictOnly,
          keepsCheckpoint: documentKeepsCheckpoint,
          keepLocalOverConflicts: false,
        }).open({ ...texTarget, relativePath });
      let lease = await open();
      const local = "A\r\n% kept  \n";
      try {
        expect(lease.change(local, 0)).toBe(true);
        disk = { source: "external", revision: "r2" };
        expect(await lease.flushNow()).toBe(false);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await lease.flushNow()).toBe(false);
        expect(io.write).toHaveBeenCalledTimes(1);
        expect([...values.values()][0]).toMatchObject({ draftSource: local, conflict: true });
        const held = { draftSource: local, conflict: { externalSource: "external" } };
        expect(lease.getSnapshot()).toMatchObject(held);
        lease.release();
        await vi.advanceTimersByTimeAsync(500);
        lease = await open();
        expect(lease.getSnapshot()).toMatchObject(held);
        disk = { source: "second external", revision: "r3" };
        expect(await lease.resolveWithDisk("r2")).toBe(false);
        expect(await lease.resolveWithLocal("r2")).toBe(false);
        expect(lease.getSnapshot()).toMatchObject({
          draftSource: local,
          conflict: { externalRevision: "r3" },
        });
        disk = { source: "latest", revision: "r4" };
        expect(await lease.resolveWithDisk()).toBe(false);
        expect(lease.getSnapshot()).toMatchObject({
          draftSource: local,
          conflict: { externalRevision: "r4" },
        });
        expect(disk.source).toBe("latest");
        expect(io.write).toHaveBeenCalledTimes(1);
        if (kept === "local") {
          expect(await lease.resolveWithLocal("r4")).toBe(true);
          expect(disk.source).toBe(local);
        } else {
          expect(await lease.resolveWithDisk()).toBe(true);
          expect(lease.getSnapshot()).toMatchObject({
            draftSource: "latest",
            recoverySource: local,
          });
          expect(io.write).toHaveBeenCalledTimes(1);
        }
        expect(lease.getSnapshot().pending).toBe(false);
        // A settled choice leaves no stored copy to ask about again.
        await vi.advanceTimersByTimeAsync(1000);
        expect(values.size).toBe(0);
      } finally {
        lease.release();
      }
    },
  );

  it.each(["already in the document", "still in the editor"])(
    "leaves the file and asks when TeX is typed over an outside change, with the typing %s",
    async (typing) => {
      let disk = { source: "A", revision: "r1" };
      const io = transport(() => disk);
      const lease = await new MarkdownPersistenceRegistry({
        checkpointStore: durableStore().store,
        createTransport: () => io,
        reconcile: () => conflictOnly,
        keepsCheckpoint: documentKeepsCheckpoint,
      }).open(texTarget);
      let held = typing === "still in the editor";
      const release = lease.registerUnpublishedInput(() => held);
      try {
        if (!held) expect(lease.change("mine", 0)).toBe(true);
        disk = { source: "theirs", revision: "r2" };
        if (held) {
          // The page keeps the text the keys were typed on until they are handed over.
          void lease.refresh();
          await vi.advanceTimersByTimeAsync(2000);
          expect(lease.getSnapshot()).toMatchObject({ draftSource: "A", pending: true });
          expect(lease.change("mine", 0)).toBe(true);
          held = false;
          lease.resumeExternalUpdates();
        }
        await vi.advanceTimersByTimeAsync(2000);
        await vi.advanceTimersByTimeAsync(60_000);
        // At most the save the file's own version refused.
        expect(io.write.mock.calls.every(([intent]) => intent.expectedRevision === "r1")).toBe(
          true,
        );
        expect(lease.getSnapshot()).toMatchObject({
          pending: true,
          draftSource: "mine",
          conflict: { externalSource: "theirs", externalRevision: "r2" },
        });
      } finally {
        release();
        lease.release();
      }
    },
  );

  /** Windows on one file and one recovery store, each saving with the file's revision checked. */
  function shareFile(source: string, relativePath = "paper.tex") {
    const file = { source, revision: "r1" };
    const { store, values } = durableStore();
    const setFile = (next: string) =>
      Object.assign(file, { source: next, revision: file.revision + "+" });
    const saveTo = async (intent: MarkdownSaveIntent) => {
      if (intent.expectedRevision !== file.revision) throw "conflict";
      setFile(intent.source);
      return { revision: file.revision };
    };
    const openWindow = (
      write: (intent: MarkdownSaveIntent) => Promise<{ revision: string }> = saveTo,
      checkpointStore = store,
    ) =>
      new MarkdownPersistenceRegistry({
        checkpointStore,
        createTransport: () => ({ ...transport(() => ({ ...file })), write }),
        reconcile: documentReconcileStrategy,
        keepsCheckpoint: documentKeepsCheckpoint,
        tracksSourceChanges: documentTracksSourceChanges,
      }).open({ ...texTarget, relativePath });
    const record = () => [...values.values()][0];
    /** A window that typed `mine` over `theirs` and waits for the choice. */
    const openHeld = async (mine: string, theirs: string) => {
      const lease = await openWindow();
      expect(lease.change(mine, 0)).toBe(true);
      setFile(theirs);
      expect(await lease.flushNow()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(record()).toMatchObject({ draftSource: mine, conflict: true });
      return lease;
    };
    return { file, store, values, record, setFile, saveTo, openWindow, openHeld };
  }
  const dies = () => new Promise<never>(() => {});

  it("asks whenever both sides changed, and never saves a combined text", async () => {
    // Repeated lines can make a deletion ambiguous. Even disjoint changes must
    // ask instead of falling back to Markdown's merge. Exercise both line endings.
    for (const [base, mine, theirs] of [
      ["red\nred\nred\n", "red\nred\n", "blue\nred\n"],
      ["red\nred\nred\n", "red\nblue\nred\n", "red\nred\n"],
      ["A\r\nB\r\nC\r\n", "A mine\r\nB\r\nC\r\n", "A\r\nB\r\nC file\r\n"],
      ["A\nB\nC\n", "A\nC\n", "A\nB file\nC\n"],
      ["costs 100.\n", "costs 200.\n", "costs 101.\n"],
      ["P Q R\n", "P mine Q R\n", "P Q file R\n"],
      ["", "mine", "theirs"],
    ] as const) {
      const shared = shareFile(base);
      const lease = await shared.openHeld(mine, theirs);
      expect(shared.file.source).toBe(theirs);
      expect(lease.getSnapshot()).toMatchObject({
        draftSource: mine,
        conflict: { externalSource: theirs },
      });
      lease.release();
    }
    // Nothing to ask where one of the two is the text both started from, or both are the same.
    for (const [base, mine, theirs] of [
      ["A", "mine", "A"],
      ["A", "same", "same"],
      ["A", "", ""],
      ["A", "", "A"],
    ] as const) {
      const shared = shareFile(base);
      const lease = await shared.openWindow();
      expect(lease.change(mine, 0)).toBe(true);
      shared.setFile(theirs);
      expect(await lease.flushNow()).toBe(true);
      expect(shared.file.source).toBe(mine);
      expect(lease.getSnapshot()).toMatchObject({ pending: false, conflict: null });
      lease.release();
    }
  });

  it("resumes a waiting save once the other window drops its draft and the file is unchanged", async () => {
    const shared = shareFile("One.\n");
    const first = await shared.openWindow();
    const second = await shared.openHeld("One. SECOND\n", "One. FIRST\n");
    await first.refresh();
    expect(first.change("One. FIRST MORE\n", first.getSnapshot().editVersion)).toBe(true);
    expect(await first.flushNow()).toBe(false);
    const refused = () => {
      const { draftSource, pending, error } = first.getSnapshot();
      expect({ draftSource, pending }).toEqual({ draftSource: "One. FIRST MORE\n", pending: true });
      expect(recoveryCopyFailureKind((error as Error).cause)).toBe("owned");
    };
    refused();
    // The window closes with nothing chosen: the next one asks again.
    second.release();
    const reopened = await shared.openWindow();
    expect(reopened.getSnapshot()).toMatchObject({
      draftSource: "One. SECOND\n",
      conflict: { externalSource: "One. FIRST\n" },
    });
    expect(await reopened.resolveWithDisk()).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.getSnapshot()).toMatchObject({ pending: false, error: null });
    expect(shared.file.source).toBe("One. FIRST MORE\n");
    reopened.release();
    first.release();
  });

  // regression: the only copy was removed a moment before the save wrote its own
  it.each([0, 1])(
    "keeps the chosen draft when the window dies after %i more copies",
    async (copies) => {
      const shared = shareFile("A", "refs.bib");
      (await shared.openHeld("B", "C")).release();
      let left = copies;
      const lease = await shared.openWindow(dies, {
        read: shared.store.read,
        replace: (...args) => (left-- > 0 ? shared.store.replace(...args) : dies()),
      });
      const { externalRevision } = lease.getSnapshot().conflict!;
      void lease.resolveWithLocal(externalRevision);
      await vi.advanceTimersByTimeAsync(5000);
      expect(lease.getSnapshot().conflict).toBeNull();
      expect(shared.record()).toMatchObject({ draftSource: "B" });
      const reopened = await shared.openWindow();
      expect(reopened.getSnapshot()).toMatchObject({ draftSource: "B", pending: true });
      reopened.release();
      lease.release();
    },
  );

  // regression: the copy of a chosen draft, or of what was typed after it, went before its save
  it.each(["draft put back to its start", "typing after the choice", "typing found at reopening"])(
    "keeps a stored copy of the newest text until the file has it: %s",
    async (row) => {
      const shared = shareFile("A", "refs.bib");
      const held = await shared.openHeld("B", "C");
      const newest = row === "draft put back to its start" ? "A" : "D";
      if (newest === "A") expect(held.change("A", held.getSnapshot().editVersion)).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      held.release();
      const copies: { draft: string | undefined; file: string }[] = [];
      const watched: MarkdownDraftCheckpointStore = {
        read: shared.store.read,
        replace: async (key, expected, next) => {
          copies.push({ draft: next?.draftSource, file: shared.file.source });
          return shared.store.replace(key, expected, next);
        },
      };
      const answer = deferred<void>();
      let lease = await shared.openWindow(async (intent) => {
        const saved = await shared.saveTo(intent);
        if (intent.source === "B") await answer.promise;
        return saved;
      }, watched);
      const chosen = lease.resolveWithLocal(lease.getSnapshot().conflict!.externalRevision);
      await vi.advanceTimersByTimeAsync(0);
      if (newest === "D") {
        expect(lease.change("D", lease.getSnapshot().editVersion)).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(shared.record()).toMatchObject({
          draftSource: "D",
          publicationIntent: { source: "B" },
        });
        copies.length = 0;
        if (row === "typing after the choice") answer.resolve();
        else {
          lease.release();
          lease = await shared.openWindow(shared.saveTo, watched);
          // The answer to the first window's save was lost, its text never arrived.
          shared.file.source = "C";
          shared.file.revision = shared.record()!.publicationIntent!.expectedRevision!;
        }
      }
      await vi.advanceTimersByTimeAsync(5000);
      if (row !== "typing found at reopening") expect(await chosen).toBe(true);
      expect(shared.file.source).toBe(newest);
      expect(copies.filter(({ draft, file }) => file !== newest && draft !== newest)).toEqual([]);
      expect(shared.values.size).toBe(0);
      lease.release();
    },
  );

  it("lets one of two windows that restored a draft use its copy", async () => {
    const shared = shareFile("A", "refs.bib");
    (await shared.openHeld("B", "C")).release();
    const [first, second] = [await shared.openWindow(dies), await shared.openWindow()];
    const { token } = shared.record()!;
    const { externalRevision } = first.getSnapshot().conflict!;
    void first.resolveWithLocal(externalRevision);
    await vi.advanceTimersByTimeAsync(1000);
    expect(shared.record()).toMatchObject({ draftSource: "B", publicationIntent: { source: "B" } });
    expect(shared.record()!.token).not.toBe(token);
    expect(await second.resolveWithLocal(externalRevision)).toBe(false);
    expect(recoveryCopyFailureKind((second.getSnapshot().error as Error).cause)).toBe("owned");
    expect(shared.file.source).toBe("C");
    first.release();
    second.release();
  });

  // regression: a save replayed at reopening went over a file that had changed and changed back
  it.each([
    { theirs: "C", typed: false },
    { theirs: "A", typed: false },
    { theirs: "A", typed: true },
  ])("asks when a save from before is refused (file $theirs, typed $typed)", async (row) => {
    const shared = shareFile("A", "refs.bib");
    const crashed = await shared.openWindow(dies);
    crashed.change("B", 0);
    void crashed.flushNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(shared.record()).toMatchObject({ publicationIntent: { source: "B" }, conflict: false });
    shared.setFile("other");
    shared.setFile(row.theirs);
    const reopened = await shared.openWindow();
    const mine = row.typed ? "B more" : "B";
    if (row.typed) expect(reopened.change(mine, reopened.getSnapshot().editVersion)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shared.file.source).toBe(row.theirs);
    const { externalRevision } = reopened.getSnapshot().conflict!;
    expect(externalRevision).toBe(shared.file.revision);
    expect(reopened.getSnapshot()).toMatchObject({
      draftSource: mine,
      conflict: { externalSource: row.theirs },
    });
    expect(await reopened.resolveWithLocal(externalRevision)).toBe(true);
    expect(shared.file.source).toBe(mine);
    reopened.release();
    crashed.release();
  });

  it("finishes Keep after the editor closes during the revision check", async () => {
    const shared = shareFile("A");
    const lease = await shared.openHeld("B", "C");
    const prepare = vi.fn(() => true);
    const choice = lease.resolveWithLocal(shared.file.revision, prepare);
    lease.release();
    expect(await choice).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    expect(shared.file.source).toBe("B");
  });

  // regression: keys typed in Visual while the choice read the file were not looked at again
  it.each(["local", "disk"])("does not settle a %s choice over newer typing", async (kept) => {
    const shared = shareFile("A");
    const lease = await shared.openHeld("B", "C");
    let typing = false;
    const release = lease.registerUnpublishedInput(() => typing);
    const { externalRevision } = lease.getSnapshot().conflict!;
    const choose = () =>
      kept === "local" ? lease.resolveWithLocal(externalRevision) : lease.resolveWithDisk();
    const chosen = choose();
    typing = true;
    expect(await chosen).toBe(false);
    expect(lease.getSnapshot()).toMatchObject({
      draftSource: "B",
      conflict: { externalSource: "C" },
    });
    expect(lease.change("B more", lease.getSnapshot().editVersion)).toBe(true);
    typing = false;
    expect(await choose()).toBe(true);
    expect(shared.file.source).toBe(kept === "local" ? "B more" : "C");
    release();
    lease.release();
  });

  it("still asks about a held draft that the file has room for once it is reopened", async () => {
    for (const relativePath of ["refs.bib", "paper.tex"]) {
      let disk = { source: "One.\n\nTwo.\n", revision: "r1" };
      const { store } = durableStore();
      const io = transport(() => ({ ...disk }));
      const open = () =>
        new MarkdownPersistenceRegistry({
          checkpointStore: store,
          createTransport: () => io,
          reconcile: documentReconcileStrategy,
          keepsCheckpoint: documentKeepsCheckpoint,
          tracksSourceChanges: documentTracksSourceChanges,
        }).open({ ...texTarget, relativePath });
      const lease = await open();
      const mine = "One. MINE\n\nTwo.\n";
      disk = { source: "One. THEIRS\n\nTwo.\n", revision: "r2" };
      expect(lease.change(mine, 0)).toBe(true);
      expect(await lease.flushNow()).toBe(false);
      expect(lease.getSnapshot().conflict).not.toBeNull();
      lease.release();
      await vi.advanceTimersByTimeAsync(500);
      io.write.mockClear();
      // While it is closed, the contested text goes back and another paragraph changes.
      disk = { source: "One.\n\nTwo. OTHER\n", revision: "r3" };
      const reopened = await open();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(io.write, relativePath).not.toHaveBeenCalled();
      expect(reopened.getSnapshot(), relativePath).toMatchObject({
        draftSource: mine,
        conflict: { externalSource: disk.source, externalRevision: "r3" },
      });
      reopened.release();
    }
  });

  it("refuses TeX publication with full storage and keeps the working bytes", async () => {
    const io = transport(() => ({ source: "A", revision: "r1" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const lease = await new MarkdownPersistenceRegistry({
      checkpointStore: {
        read: async () => undefined,
        replace: async () => {
          throw new Error("QuotaExceededError");
        },
      },
      createTransport: () => io,
      keepsCheckpoint: documentKeepsCheckpoint,
    }).open(texTarget);
    try {
      expect(lease.change("ours", 0)).toBe(true);
      expect(await lease.flushNow()).toBe(false);
      expect(lease.getSnapshot()).toMatchObject({ pending: true, draftSource: "ours" });
      expect(io.write).not.toHaveBeenCalled();
    } finally {
      lease.release();
      logged.mockRestore();
    }
  });

  it("uses the file's own strategy for an outside change, and Markdown's for other files", async () => {
    const disk = { source: "First\n\nSecond\n", revision: "r0" };
    const registry = new MarkdownPersistenceRegistry({
      keepLocalOverConflicts: false,
      checkpointStore: durableStore().store,
      createTransport: () => transport(() => disk),
      reconcile: (file) => (file.relativePath.endsWith(".tex") ? conflictOnly : undefined),
    });
    // The .tex file never merges: both versions are kept as a conflict.
    const tex = await registry.open(texTarget);
    tex.change("Local\n\nSecond\n", 0);
    disk.source = "First\n\nSecond\n\nAgent\n";
    disk.revision = "r1";
    expect(await tex.flushNow()).toBe(false);
    expect(conflictOnly).toHaveBeenCalledWith(
      "First\n\nSecond\n",
      "Local\n\nSecond\n",
      "First\n\nSecond\n\nAgent\n",
      expect.objectContaining({
        localPatches: [{ start: 0, end: 5, removed: "First", replacement: "Local" }],
      }),
    );
    expect(tex.getSnapshot()).toMatchObject({
      draftSource: "Local\n\nSecond\n",
      conflict: { externalSource: "First\n\nSecond\n\nAgent\n" },
    });
    tex.release();
  });

  it("falls back to Markdown's merge when no strategy is given for a file", async () => {
    const disk = { source: "First\n\nSecond\n", revision: "r0" };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: () => ({
        ...transport(() => disk),
        write: vi.fn(async (intent: MarkdownSaveIntent) => {
          if (intent.expectedRevision !== disk.revision) throw "conflict";
          disk.source = intent.source;
          disk.revision = "r2";
          return { revision: disk.revision };
        }),
      }),
    });
    const lease = await registry.open(target);
    lease.change("Local\n\nSecond\n", 0);
    disk.source = "First\n\nSecond\n\nAgent\n";
    disk.revision = "r1";
    expect(await lease.flushNow()).toBe(true);
    expect(lease.getSnapshot().draftSource).toBe("Local\n\nSecond\n\nAgent\n");
    lease.release();
  });

  it("uses the same strategy when a recovery checkpoint meets a changed file", async () => {
    const checkpoint = {
      token: "checkpoint",
      baselineSource: "First\n\nSecond\n",
      baselineRevision: "r0",
      draftSource: "Local\n\nSecond\n",
    };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: { read: async () => checkpoint, replace: async () => true },
      createTransport: () =>
        transport(() => ({ source: "First\n\nSecond\n\nAgent\n", revision: "r1" })),
      reconcile: () => conflictOnly,
    });
    const lease = await registry.open(texTarget);
    // Markdown's merge would have combined these; this file's strategy keeps both.
    expect(conflictOnly).toHaveBeenCalledOnce();
    expect(lease.getSnapshot()).toMatchObject({
      draftSource: "Local\n\nSecond\n",
      baselineSource: "First\n\nSecond\n",
      conflict: { externalSource: "First\n\nSecond\n\nAgent\n", externalRevision: "r1" },
    });
    lease.release();
  });
});

describe("several projections and planned edits on one lease", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("asks every projection registered on one lease, and one veto stops them all", async () => {
    const { registry, externalChange } = setup();
    const base = "First\n\nSecond\n";
    const lease = registry.acquire(target, { ...initial, contents: base })!;
    const applySource = vi.fn();
    const prepareSource = vi.fn(() => applySource);
    const prepareRendered = vi.fn(() => null);
    lease.registerExternalProjection(prepareSource);
    const stopRendered = lease.registerExternalProjection(prepareRendered);
    lease.change(base.replace("First", "Local"), 0);
    externalChange(base + "\nAgent\n");
    expect(await lease.flushNow()).toBe(false);
    expect(prepareSource).toHaveBeenCalled();
    expect(prepareRendered).toHaveBeenCalled();
    expect(applySource).not.toHaveBeenCalled();
    // Once the vetoing projection leaves, the other one alone decides.
    stopRendered();
    expect(await lease.resolveWithLocal(lease.getSnapshot().conflict!.externalRevision)).toBe(true);
    lease.release();
  });

  it("takes a planned edit through a lease and refuses it on a released one", () => {
    const { registry } = setup();
    const lease = registry.acquire(target, { ...initial, contents: "one two" })!;
    expect(
      lease.applyEdit({
        basedOnVersion: 0,
        patches: [{ start: 4, end: 7, replacement: "2", expected: "two" }],
      }),
    ).toMatchObject({ accepted: true });
    expect(lease.getSnapshot().draftSource).toBe("one 2");
    expect(
      lease.applyEdit({ basedOnVersion: 0, patches: [{ start: 0, end: 3, replacement: "1" }] }),
    ).toEqual({ accepted: false, reason: "version" });
    const successor = registry.acquire(target, null)!;
    lease.release();
    expect(
      lease.applyEdit({ basedOnVersion: 1, patches: [{ start: 0, end: 3, replacement: "1" }] }),
    ).toEqual({ accepted: false, reason: "unavailable" });
    expect(successor.getSnapshot().draftSource).toBe("one 2");
    successor.release();
  });
});

describe("the registry a renderer keeps across hot reloads", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  /** A registry as code from before per-format strategies would have left it. */
  function earlier(registry: MarkdownPersistenceRegistry) {
    Object.defineProperty(registry, "generation", { value: undefined });
    return registry;
  }
  const create = () => new MarkdownPersistenceRegistry();

  it("replaces one from earlier code only while it owns no file", async () => {
    const { registry, transport } = setup();
    const lease = earlier(registry).acquire(target, initial)!;
    lease.change("B", 0);
    // It is still saving a file: a second registry would be a second writer.
    expect(adoptRendererRegistry(registry, create)).toEqual({ registry, current: false });
    expect(await lease.flushNow()).toBe(true);
    expect(transport.write).toHaveBeenCalledOnce();
    // Clean but still retained for its views: it remains the owner.
    expect(adoptRendererRegistry(registry, create).registry).toBe(registry);
    lease.release();
    expect(registry.forgetClean(target)).toBe(true);
    const next = adoptRendererRegistry(registry, create);
    expect(next.current).toBe(true);
    expect(next.registry).not.toBe(registry);
  });

  it("keeps one from earlier code while it is still opening a file", async () => {
    const { registry } = setup();
    const opening = earlier(registry).open(target);
    expect(adoptRendererRegistry(registry, create)).toEqual({ registry, current: false });
    (await opening).release();
  });
});

describe("Markdown checkpoint admission", () => {
  it.each([
    ["A", "B", "B", false, null, false],
    ["B", "B", "B", false, null, false],
    ["C", "B", "B", true, null, false],
    ["C", "A", "A", true, null, false],
    // An unresolved choice survives the file returning to the original baseline.
    ["A", "B", "B", true, null, true],
    // An older build's stuck state changes nothing: a newer file is still asked about.
    ["C", "B", "B", true, "outcome_unknown" as const, false],
  ])(
    "recovers draft against fresh disk %s (draft %s, expected %s, conflict %s, attention %s, unresolved %s)",
    async (disk, draft, expected, conflict, attention, unresolved) => {
      const checkpoint = {
        token: "checkpoint",
        baselineSource: "A",
        baselineRevision: "rA",
        draftSource: draft,
        attention,
        ...(unresolved ? { conflict: true } : {}),
      };
      const store = { read: vi.fn(async () => checkpoint), replace: vi.fn(async () => true) };
      const write = vi.fn(async () => ({ revision: "written" }));
      const registry = new MarkdownPersistenceRegistry({
        checkpointStore: store,
        createTransport: () => ({
          read: async () => ({ source: disk, revision: `r${disk}` }),
          write,
          classifyFailure: () => "terminal",
          subscribe: () => () => {},
          project: () => {},
        }),
      });
      vi.useFakeTimers();
      try {
        const lease = await registry.open(target);
        expect(lease.getSnapshot().draftSource).toBe(expected);
        expect(lease.getSnapshot().conflict !== null).toBe(conflict);
        expect(lease.getSnapshot().restoredDraft).toBe(conflict);
        expect(lease.getSnapshot().pending).toBe(conflict || draft !== disk);
        expect(write).not.toHaveBeenCalled();
        if (conflict) {
          await vi.advanceTimersByTimeAsync(3000);
          expect(write).not.toHaveBeenCalled();
        }
        lease.release();
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );
});

it.each(["paper.tex", "refs.bib"])(
  "journals exact publications but not ordinary drafts for %s",
  async (relativePath) => {
    const { store, values } = durableStore();
    const nativeTarget = { ...target, relativePath };
    const nativeKey = projectFileOperationKey(nativeTarget);
    const connections = new Map<string, (connected: boolean) => void>();
    const acknowledgement = Promise.withResolvers<{ revision: string }>();
    const admitted = Promise.withResolvers<MarkdownSaveIntent>();
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      keepsCheckpoint: documentKeepsCheckpoint,
      debounceMs: 60_000,
      createTransport: (at) => ({
        read: async () => ({ source: "A", revision: "rA" }),
        write: (intent) => {
          expect(values.get(projectFileOperationKey(at))?.publicationIntent).toEqual(intent);
          admitted.resolve(intent);
          return acknowledgement.promise;
        },
        classifyFailure: () => "terminal",
        subscribe: ({ connected }) => {
          connections.set(projectFileOperationKey(at), connected);
          connected(false);
          return () => {};
        },
        project: () => {},
      }),
    });
    vi.useFakeTimers();
    try {
      const native = await registry.open(nativeTarget);
      native.change("B", 0);
      // Connectivity, not a long debounce, prevents maxWait from publishing.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(values.get(nativeKey)).toBeUndefined();
      expect(native.getSnapshot()).toMatchObject({
        draftSource: "B",
        publicationIntent: null,
        pending: true,
      });
      connections.get(nativeKey)!(true);
      void native.flushNow();
      const intent = await admitted.promise;
      expect(intent.source).toBe("B");
      expect(values.get(nativeKey)).toMatchObject({
        draftSource: "B",
        publicationIntent: intent,
      });
      native.change("C", native.getSnapshot().editVersion);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(native.getSnapshot().draftSource).toBe("C");
      expect(values.get(nativeKey)).toMatchObject({
        draftSource: "B",
        publicationIntent: intent,
      });
      // An ordinary Markdown draft is still durable while disconnected.
      const markdown = await registry.open(target);
      markdown.change("Markdown draft", 0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(values.get(projectFileOperationKey(target))).toMatchObject({
        draftSource: "Markdown draft",
      });
      native.release();
      markdown.release();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  },
);

it("recovers an undo that followed an ambiguously completed publication", async () => {
  vi.useFakeTimers();
  try {
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: {
        read: async () => ({
          token: "one",
          baselineSource: "A",
          baselineRevision: "rA",
          draftSource: "A",
          publicationSource: "B",
        }),
        replace: async () => true,
      },
      createTransport: () => ({
        read: async () => ({ source: "B", revision: "rB" }),
        write: async () => ({ revision: "rA2" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = await registry.open(target);
    expect(lease.getSnapshot()).toMatchObject({
      baselineSource: "B",
      draftSource: "A",
      pending: true,
      conflict: null,
    });
    lease.release();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

describe("a recovery copy that cannot be read at open", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  function open(read: MarkdownDraftCheckpointStore["read"]) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let stored: MarkdownDraftCheckpoint | undefined;
    const store: MarkdownDraftCheckpointStore = {
      read: vi.fn(read),
      replace: vi.fn(async (_key, expected, next) => {
        if (stored?.token !== expected) return false;
        stored = next;
        return true;
      }),
    };
    const write = vi.fn(async (intent: MarkdownSaveIntent) => ({ revision: `r${intent.source}` }));
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => ({
        read: async () => ({ source: "disk", revision: "r1" }),
        write,
        classifyFailure: () => "transient",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const opening = registry.open(target);
    return {
      store,
      write,
      stored: () => stored,
      lease: async () => {
        await vi.advanceTimersByTimeAsync(1_000);
        return opening;
      },
    };
  }
  const failure = (kind: RecoveryCopyFailure["kind"]) =>
    new RecoveryCopyFailure({ kind, message: `copy is ${kind}` });

  it("opens the file but publishes nothing until storage is back, then saves", async () => {
    let reachable = false;
    const {
      store,
      write,
      stored,
      lease: opened,
    } = open(async () => {
      if (!reachable) throw new Error("storage unavailable");
      return undefined;
    });
    const lease = await opened();
    // Rereads a few times at open before taking storage as unreachable, and says so once.
    expect(store.read).toHaveBeenCalledTimes(3);
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(([message]) => String(message).includes("could not be loaded")),
    ).toHaveLength(1);
    expect(lease.getSnapshot().draftSource).toBe("disk");
    expect(lease.getRecoveryCopyStatus?.()).toBe("unavailable");
    expect(lease.change("edited", 0)).toBe(true);
    expect(await lease.flushNow()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(store.replace).not.toHaveBeenCalled();
    expect(recoveryCopyFailureKind(lease.getSnapshot().error)).toBe("unavailable");
    expect(lease.getSnapshot()).toMatchObject({ draftSource: "edited", pending: true });
    reachable = true;
    expect(await lease.flushNow()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(lease.getRecoveryCopyStatus?.()).toBeNull();
    // The copy was stored before the file was written, and goes once the file holds the text.
    expect(
      vi.mocked(store.replace).mock.calls.some(([, , next]) => next?.draftSource === "edited"),
    ).toBe(true);
    expect(stored()).toBeUndefined();
    lease.release();
  });

  it.each(["damaged", "unknown-format", "owned"] as const)(
    "keeps a %s copy byte for byte and refuses to publish over it",
    async (kind) => {
      const {
        store,
        write,
        lease: opened,
      } = open(async () => {
        throw failure(kind);
      });
      const lease = await opened();
      // Only an unreachable store is read again at open.
      expect(store.read).toHaveBeenCalledOnce();
      const notified = vi.fn();
      const unsubscribe = lease.subscribe(notified);
      expect(lease.change("edited", 0)).toBe(true);
      expect(await lease.flushNow()).toBe(false);
      expect(recoveryCopyFailureKind(lease.getSnapshot().error)).toBe(kind);
      expect(lease.getSnapshot()).toMatchObject({ draftSource: "edited", pending: true });
      // Its message names the copy, never what storage said.
      expect(String(lease.getSnapshot().error)).not.toContain("storage");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(write).not.toHaveBeenCalled();
      expect(store.replace).not.toHaveBeenCalled();
      unsubscribe();
      lease.release();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(store.replace).not.toHaveBeenCalled();
    },
  );

  it("asks for a reopen when a copy unreadable at open turns out to hold text", async () => {
    let reachable = false;
    const held: MarkdownDraftCheckpoint = {
      token: "held",
      baselineSource: "disk",
      baselineRevision: "r1",
      draftSource: "unsaved elsewhere",
      conflict: false,
    };
    const {
      store,
      write,
      lease: opened,
    } = open(async () => {
      if (!reachable) throw new Error("storage unavailable");
      return held;
    });
    const lease = await opened();
    lease.change("edited", 0);
    reachable = true;
    expect(await lease.flushNow()).toBe(false);
    expect(recoveryCopyFailureKind(lease.getSnapshot().error)).toBe("unreviewed");
    expect(lease.getRecoveryCopyStatus?.()).toBe("unreviewed");
    expect(write).not.toHaveBeenCalled();
    expect(store.replace).not.toHaveBeenCalled();
    lease.release();
  });
});

describe("recovery copies across a rename", () => {
  function memoryStore(initial?: MarkdownDraftCheckpoint) {
    let value = initial;
    const store: MarkdownDraftCheckpointStore = {
      read: vi.fn(async () => value),
      replace: vi.fn(async (_key, expected, next) => {
        if (value?.token !== expected) return false;
        value = next;
        return true;
      }),
    };
    return { store, value: () => value, set: (next?: MarkdownDraftCheckpoint) => (value = next) };
  }
  function diskTransport(source: string) {
    return () => ({
      read: async () => ({ source, revision: `r${source}` }),
      write: async () => ({ revision: "written" }),
      classifyFailure: () => "terminal" as const,
      subscribe: () => () => {},
      project: () => {},
    });
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("replays a checkpoint's ambiguous identity while retaining newer draft bytes", async () => {
    const intent: MarkdownSaveIntent = {
      mutationId: "old-publication",
      source: "B",
      expectedRevision: "rA",
      editVersion: 1,
    };
    const { store } = memoryStore({
      token: "ambiguous",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "C",
      publicationSource: "B",
      publicationIntent: intent,
      conflict: false,
    });
    const write = vi.fn(async (_intent: MarkdownSaveIntent) => {
      throw "retained";
    });
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => ({
        ...diskTransport("B")(),
        write,
        classifyFailure: () => "recovery_required",
      }),
    });
    const lease = await registry.open(target);
    expect(await lease.flushNow()).toBe(false);
    expect(write.mock.calls[0]?.[0].mutationId).toBe(intent.mutationId);
    expect(lease.getSnapshot()).toMatchObject({
      baselineSource: "A",
      draftSource: "C",
      publicationSource: "B",
      pending: true,
    });
    lease.release();
  });

  it("discards and removes a copy that proves it holds nothing", async () => {
    const { store, value } = memoryStore({
      token: "stale",
      baselineSource: "old text",
      baselineRevision: "rold",
      draftSource: "old text",
      publicationSource: null,
      conflict: false,
    });
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: diskTransport("new file"),
    });
    const lease = await registry.open(target);
    expect(lease.getSnapshot()).toMatchObject({
      draftSource: "new file",
      conflict: null,
      pending: false,
    });
    expect(value()).toBeUndefined();
    lease.release();
  });

  it("keeps a conflict copy taken after an undo back to the baseline", async () => {
    // A → B, the file became C, the user undid to A while the conflict was open.
    const { store } = memoryStore({
      token: "conflicted",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "A",
      publicationSource: null,
      conflict: true,
    });
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: diskTransport("C"),
    });
    const lease = await registry.open(target);
    expect(lease.getSnapshot()).toMatchObject({
      baselineSource: "A",
      draftSource: "A",
      conflict: { externalSource: "C" },
    });
    lease.release();
  });

  it("does not let a clean copy that could not be removed raise a conflict", async () => {
    const stale: MarkdownDraftCheckpoint = {
      token: "stale",
      baselineSource: "old text",
      baselineRevision: "rold",
      draftSource: "old text",
      conflict: false,
    };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: { read: async () => stale, replace: async () => false },
      createTransport: diskTransport("new file"),
    });
    const lease = await registry.open(target);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: "new file", conflict: null });
    lease.release();
  });

  it("makes a new file under the old name wait until the old copy is gone", async () => {
    const retirement = Promise.withResolvers<void>();
    let stored: MarkdownDraftCheckpoint | undefined;
    const store: MarkdownDraftCheckpointStore = {
      read: vi.fn(async () => stored),
      replace: vi.fn(async (_key, expected, next) => {
        if (next === undefined) await retirement.promise;
        if (stored?.token !== expected) return false;
        stored = next;
        return true;
      }),
    };
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: diskTransport("A"),
    });
    const lease = registry.acquire(target, initial)!;
    // Publication is durable and acknowledged before the old journal retires.
    expect(lease.change("B", 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(await lease.flushNow()).toBe(true);
    lease.release();
    expect(registry.forgetClean(target)).toBe(true);
    // Another file now takes the old name while journal removal is still in flight.
    let admitted = false;
    const reopening = registry.open(target).then((next) => {
      admitted = true;
      return next;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(admitted).toBe(false);
    retirement.resolve();
    const next = await reopening;
    expect(stored).toBeUndefined();
    expect(next.getSnapshot()).toMatchObject({ conflict: null, pending: false });
    next.release();
  });
});

describe("moving an open document in place", () => {
  const renamed: MarkdownPersistenceTarget = { ...target, relativePath: "renamed.md" };
  function files() {
    const disk = new Map<string, { source: string; revision: string }>([
      [target.relativePath, { source: "A", revision: "rA" }],
    ]);
    const stops = new Map<string, ReturnType<typeof vi.fn>>();
    const transports = new Map<string, MarkdownPersistenceTransport>();
    const createTransport = vi.fn((at: MarkdownPersistenceTarget) => {
      const path = at.relativePath;
      const stop = vi.fn();
      stops.set(path, stop);
      const transport: MarkdownPersistenceTransport = {
        write: vi.fn(async (intent: MarkdownSaveIntent) => {
          const current = disk.get(path);
          if (current?.revision !== intent.expectedRevision) throw "conflict";
          const next = { source: intent.source, revision: `r${intent.source}` };
          disk.set(path, next);
          return { revision: next.revision };
        }),
        read: vi.fn(async () => {
          const current = disk.get(path);
          if (current === undefined) throw "missing";
          return current;
        }),
        classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
        subscribe: vi.fn(() => stop),
        project: vi.fn(),
      };
      transports.set(path, transport);
      return transport;
    });
    return {
      disk,
      stops,
      transports,
      createTransport,
      renameOnDisk() {
        disk.set(renamed.relativePath, disk.get(target.relativePath)!);
        disk.delete(target.relativePath);
      },
    };
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("moves the same session to the new path; saves go there and the lease stays live", async () => {
    const fs = files();
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: fs.createTransport,
      debounceMs: 250,
    });
    const owner = {};
    const lease = await registry.open(target, owner);
    const move = lease.beginMove(renamed)!;
    expect(move).not.toBeNull();
    expect(lease.getSnapshot().editingBlocked).toBe(true);
    expect(await move.preflight()).toBe("empty");
    const intent = await move.admitRename();
    fs.renameOnDisk();
    expect(
      await move.acknowledgeRename({
        destinationRelativePath: renamed.relativePath,
        revision: intent.expectedRevision,
      }),
    ).toBe(true);
    expect(await move.commit()).toBe(true);
    move.finish();
    expect(lease.target).toEqual(renamed);
    expect(registry.has(target)).toBe(false);
    expect(registry.has(renamed)).toBe(true);
    expect(lease.getSnapshot().editingBlocked).toBe(false);
    expect(lease.change("B", lease.getSnapshot().editVersion)).toBe(true);
    expect(await lease.flushNow()).toBe(true);
    expect(fs.disk.get(renamed.relativePath)?.source).toBe("B");
    // The same document: reopening the new path gives a lease on it.
    const again = await registry.open(renamed, owner);
    expect(again.documentId).toBe(lease.documentId);
    again.release();
    lease.release();
  });

  it("keeps a planned undo through an in-place rename, held while the move runs", async () => {
    const fs = files();
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: fs.createTransport,
      debounceMs: 250,
    });
    const owner = {};
    const lease = await registry.open(target, owner);
    const before = lease.getSnapshot().draftSource;
    expect(lease.change(`${before}more\n`, 0, { origin: "rendered" })).toBe(true);
    expect(await lease.flushNow()).toBe(true);
    const plan = lease.planUndo()!;
    expect(plan.basedOnVersion).toBe(1);
    const move = lease.beginMove(renamed)!;
    // Held for the move: nothing is offered and nothing is taken.
    expect(lease.planUndo()).toBeNull();
    expect(lease.undo({ basedOnVersion: 1 })).toEqual({ applied: false, reason: "unavailable" });
    expect(await move.preflight()).toBe("empty");
    const intent = await move.admitRename();
    fs.renameOnDisk();
    await move.acknowledgeRename({
      destinationRelativePath: renamed.relativePath,
      revision: intent.expectedRevision,
    });
    expect(await move.commit()).toBe(true);
    move.finish();
    // Same document, same version: the same step, taken at the new path.
    expect(lease.planUndo()).toEqual(plan);
    expect(lease.undo({ origin: "rendered", basedOnVersion: 1 })).toMatchObject({ applied: true });
    expect(lease.getSnapshot().draftSource).toBe(before);
    lease.release();
    // A released lease offers and takes nothing.
    expect(lease.planRedo()).toBeNull();
    expect(lease.redo({ basedOnVersion: 2 })).toEqual({ applied: false, reason: "unavailable" });
  });

  it("refuses to move when another view holds the document, or anything is unsettled", async () => {
    const fs = files();
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: fs.createTransport,
    });
    const owner = {};
    const lease = await registry.open(target, owner);
    // No owner: cannot prove that no other view holds it.
    const anonymous = await registry.open(target);
    expect(lease.beginMove(renamed)).toBeNull();
    anonymous.release();
    const other = await registry.open(target, {});
    expect(lease.beginMove(renamed)).toBeNull();
    other.release();
    // Unsaved edits: the rename hold refuses.
    expect(lease.change("B", 0)).toBe(true);
    expect(lease.beginMove(renamed)).toBeNull();
    expect(await lease.flushNow()).toBe(true);
    // Pending editor input.
    expect(lease.retainPendingInput({ message: "typing", payload: null })).toBe(true);
    expect(lease.beginMove(renamed)).toBeNull();
    expect(lease.retainPendingInput(null)).toBe(true);
    // Another kind of document at the destination.
    expect(lease.beginMove({ ...renamed, relativePath: "renamed.tex" })).toBeNull();
    // The destination is already open.
    fs.disk.set("taken.md", { source: "T", revision: "rT" });
    const taken = await registry.open({ ...target, relativePath: "taken.md" }, owner);
    expect(lease.beginMove({ ...target, relativePath: "taken.md" })).toBeNull();
    taken.release();
    // Settled again: it may move.
    const move = lease.beginMove(renamed);
    expect(move).not.toBeNull();
    move!.finish();
    expect(lease.getSnapshot().editingBlocked).toBe(false);
    lease.release();
  });

  it("changes nothing when the move cannot be installed, and releases the hold once", async () => {
    const fs = files();
    let failCreation = false;
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: (at) => {
        if (failCreation) throw new Error("no transport");
        return fs.createTransport(at);
      },
    });
    const lease = await registry.open(target, {});
    const move = lease.beginMove(renamed)!;
    expect(await move.preflight()).toBe("empty");
    const intent = await move.admitRename();
    expect(
      await move.acknowledgeRename({
        destinationRelativePath: renamed.relativePath,
        revision: intent.expectedRevision,
      }),
    ).toBe(true);
    failCreation = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await move.commit()).toBe(false);
    logged.mockRestore();
    expect(lease.target).toEqual(target);
    expect(registry.has(target)).toBe(true);
    expect(registry.has(renamed)).toBe(false);
    move.finish();
    move.finish();
    expect(lease.getSnapshot().editingBlocked).toBe(false);
    lease.release();
  });

  it("reports a destination recovery copy, or unreadable storage, as not empty", async () => {
    const fs = files();
    const copy: MarkdownDraftCheckpoint = {
      token: "t",
      baselineSource: "X",
      baselineRevision: "rX",
      draftSource: "Y",
    };
    for (const [read, expected] of [
      [async () => copy, "occupied"],
      [
        async () => {
          throw new Error("unreadable");
        },
        "unknown",
      ],
    ] as const) {
      const registry = new MarkdownPersistenceRegistry({
        createTransport: fs.createTransport,
        checkpointStore: {
          read: vi.fn(async (key: string) => (key.includes("renamed.md") ? read() : undefined)),
          replace: vi.fn(async () => true),
        },
      });
      const lease = await registry.open(target, {});
      const move = lease.beginMove(renamed)!;
      expect(await move.preflight()).toBe(expected);
      move.finish();
      lease.release();
    }
  });

  it("makes admission at either path wait until the move has ended", async () => {
    const fs = files();
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: durableStore().store,
      createTransport: fs.createTransport,
    });
    const owner = {};
    const lease = await registry.open(target, owner);
    const move = lease.beginMove(renamed)!;
    let admitted = false;
    const waiting = registry.open(renamed, owner).then((next) => {
      admitted = true;
      return next;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(admitted).toBe(false);
    expect(await move.preflight()).toBe("empty");
    const intent = await move.admitRename();
    fs.renameOnDisk();
    expect(
      await move.acknowledgeRename({
        destinationRelativePath: renamed.relativePath,
        revision: intent.expectedRevision,
      }),
    ).toBe(true);
    expect(await move.commit()).toBe(true);
    move.finish();
    const next = await waiting;
    expect(next.documentId).toBe(lease.documentId);
    next.release();
    lease.release();
  });

  it("moves the recovery copy's home: the old writer retires, the new one writes at the new path", async () => {
    const fs = files();
    const records = new Map<string, MarkdownDraftCheckpoint>();
    const store: MarkdownDraftCheckpointStore = {
      read: vi.fn(async (key) => records.get(key)),
      replace: vi.fn(async (key, expected, next) => {
        if (records.get(key)?.token !== expected) return false;
        if (next) records.set(key, next);
        else records.delete(key);
        return true;
      }),
    };
    const registry = new MarkdownPersistenceRegistry({
      createTransport: fs.createTransport,
      checkpointStore: store,
      debounceMs: 60_000,
    });
    const lease = await registry.open(target, {});
    const move = lease.beginMove(renamed)!;
    expect(await move.preflight()).toBe("empty");
    const intent = await move.admitRename();
    fs.renameOnDisk();
    expect(
      await move.acknowledgeRename({
        destinationRelativePath: renamed.relativePath,
        revision: intent.expectedRevision,
      }),
    ).toBe(true);
    expect(await move.commit()).toBe(true);
    move.finish();
    expect(lease.change("B", lease.getSnapshot().editVersion)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(records.get(projectFileOperationKey(renamed))?.draftSource).toBe("B");
    expect(records.get(projectFileOperationKey(target))).toBeUndefined();
    lease.release();
  });
});

describe("durable publication admission", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function transport(
    write: MarkdownPersistenceTransport["write"],
    read: MarkdownPersistenceTransport["read"] = async () => ({ source: "A", revision: "rA" }),
  ): MarkdownPersistenceTransport {
    return {
      write,
      read,
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    };
  }

  it("recovers the committed identity after backend admission but before acknowledgement", async () => {
    const { store, values } = durableStore();
    const key = projectFileOperationKey(target);
    const acknowledgement = deferred<{ revision: string }>();
    let disk = { source: "A", revision: "rA" };
    const firstWrite = vi.fn((intent: MarkdownSaveIntent) => {
      expect(values.get(key)?.publicationIntent).toEqual(intent);
      expect(values.get(key)?.draftSource).toBe("B");
      disk = { source: intent.source, revision: "rB" };
      return acknowledgement.promise;
    });
    const first = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => transport(firstWrite, async () => disk),
      debounceMs: 60_000,
    });
    const lease = await first.open(target);
    lease.change("B", 0);
    void lease.flushNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(firstWrite).toHaveBeenCalledOnce();
    const admitted = firstWrite.mock.calls[0]![0];
    lease.release();
    // No acknowledgement or 200ms checkpoint deadline is allowed to run before
    // the replacement renderer reads the durable store.
    const replay = vi.fn(async (intent: MarkdownSaveIntent) => {
      expect(values.get(key)?.publicationIntent).toEqual(admitted);
      expect(intent).toEqual(admitted);
      return { revision: "rB" };
    });
    const replacement = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => transport(replay, async () => disk),
    });
    const recovered = await replacement.open(target);
    expect(await recovered.flushNow()).toBe(true);
    expect(replay).toHaveBeenCalledOnce();
    expect(recovered.getSnapshot()).toMatchObject({ draftSource: "B", pending: false });
    recovered.release();
  });

  it.each(["storage failure", "quota exceeded", "missing store"])(
    "preserves the pending owner without dispatch on %s",
    async (reason) => {
      const write = vi.fn(async () => ({ revision: "rB" }));
      const registry = new MarkdownPersistenceRegistry({
        ...(reason === "missing store"
          ? {}
          : {
              checkpointStore: {
                read: async () => undefined,
                replace: async () => {
                  throw new Error(reason);
                },
              },
            }),
        createTransport: () => transport(write),
        cleanLimit: 0,
        cleanTtlMs: 1,
        debounceMs: 60_000,
      });
      const lease = registry.acquire(target, initial)!;
      lease.change("B", 0);
      expect(await lease.flushNow()).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(lease.getSnapshot()).toMatchObject({ draftSource: "B", pending: true });
      expect(lease.getSnapshot().error).toBeInstanceOf(Error);
      const version = lease.getSnapshot().editVersion;
      lease.release();
      await vi.advanceTimersByTimeAsync(10);
      const reopened = registry.acquire(target, null)!;
      expect(reopened.getSnapshot().editVersion).toBe(version);
      expect(reopened.getSnapshot().draftSource).toBe("B");
      reopened.release();
    },
  );

  /** Registries that share a disk and recovery storage, as an app's windows do. */
  function windows() {
    const { store, values } = durableStore();
    let session = 0;
    const world = {
      disk: { source: "one\n\ntwo\n", revision: "r1" },
      full: false,
      /** What of the file never answers. */
      hangs: null as "read" | "write" | null,
      /** How many of the next looks at the recovery copy fail. */
      copyFailures: 0,
      values,
      open: () => registry(),
      /** Every window so far is gone, with whatever it had not stored. */
      crash: () => void (session += 1),
    };
    const registry = () => {
      const started = session;
      const alive = <T>(run: () => Promise<T>) =>
        started === session ? run() : new Promise<never>(() => {});
      return new MarkdownPersistenceRegistry({
        checkpointStore: {
          read: (key) =>
            alive(async () => {
              if (world.copyFailures-- > 0) throw asRecoveryCopyFailure(new Error("closed"));
              return store.read(key);
            }),
          replace: (...args) => alive(() => store.replace(...args)),
        },
        keepsCheckpoint: documentKeepsCheckpoint,
        reconcile: documentReconcileStrategy,
        createTransport: () => ({
          ...transport(
            (intent) =>
              alive(async () => {
                if (world.full) throw new Error("disk full");
                if (world.hangs === "write") await new Promise(() => {});
                if (intent.expectedRevision !== world.disk.revision)
                  throw new Error("revision conflict");
                world.disk = { source: intent.source, revision: `r:${intent.source}` };
                return { revision: world.disk.revision };
              }),
            () =>
              alive(() =>
                world.hangs === "read" ? new Promise(() => {}) : Promise.resolve(world.disk),
              ),
          ),
          classifyFailure: () => (world.full ? "transient" : "conflict"),
          describeOutcome: () => "unchanged",
        }),
      });
    };
    return world;
  }

  it.each([
    { order: "neither had unsaved text", unsaved: false },
    { order: "the first had unsaved text", unsaved: true },
  ])(
    "saves both windows' edits, one after the other, when $order as the second opened",
    async ({ unsaved }) => {
      const world = windows();
      const a = await world.open().open(target);
      if (!unsaved) {
        const b = await world.open().open(target);
        a.change("one A\n\ntwo\n", 0);
        b.change("one\n\ntwo B\n", 0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(b.getSnapshot()).toMatchObject({ pending: false, error: null });
        expect(b.getRecoveryCopyStatus?.()).toBeNull();
      } else {
        a.change("one A\n\ntwo\n", 0);
        await vi.advanceTimersByTimeAsync(210);
        expect(world.values.size).toBe(1);
        await world.open().open(target);
        await vi.advanceTimersByTimeAsync(60_000);
        a.change("one A\n\ntwo B\n", a.getSnapshot().editVersion);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(a.getSnapshot()).toMatchObject({ pending: false, error: null });
      }
      expect(world.disk.source).toBe("one A\n\ntwo B\n");
      expect(world.values.size).toBe(0);
    },
  );

  it.each([
    ["notes.md", "one A\n\ntwo\n"],
    ["paper.tex", "one\n\ntwo B\n"],
  ])(
    "takes the other window's save of %s after undoing one that had to wait for it",
    async (relativePath, undone) => {
      const world = windows();
      const a = await world.open().open({ ...target, relativePath });
      const b = await world.open().open({ ...target, relativePath });
      world.full = true;
      a.change("one A\n\ntwo\n", 0);
      await vi.advanceTimersByTimeAsync(600);
      b.change(undone, 0);
      expect(await b.flushNow()).toBe(false);
      world.full = false;
      await vi.advanceTimersByTimeAsync(200);
      expect(world.disk.source).toBe("one A\n\ntwo\n");
      b.change("one\n\ntwo\n", b.getSnapshot().editVersion);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe("one A\n\ntwo\n");
      expect(b.getSnapshot()).toMatchObject({ draftSource: "one A\n\ntwo\n", pending: false });
    },
  );

  it.each([
    { next: "saves newer text", text: "one New\n\ntwo\n", flush: true, closes: true },
    {
      next: "undoes it while this window edits another paragraph",
      text: "one\n\ntwo\n",
      flush: false,
      closes: false,
      edit: "one Old\n\ntwo B\n",
      expected: "one\n\ntwo B\n",
    },
    { next: "undoes it", text: "one\n\ntwo\n", flush: false, closes: true },
    { next: "types on", text: "one New\n\ntwo\n", flush: false, closes: true },
    { next: "types on beside it", text: "one New\n\ntwo\n", flush: false, closes: false },
  ])(
    "saves only local changes to an inherited draft when its writer $next",
    async ({ text, flush, closes, edit, expected }) => {
      const world = windows();
      const a = await world.open().open(target);
      a.change("one Old\n\ntwo\n", 0);
      await vi.advanceTimersByTimeAsync(220);
      const b = await world.open().open(target);
      expect(b.getSnapshot().draftSource).toBe("one Old\n\ntwo\n");
      if (closes) b.release();
      a.change(text, a.getSnapshot().editVersion);
      if (edit) {
        await vi.advanceTimersByTimeAsync(100);
        b.change(edit, b.getSnapshot().editVersion);
      }
      if (flush) expect(await a.flushNow()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      b.noteFreshnessHint();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe(expected ?? text);
      expect(world.values.size).toBe(0);
      expect(b.getSnapshot()).toMatchObject({ pending: false, error: null });
      if (!closes) expect(b.getSnapshot().draftSource).toBe(expected ?? text);
    },
  );

  it("takes back a change from elsewhere that was undone while a draft was reopened twice", async () => {
    const world = windows();
    const outside = (first: string, revision: string) => {
      world.crash();
      world.disk = { source: `${first}\n\nspacer\n\ntwo\n`, revision };
    };
    outside("one", "r1");
    const written = await world.open().open(target);
    written.change("one A\n\nspacer\n\ntwo B\n", 0);
    await vi.advanceTimersByTimeAsync(300);
    outside("one A", "r2");
    // The draft stays the same text; only what it is based on has changed.
    await world.open().open(target);
    await vi.advanceTimersByTimeAsync(300);
    outside("one", "r3");
    await world.open().open(target);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.disk.source).toBe("one\n\nspacer\n\ntwo B\n");
  });

  it.each([
    { path: "notes.md", later: "one Later\n\ntwo\n", choice: "keep" as const },
    { path: "notes.md", later: "one Later\n\ntwo\n", choice: "file" as const },
    // LaTeX never merges, so an edit elsewhere in the file is a conflict too.
    { path: "paper.tex", later: "one\n\ntwo Later\n", choice: "keep" as const },
  ])(
    "asks before text that waited for another window replaces its newer save of $path ($choice)",
    async ({ path, later, choice }) => {
      const world = windows();
      const other = world.open();
      const a = await world.open().open({ ...target, relativePath: path });
      const b = await other.open({ ...target, relativePath: path });
      world.full = true;
      a.change("one A\n\ntwo\n", 0);
      await vi.advanceTimersByTimeAsync(600);
      b.change("one B\n\ntwo\n", 0);
      await vi.advanceTimersByTimeAsync(300);
      b.change("one B1\n\ntwo\n", b.getSnapshot().editVersion);
      await vi.advanceTimersByTimeAsync(300);
      b.release();
      a.change(later, a.getSnapshot().editVersion);
      world.full = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe(later);
      expect(a.getSnapshot()).toMatchObject({ pending: false, error: null });

      // Typing on neither settles it nor leaves the text out of the copy.
      const again = await other.open({ ...target, relativePath: path });
      expect(again.getSnapshot()).toMatchObject({ restoredDraft: true, error: null });
      again.change("one B2\n\ntwo\n", again.getSnapshot().editVersion);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe(later);
      expect(again.getSnapshot()).toMatchObject({ restoredDraft: true });

      world.crash();
      const reopened = await world.open().open({ ...target, relativePath: path });
      expect(reopened.getSnapshot()).toMatchObject({
        draftSource: "one B2\n\ntwo\n",
        restoredDraft: true,
      });
      expect(await reopened.resolveRestoredDraft(choice)).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe(choice === "keep" ? "one B2\n\ntwo\n" : later);
      expect(reopened.getSnapshot()).toMatchObject({
        draftSource: world.disk.source,
        restoredDraft: false,
        pending: false,
      });
      expect(world.values.size).toBe(0);
    },
  );

  it.each(["paper.tex", "refs.bib", "notes.md"])(
    "keeps the copy of a draft chosen over %s until it is saved",
    async (relativePath) => {
      const world = windows();
      const file = { ...target, relativePath };
      world.values.set(projectFileOperationKey(file), {
        token: "earlier",
        baselineSource: "one\n\ntwo\n",
        baselineRevision: "r0",
        draftSource: "one B\n\ntwo\n",
        conflict: true,
      });
      world.disk = { source: "one A\n\ntwo\n", revision: "r1" };
      const lease = await world.open().open(file);
      world.hangs = "read";
      void lease.resolveRestoredDraft("keep");
      await vi.advanceTimersByTimeAsync(1_000);
      world.crash();
      world.hangs = "write";
      const reopened = await world.open().open(file);
      expect(reopened.getSnapshot()).toMatchObject({
        draftSource: "one B\n\ntwo\n",
        restoredDraft: true,
      });
      void reopened.resolveRestoredDraft("keep");
      await vi.advanceTimersByTimeAsync(1_000);
      reopened.change("one C\n\ntwo\n", reopened.getSnapshot().editVersion);
      for (let restarts = 0; restarts < 2; restarts++) {
        await vi.advanceTimersByTimeAsync(1_000);
        world.crash();
        const next = await world.open().open(file);
        expect(next.getSnapshot().draftSource).toBe("one C\n\ntwo\n");
      }
      world.crash();
      world.hangs = null;
      await world.open().open(file);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe("one C\n\ntwo\n");
      expect(world.values.size).toBe(0);
    },
  );

  it.each(["paper.tex", "refs.bib", "notes.md"])(
    "asks about a conflict in %s instead of showing the older failure that stopped saving",
    async (relativePath) => {
      const world = windows();
      const a = await world.open().open({ ...target, relativePath });
      const b = await world.open().open({ ...target, relativePath });
      world.full = true;
      a.change("one A\n\ntwo\n", 0);
      await vi.advanceTimersByTimeAsync(600);
      b.change("one B\n\ntwo\n", 0);
      expect(await b.flushNow({ stopOnConflict: true })).toBe(false);
      expect(b.getSnapshot()).toMatchObject({ savePaused: true, error: expect.anything() });
      world.full = false;
      expect(await a.flushNow()).toBe(true);
      await b.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(b.getSnapshot()).toMatchObject({
        restoredDraft: true,
        savePaused: true,
        error: null,
      });
      expect(world.disk.source).toBe("one A\n\ntwo\n");
      expect(await b.resolveRestoredDraft("keep")).toBe(true);
      expect(world.disk.source).toBe("one B\n\ntwo\n");
      expect(b.getSnapshot()).toMatchObject({ pending: false, savePaused: false, error: null });
    },
  );

  it.each(["notes.md", "paper.tex"])(
    "asks again when the text chosen in %s waited once more and a newer save came first",
    async (relativePath) => {
      const world = windows();
      const file = { ...target, relativePath };
      const other = world.open();
      const a = await world.open().open(file);
      const b = await other.open(file);
      const type = (lease: typeof a, first: string) =>
        lease.change(`${first}\n\ntwo\n`, lease.getSnapshot().editVersion);
      type(a, "one A1");
      expect(await a.flushNow()).toBe(true);
      world.full = true;
      type(a, "one A2");
      await vi.advanceTimersByTimeAsync(600);
      type(b, "one B1");
      await vi.advanceTimersByTimeAsync(600);
      type(b, "one B2");
      await vi.advanceTimersByTimeAsync(600);
      expect(b.getSnapshot()).toMatchObject({ restoredDraft: true });
      expect(await b.resolveRestoredDraft("keep")).toBe(false);
      b.release();
      type(a, "one A3");
      world.full = false;
      expect(await a.flushNow()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(world.disk.source).toBe("one A3\n\ntwo\n");
      expect((await other.open(file)).getSnapshot()).toMatchObject({
        draftSource: "one B2\n\ntwo\n",
        restoredDraft: true,
      });
    },
  );

  it.each([
    { when: "types on after a save that failed", undoes: false },
    { when: "undoes everything and types again", undoes: true },
  ])("asks a window that $when about what the one that took its copy saved", async ({ undoes }) => {
    const world = windows();
    const type = (lease: typeof a, first: string) =>
      lease.change(`${first}\n\ntwo\n`, lease.getSnapshot().editVersion);
    const a = await world.open().open(target);
    world.full = !undoes;
    type(a, "one A");
    if (!undoes) {
      // Typed on since the save that failed, so what reached the file is read first.
      await vi.advanceTimersByTimeAsync(20_000);
      type(a, "one A1");
    }
    await vi.advanceTimersByTimeAsync(250);
    const b = await world.open().open(target);
    world.full = true;
    type(b, "one B");
    await vi.advanceTimersByTimeAsync(125);
    if (undoes) {
      type(a, "one");
      await vi.advanceTimersByTimeAsync(450);
      type(a, "one A1");
    }
    await vi.advanceTimersByTimeAsync(1_000);
    world.full = false;
    // Both retry timers and transport promises must settle between polls.
    // Keep the one-second budget on the same fake clock as the save retries.
    const saved = "one B\n\ntwo\n";
    for (let elapsed = 0; elapsed < 1_000 && world.disk.source !== saved; elapsed += 50)
      await vi.advanceTimersByTimeAsync(50);
    expect(world.disk.source).toBe(saved);
    // Who has the copy is looked up again when that fails, never guessed.
    world.copyFailures = 1;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.disk.source).toBe("one B\n\ntwo\n");
    expect(a.getSnapshot()).toMatchObject({
      draftSource: "one A1\n\ntwo\n",
      restoredDraft: true,
    });
  });

  it("rejects a competing writer's CAS before it can mutate the backend", async () => {
    const { store, values } = durableStore();
    const firstWrite = vi.fn(() => new Promise<{ revision: string }>(() => {}));
    const secondWrite = vi.fn(async () => ({ revision: "rC" }));
    const first = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => transport(firstWrite),
      debounceMs: 60_000,
    });
    const second = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => transport(secondWrite),
      debounceMs: 60_000,
    });
    const a = first.acquire(target, initial)!;
    const b = second.acquire(target, initial)!;
    a.change("B", 0);
    b.change("C", 0);
    void a.flushNow();
    const rejected = b.flushNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(await rejected).toBe(false);
    expect(firstWrite).toHaveBeenCalledOnce();
    expect(secondWrite).not.toHaveBeenCalled();
    expect(values.get(projectFileOperationKey(target))?.draftSource).toBe("B");
    expect(b.getSnapshot()).toMatchObject({ draftSource: "C", pending: true });
    a.release();
    b.release();
  });

  it("awaits storage commit and preserves newer typing during its asynchronous checkpoint", async () => {
    const { store, values } = durableStore();
    const commit = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    const acknowledgement = Promise.withResolvers<{ revision: string }>();
    const gated: MarkdownDraftCheckpointStore = {
      read: store.read,
      replace: async (...args) => {
        admitted.resolve();
        await commit.promise;
        return store.replace(...args);
      },
    };
    const write = vi.fn<MarkdownPersistenceTransport["write"]>(() => acknowledgement.promise);
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: gated,
      createTransport: () => transport(write),
      debounceMs: 60_000,
    });
    const lease = registry.acquire(target, initial)!;
    lease.change("B", 0);
    void lease.flushNow();
    await admitted.promise;
    expect(write).not.toHaveBeenCalled();
    lease.change("C", lease.getSnapshot().editVersion);
    commit.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]![0].source).toBe("B");
    expect(values.get(projectFileOperationKey(target))).toMatchObject({
      draftSource: "C",
      publicationIntent: { source: "B" },
    });
    expect(lease.getSnapshot().draftSource).toBe("C");
    lease.release();
  });

  it("replays a recovered create-only intent with the same ID when historical current is missing", async () => {
    const { store, values } = durableStore();
    const publicationIntent: MarkdownSaveIntent = {
      mutationId: "stable-create-after-crash",
      source: "Historical",
      expectedRevision: "historical-revision",
      editVersion: 0,
      createOnly: true,
    };
    const key = projectFileOperationKey(target);
    values.set(key, {
      token: "previous-renderer",
      baselineSource: "Historical",
      baselineRevision: "historical-revision",
      draftSource: "Historical",
      conflict: false,
      currentMissing: true,
      publicationSource: "Historical",
      publicationIntent,
    });
    const write = vi.fn(async (intent: MarkdownSaveIntent) => {
      expect(values.get(key)).toMatchObject({ currentMissing: true, publicationIntent });
      expect(intent).toEqual(publicationIntent);
      return { revision: "created" };
    });
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: store,
      createTransport: () => ({
        ...transport(write),
        readForReview: async () => ({ missing: true, revision: null }),
      }),
    });
    const lease = await registry.open(target);
    expect(await lease.flushNow()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(lease.getSnapshot()).toMatchObject({
      baselineRevision: "created",
      currentMissing: false,
      pending: false,
    });
    lease.release();
  });
});
