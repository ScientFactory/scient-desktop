import {
  render as _fixtureRender,
  type Screen,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";
import { useLayoutEffect } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MarkdownPersistenceRegistry,
  keepBothVersions,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "~/scient/markdownEditor/persistence/markdownDraftCheckpointTestkit";
import { useLatexSourceRecovery } from "./source/useLatexSourceRecovery";
import {
  checkpointVisualDraft,
  clearVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft,
} from "./scientTeX/visualDrafts";
import {
  parkUnpublishedSource,
  readStartupRecovery,
  readStoredRecovery,
} from "./scientTeX/visualRecovery";

const key = "synthetic-source-recovery";
const base = "\\documentclass{article}\n\\begin{document}Original.\\end{document}";
const mine = base.replace("Original", "Mine");
const newer = base.replace("Original", "Newer");

describe("Source recovery without a Visual editor", () => {
  let lease: MarkdownPersistenceLease;

  let disk: { source: string; revision: string };
  let presentation: string;
  const write = vi.fn();
  const offline = new Error("simulated unavailable writer");
  const openLease = () => {
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      debounceMs: 5_000,
      reconcile: () => keepBothVersions,
      createTransport: () => ({
        read: async () => disk,
        write: async (intent) => {
          await write(intent);
          if (intent.expectedRevision !== disk.revision) throw new Error("conflict");
          disk = { source: intent.source, revision: `${disk.revision}+` };
          return { revision: disk.revision };
        },
        classifyFailure: (error) => (error === offline ? "terminal" : "conflict"),
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    return registry.acquire(
      {
        environmentId: EnvironmentId.make("recovery"),
        cwd: "/synthetic",
        relativePath: "paper.tex",
      },
      {
        contents: disk.source,
        revision: disk.revision,
        relativePath: "paper.tex",
        byteLength: disk.source.length,
        truncated: false,
      },
    )!;
  };
  function Host({ _fixture }: { _fixture: _Fixture }) {
    const current = useLatexSourceRecovery(lease, key, presentation);
    useLayoutEffect(() => {
      _fixture.publishRecovery(current);
    });
    return null;
  }
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());

    localStorage.clear();
    clearVisualDraft(key);
    write.mockReset();
    disk = { source: base, revision: "r1" };
    presentation = "visual";
    lease = openLease();
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  const mount = async (_fixture: _Fixture) =>
    await act(async () => await _fixture.root0.rerender(<Host _fixture={_fixture} />));
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    lease.release();
    _fixture.container.remove();
    clearVisualDraft(key);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  it("checkpoints accepted Source typing, including pagehide before the coalesced write", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture);
    await act(async () => {
      lease.change(mine, lease.getSnapshot().editVersion);
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(readPersistedVisualDraft(key)).toEqual({ source: mine, baseRevision: "r1" });
    expect(write).not.toHaveBeenCalled();
  });
  // regression: a choice made before Visual opened left Visual's record, offered once it did
  it("forgets the draft given up for the file in a project record nobody opened", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const project = "recovery\0/synthetic\0project-visual:";
    const slot = (root: string) => `scient:latex-visual-draft:source:${project}${root}`;
    const file = (path: string, source: string) => ({ path, source, baseRevision: "r1" });
    const revisions = (paper: string) =>
      JSON.stringify([
        ["paper.tex", paper],
        ["two.tex", "t1"],
      ]);
    const store = (root: string, record: unknown) =>
      localStorage.setItem(slot(root), JSON.stringify(record));
    const stored = (root: string): unknown => JSON.parse(localStorage.getItem(slot(root))!);
    const foreign = { source: newer, baseRevision: "r1" };
    store("paper.tex", { source: mine, baseRevision: "r1" });
    store("alone.tex", {
      source: null,
      baseRevision: revisions("r1"),
      files: [file("paper.tex", mine)],
    });
    store("both.tex", {
      source: null,
      baseRevision: revisions("r1"),
      files: [file("paper.tex", mine), file("two.tex", "Two, mine.")],
    });
    store("other.tex", foreign);
    lease.change(mine, lease.getSnapshot().editVersion);
    const theirs = base.replace("Original", "Theirs");
    disk = { source: theirs, revision: "r2" };
    await mount(_fixture);
    await act(async () => expect(await lease.flushNow()).toBe(false));
    await act(async () => expect(await lease.resolveWithDisk("r2")).toBe(true));

    expect(stored("paper.tex")).toBeNull();
    expect(stored("alone.tex")).toBeNull();
    expect(stored("both.tex")).toEqual({
      source: null,
      baseRevision: revisions("r2"),
      files: [file("two.tex", "Two, mine.")],
    });
    expect(stored("other.tex")).toEqual(foreign);
    const { recovery } = readStartupRecovery(`${project}paper.tex`, { source: theirs });
    expect(recovery).toBeNull();
  });
  it("offers a reopened source copy without writing, then applies only the compared version", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    checkpointVisualDraft(key, mine, "r1");
    flushVisualDraft(key);
    await mount(_fixture);
    expect(_fixture.recovery.recovery?.source).toBe(mine);
    expect(lease.getSnapshot().draftSource).toBe(base);
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
      lease.change(newer, lease.getSnapshot().editVersion);
    });
    await act(async () => {
      expect(_fixture.recovery.apply(base)).toBe(false);
    });
    await act(async () => {
      expect(_fixture.recovery.apply(newer)).toBe(true);
    });
    expect(lease.getSnapshot().draftSource).toBe(mine);
    expect(_fixture.recovery.recovery).toBeNull();
    expect(readPersistedVisualDraft(key)?.source).toBe(mine);
    await act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
    expect(readPersistedVisualDraft(key)).toBeNull();
  });
  it("keeps offered work while new Source edits are saved", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    parkUnpublishedSource(key, mine, "r0");
    await mount(_fixture);
    await act(async () => {
      lease.change(newer, lease.getSnapshot().editVersion);
    });
    await act(async () => {
      await lease.flushNow();
    });
    expect(_fixture.recovery.recovery?.source).toBe(mine);
    expect(readStoredRecovery(key)?.source).toBe(mine);
    expect(disk.source).toBe(newer);
  });
  it("discards only the shown record when another independent recovery arrived", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    parkUnpublishedSource(key, mine, "r0");
    await mount(_fixture);
    parkUnpublishedSource(key, newer, "r2");
    await act(async () => _fixture.recovery.discard());
    expect(_fixture.recovery.recovery?.source).toBe(newer);
    expect(readStoredRecovery(key)?.source).toBe(newer);
  });
  it("recovers one interrupted fraction with its mixed line endings over changed disk", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture);
    const unsaved =
      base.replace("Original", "\\frac{1}{27}") + "\r\n% untouched \u{1F9ED}\n\\opaque{a}\r\n";
    await act(async () => {
      lease.change(unsaved, lease.getSnapshot().editVersion);
    });
    expect(lease.getSnapshot().pending).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(readPersistedVisualDraft(key)?.source).toBe(unsaved);
    expect(disk.source).toBe(base);
    await act(async () => await _fixture.root0.rerender(null));
    lease.release();
    disk = { source: newer, revision: "external" };
    lease = openLease();
    await mount(_fixture);
    expect(_fixture.recovery.recovery?.source).toBe(unsaved);
    expect(_fixture.recovery.apply(base)).toBe(false);
    expect(disk.source).toBe(newer);
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
      expect(_fixture.recovery.apply(newer)).toBe(true);
    });
    expect(_fixture.recovery.apply(newer)).toBe(false);
    expect(lease.getSnapshot().draftSource).toBe(unsaved);
    await act(async () => {
      expect(await lease.flushNow()).toBe(true);
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ source: unsaved, expectedRevision: "external" }),
    );
    expect(disk.source).toBe(unsaved);
    expect(readStoredRecovery(key)).toBeNull();
    expect(readPersistedVisualDraft(key)).toBeNull();
  });
  it("retains a failed save through retry until the exact source is acknowledged", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture);
    const held = mine + "\r\n% held\r\n";
    write.mockRejectedValueOnce(offline);
    await act(async () => {
      lease.change(held, lease.getSnapshot().editVersion);
      expect(await lease.flushNow()).toBe(false);
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(readPersistedVisualDraft(key)?.source).toBe(held);
    expect(lease.getSnapshot()).toMatchObject({ pending: true, draftSource: held });
    expect(disk.source).toBe(base);
    await act(async () => {
      expect(await lease.retry()).toBe(true);
    });
    expect(disk.source).toBe(held);
    expect(lease.getSnapshot()).toMatchObject({ pending: false, error: null });
    expect(readPersistedVisualDraft(key)).toBeNull();
  });
  it.each(["in flight", "coalesced", "second undo"])(
    "does not reopen a superseded denominator after undo and an immediate twin edit (%s)",
    async (order) => {
      await using fixture = _createFixture();
      fixture.cleanup.defer(() => _cleanupFixture1(fixture));
      await _setupFixture0(fixture);
      await mount(fixture);
      const first = base.replace("Original", "\\frac{1}{27} and \\frac{1}{2}");
      const twin = base.replace("Original", "\\frac{1}{2} and \\frac{1}{27}");
      const original = base.replace("Original", "\\frac{1}{2} and \\frac{1}{2}");
      const typedOn = base.replace("Original", "\\frac{1}{2} and \\frac{1}{278}");
      const change = (text: string) =>
        expect(lease.change(text, lease.getSnapshot().editVersion)).toBe(true);
      change(original);
      expect(await lease.flushNow()).toBe(true);
      write.mockClear();
      const gate = Promise.withResolvers<void>();
      write.mockImplementationOnce(() => gate.promise);
      change(first);
      expect(flushVisualDraft(key)).toBe(true);
      const publishing = order === "in flight" ? lease.flushNow() : null;
      if (publishing) await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
      // Before the checkpoint timer fires, undo to the previous text and
      // edit the second occurrence. A newly mounted view reads this lease.
      change(original);
      change(twin);
      if (!publishing) {
        // Also exercise coalescing two consecutive accepted versions.
        expect(readPersistedVisualDraft(key)).toBeNull();
        expect(flushVisualDraft(key)).toBe(true);
        change(typedOn);
        if (order === "second undo") change(original);
      }
      const active = publishing ? twin : order === "coalesced" ? typedOn : original;
      expect(lease.getSnapshot().draftSource).toBe(active);
      const startup = publishing ? readStartupRecovery(key, { source: active }).recovery : null;
      if (publishing) {
        expect(readPersistedVisualDraft(key)?.source).toBe(twin);
        expect(write).toHaveBeenCalledOnce();
      }
      gate.resolve();
      expect(await (publishing ?? lease.flushNow())).toBe(true);
      expect(disk.source).toBe(active);
      if (publishing) {
        expect(
          write.mock.calls.map(([intent]) => [intent.source, intent.expectedRevision]),
        ).toEqual([
          [first, "r1+"],
          [twin, "r1++"],
        ]);
      }
      expect(lease.getSnapshot()).toMatchObject({ pending: false, conflict: null });
      expect(startup).toBeNull();
      expect(readStartupRecovery(key, { source: disk.source }).recovery).toBeNull();
      expect(readPersistedVisualDraft(key)).toBeNull();
      expect(readStoredRecovery(key)).toBeNull();
    },
  );
  it.each(["save", "startup", "undo"])(
    "preserves another window's replacement of a superseded checkpoint on %s",
    async (action) => {
      await using fixture = _createFixture();
      fixture.cleanup.defer(() => _cleanupFixture1(fixture));
      await _setupFixture0(fixture);
      await mount(fixture);
      expect(lease.change(mine, lease.getSnapshot().editVersion)).toBe(true);
      expect(flushVisualDraft(key)).toBe(true);
      expect(lease.change(newer, lease.getSnapshot().editVersion)).toBe(true);
      const slot = "scient:latex-visual-draft:source:" + key;
      const other = JSON.stringify({ source: mine, baseRevision: "external" });
      localStorage.setItem(slot, other);
      if (action === "startup") {
        const revived = readStartupRecovery(key, { source: newer }).recovery;
        expect(revived).toMatchObject({ source: mine, baseRevision: "external" });
        expect(flushVisualDraft(key)).toBe(true);
        expect(readPersistedVisualDraft(key)?.source).toBe(newer);
        expect(await lease.flushNow()).toBe(true);
        expect(readStoredRecovery(key)).toEqual(revived);
      } else {
        if (action === "undo")
          expect(lease.change(base, lease.getSnapshot().editVersion)).toBe(true);
        expect(await lease.flushNow()).toBe(true);
        expect(disk.source).toBe(action === "undo" ? base : newer);
        expect(localStorage.getItem(slot)).toBe(other);
      }
    },
  );

  it("keeps the latest twin draft and a real outside change when an earlier write loses", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    await mount(fixture);
    const gate = Promise.withResolvers<void>();
    write.mockImplementationOnce(() => gate.promise);
    expect(lease.change(mine, lease.getSnapshot().editVersion)).toBe(true);
    expect(flushVisualDraft(key)).toBe(true);
    const saving = lease.flushNow({ stopOnConflict: true });
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(lease.change(base, lease.getSnapshot().editVersion)).toBe(true);
    expect(lease.change(newer, lease.getSnapshot().editVersion)).toBe(true);
    const outside = { source: base + "\r\n% external", revision: "r2" };
    disk = outside;
    gate.resolve();
    expect(await saving).toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(lease.getSnapshot()).toMatchObject({
      pending: true,
      draftSource: newer,
      conflict: { externalRevision: "r2", externalSource: outside.source },
    });
    expect(flushVisualDraft(key)).toBe(true);
    expect(readPersistedVisualDraft(key)?.source).toBe(newer);
    expect(readStartupRecovery(key, { source: disk.source }).recovery?.source).toBe(newer);
    expect(disk).toBe(outside);
  });

  it("offers nothing after a held draft is undone, and leaves another window's held copy alone", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    await mount(fixture);
    const change = (text: string) =>
      act(async () => {
        expect(lease.change(text, lease.getSnapshot().editVersion)).toBe(true);
        flushVisualDraft(key);
      });
    await change(mine);
    disk = { source: newer, revision: "r2" };
    await act(async () => void (await lease.flushNow({ stopOnConflict: true })));
    expect(lease.getSnapshot().conflict).toMatchObject({ externalSource: newer });
    expect(readPersistedVisualDraft(key)?.source).toBe(mine);
    await change(base);
    expect(lease.getSnapshot().conflict).toMatchObject({ externalSource: newer });
    expect(readPersistedVisualDraft(key)).toBeNull();
    expect(fixture.recovery.storageFailed).toBe(false);
    // Another window holds its own draft of the same file: this one says that it has no copy.
    const other = JSON.stringify({ source: "other", baseRevision: "r1" });
    localStorage.setItem("scient:latex-visual-draft:source:" + key, other);
    await change(mine);
    expect(fixture.recovery.storageFailed).toBe(true);
    await change(base);
    expect(localStorage.getItem("scient:latex-visual-draft:source:" + key)).toBe(other);
  });

  it("preserves an undo to disk while an earlier write is still in flight", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture);
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    write.mockImplementation((intent) => (intent.source === mine ? first.promise : second.promise));
    let saved!: Promise<boolean>;
    await act(async () => {
      lease.change(mine, lease.getSnapshot().editVersion);
      saved = lease.flushNow();
    });
    expect(write).toHaveBeenCalledOnce();
    flushVisualDraft(key);
    await act(async () => {
      lease.change(base, lease.getSnapshot().editVersion);
    });
    window.dispatchEvent(new Event("pagehide"));
    const during = readPersistedVisualDraft(key);
    await act(async () => first.resolve());
    expect(disk.source).toBe(mine);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: base, pending: true });
    window.dispatchEvent(new Event("pagehide"));
    const after = readPersistedVisualDraft(key);
    await act(async () => {
      second.resolve();
      expect(await saved).toBe(true);
    });
    expect(disk.source).toBe(base);
    expect(readPersistedVisualDraft(key)).toBeNull();
    expect({ during, after }).toEqual({
      during: { source: base, baseRevision: "r1" },
      after: { source: base, baseRevision: "r1" },
    });
  });
  it.each(["before", "after", "after remount"])("keeps edits %s acknowledgement", async (when) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    write.mockImplementation((intent) => (intent.source === mine ? first : second));
    await mount(_fixture);
    let firstLanded!: () => void;
    const acknowledged = new Promise<void>((resolve) => {
      firstLanded = resolve;
    });
    const stop = lease.subscribe(() => {
      if (lease.getSnapshot().baselineSource === mine) firstLanded();
    });
    let saved!: Promise<boolean>;
    await act(async () => {
      lease.change(mine, lease.getSnapshot().editVersion);
      saved = lease.flushNow();
    });
    expect(write).toHaveBeenCalledOnce();
    await act(async () => {
      lease.change(newer, lease.getSnapshot().editVersion);
    });
    flushVisualDraft(key);
    expect(readPersistedVisualDraft(key)).toEqual({ source: newer, baseRevision: "r1" });
    await act(async () => {
      releaseFirst();
      await acknowledged;
    });
    expect(disk.source).toBe(mine);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: newer, pending: true });
    expect(readPersistedVisualDraft(key)).toEqual({ source: newer, baseRevision: "r1" });
    if (when === "after remount") {
      await act(async () => await _fixture.root0.rerender(null));
      await mount(_fixture);
      expect(_fixture.recovery.recovery).toBeNull();
    }
    const latest = when === "before" ? newer : `${newer}\n% later`;
    if (latest !== newer) {
      await act(async () => {
        expect(lease.change(latest, lease.getSnapshot().editVersion)).toBe(true);
        expect(readStartupRecovery(key, { source: latest }).recovery).toBeNull();
      });
      expect(readPersistedVisualDraft(key)).toEqual({
        source: latest,
        baseRevision: disk.revision,
      });
    }
    await act(async () => {
      releaseSecond();
      expect(await saved).toBe(true);
    });
    expect(disk.source).toBe(latest);
    expect(readPersistedVisualDraft(key)).toBeNull();
    expect(readStoredRecovery(key)).toBeNull();
    stop();
  });
});

function _createFixture() {
  let _published_recovery = undefined! as ReturnType<typeof useLatexSourceRecovery>;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get recovery() {
      return _published_recovery;
    },
    publishRecovery(next: typeof _published_recovery) {
      _published_recovery = next;
    },

    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
