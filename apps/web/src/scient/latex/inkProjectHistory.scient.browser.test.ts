import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { historyFixture } from "./inkMultiOwnerFixture";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import { trackProjectHistory } from "./scientTeX/inkProjectHistory";
import { cacheHistory } from "./scientTeX/inkSavedHistory";

function open(key: string, ...args: Parameters<typeof historyFixture>) {
  const f = historyFixture(...args);
  const { history, session } = f;
  const restored = vi.fn();
  let detach: (() => void) | undefined;
  function track() {
    detach?.();
    const identity = f.identity();
    history.setHistoryOwner(identity);
    detach = trackProjectHistory(
      key,
      session,
      history,
      identity,
      [f.root, f.chapter],
      f.read,
      restored,
    );
  }
  track();
  return {
    ...f,
    track,
    restored,
    [Symbol.dispose]() {
      detach?.();
      f.dispose();
    },
  };
}

it("restores single-file structural undo across a trailing newline without writing on open", async () => {
  const key = randomUUID();
  const block = "\\begin{customunknown}\nopaque block\n\\end{customunknown}";
  const initial = "\\documentclass{article}\n\\begin{document}\n" + block + "\n\\end{document}\n";
  const edited = initial.replace(block, "First.\n\nSecond.");
  try {
    using first = open(key, initial);
    const current = first.session.current();
    const patch = latexOwnedSourcePatch(
      current.source,
      0,
      current.source.length,
      edited.trimEnd(),
    )!;
    expect(first.session.editSource({ source: current.source, patches: [patch] }, current)).toBe(
      true,
    );
    expect(await first.root.flushNow()).toBe(true);
    const root = first.root.getSnapshot();
    expect(root.baselineSource).toBe(edited);
    await expect
      .poll(() => cacheHistory(key))
      .toMatchObject({ project: { undo: [expect.anything()] } });
    const revisions = { root: root.baselineRevision, chapter: "chapter-0" };
    using stale = open(key, edited.trimEnd(), undefined, revisions);
    using next = open(key, edited, undefined, revisions);
    await expect.poll(() => next.restored.mock.calls.length).toBe(1);
    expect(stale.session.paper.canUndo).toBe(false);
    expect(next.root.getSnapshot().editVersion).toBe(0);
    expect(next.session.paper.history(false)).toBe(true);
    expect(next.root.getSnapshot().draftSource).toBe(initial);
    expect(next.session.paper.history(true)).toBe(true);
    expect(next.root.getSnapshot().draftSource).toBe(edited);
    expect(next.root.getSnapshot().editVersion).toBe(2);
  } finally {
    await clearHistory(key);
  }
});

it("saves a change in project membership and restores the include itself after reopening", async () => {
  const key = randomUUID();
  const initial = "\\documentclass{article}\n\\begin{document}\nStart.\n\\end{document}\n% notes\n";
  const chapter = "\\begin{tabular}{l}RESULT\\end{tabular}";
  const include = "\n\n\\input{chapter}";
  const edited = initial.replace("Start.", "Start.!" + include);
  try {
    using f = open(key, initial, chapter);
    const { paper } = f.session;
    expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 7 }, "Start.!")).toBe(true);
    const typed = f.session.current();
    const start = typed.source.indexOf("Start.!") + "Start.!".length;
    const patch = {
      start,
      end: start,
      expected: "",
      replacement: include,
      insertionAffinity: "before" as const,
    };
    expect(f.session.editSource({ source: typed.source, patches: [patch] }, typed)).toBe(true);
    f.track();
    expect(await f.root.flushNow()).toBe(true);
    expect(f.root.getSnapshot().baselineSource).toBe(edited);
    await expect
      .poll(() => cacheHistory(key))
      .toMatchObject({
        project: { undo: [expect.anything(), expect.anything()], redo: [] },
      });
    expect(paper.history(false)).toBe(true);
    f.track();
    expect(paper.history(false)).toBe(true);
    expect(await f.root.flushNow()).toBe(true);
    const root = f.root.getSnapshot();
    expect(root.baselineSource).toBe(initial);
    await expect
      .poll(() => cacheHistory(key))
      .toMatchObject({
        project: { undo: [], redo: [expect.anything(), expect.anything()] },
      });
    using reopened = open(key, initial, chapter, {
      root: root.baselineRevision,
      chapter: f.chapter.getSnapshot().baselineRevision,
    });
    await expect.poll(() => reopened.restored.mock.calls.length).toBe(1);
    expect(reopened.root.getSnapshot().editVersion).toBe(0);
    expect(reopened.session.paper.history(true)).toBe(true);
    expect(reopened.session.paper.history(true)).toBe(true);
    expect(reopened.root.getSnapshot().draftSource).toBe(edited);
    expect(reopened.chapter.getSnapshot().editVersion).toBe(0);
    expect(reopened.session.current().source).toContain("RESULT");
  } finally {
    await clearHistory(key);
  }
});

it("drops stale undo offsets when a listener edits during a deletion, including on disk", async () => {
  const key = randomUUID();
  try {
    using f = open(key);
    const { paper } = f.session;
    const at = { block: 0, field: 0, caret: 0 };
    expect(paper.replace(paper.revision, { ...at, caret: 7 }, "Start.!")).toBe(true);
    const stop = f.root.subscribe(() => {
      const { editVersion, draftSource } = f.root.getSnapshot();
      if (editVersion !== 2) return;
      stop();
      f.root.change("% listener\r\n" + draftSource, editVersion);
    });
    const before = f.root.getSnapshot().draftSource;
    expect(paper.replaceSelection!(paper.revision, at, { ...at, caret: 5 }, "")).toBe(true);
    const expected = "% listener\r\n" + before.replace("Start.", ".");
    expect(f.session.current().rootSource).toBe(expected);
    expect(paper.history(false)).toBe(false);
    expect(f.root.getSnapshot().draftSource).toBe(expected);
    expect(paper.canUndo || paper.canRedo).toBe(false);
    expect(paper.replace(paper.revision, { ...at, caret: 1 }, "X.!")).toBe(true);
    expect(await f.root.flushNow()).toBe(true);
    const root = f.root.getSnapshot();
    const chapter = f.chapter.getSnapshot();
    await expect.poll(async () => !!(await cacheHistory(key))).toBe(true);
    using reopened = open(key, root.draftSource, chapter.draftSource, {
      root: root.baselineRevision,
      chapter: chapter.baselineRevision,
    });
    await expect.poll(() => reopened.restored.mock.calls.length).toBe(1);
    expect(reopened.session.paper.history(false)).toBe(true);
    expect(reopened.root.getSnapshot().draftSource).toBe(expected);
    expect(reopened.session.paper.canUndo).toBe(false);
  } finally {
    await clearHistory(key);
  }
});

it("binds multi-file undo and redo to fresh leases only after both files are saved", async () => {
  const key = randomUUID();
  try {
    using first = open(key);
    const old = first.session.current();
    const replace = (text: string) => {
      const start = old.source.indexOf(text);
      return latexOwnedSourcePatch(old.source, start, start + text.length, "Changed.")!;
    };
    expect(
      first.session.editSource(
        { source: old.source, patches: [replace("Start."), replace("Body."), replace("End.")] },
        old,
      ),
    ).toBe(true);
    expect(await first.root.flushNow()).toBe(true);
    if (first.chapter.getSnapshot().baselineSource !== "Changed.")
      expect(await cacheHistory(key)).toBeUndefined();
    expect(await first.chapter.flushNow()).toBe(true);
    const root = first.root.getSnapshot();
    const chapter = first.chapter.getSnapshot();
    const revisions = { root: root.baselineRevision, chapter: chapter.baselineRevision };
    await expect.poll(async () => !!(await cacheHistory(key))).toBe(true);
    expect(root.baselineSource).toBe(
      old.rootSource!.replace("Start.", "Changed.").replace("End.", "Changed."),
    );
    const row = await cacheHistory(key);
    expect(row).toMatchObject({
      project: { undo: [[expect.anything(), expect.anything()]], redo: [] },
    });
    expect(JSON.stringify(row)).not.toContain("documentId");
    using stale = open(key, root.baselineSource, chapter.baselineSource, {
      ...revisions,
      chapter: "other",
    });
    using second = open(key, root.baselineSource, chapter.baselineSource, revisions);
    await expect.poll(() => second.restored.mock.calls.length).toBe(1);
    expect(stale.restored).not.toHaveBeenCalled();
    expect(stale.session.paper.history(false)).toBe(false);
    expect(second.root.getSnapshot().editVersion).toBe(0);
    expect(second.chapter.getSnapshot().editVersion).toBe(0);
    expect(second.session.paper.history(false)).toBe(true);
    expect(second.root.getSnapshot().draftSource).toBe(old.rootSource);
    expect(second.chapter.getSnapshot().draftSource).toBe("Body.");
    expect(second.session.paper.history(true)).toBe(true);
    expect(second.root.getSnapshot().draftSource).toBe(root.baselineSource);
    expect(second.chapter.getSnapshot().draftSource).toBe(chapter.baselineSource);
  } finally {
    await clearHistory(key);
  }
});

it("restores an Enter at an included file's EOF and the following typing as two changes", async () => {
  const key = randomUUID();
  try {
    using first = open(key);
    const { paper } = first.session;
    const point = { block: 1, field: 0, caret: 5 };
    expect(paper.transform!(paper.revision, point, 5, "split")).toBe(true);
    const split = first.chapter.getSnapshot().draftSource;
    const group = {};
    for (const text of ["X", "XY"])
      expect(
        paper.replace(paper.revision, { block: 2, field: 0, caret: text.length }, text, group),
      ).toBe(true);
    expect(await first.chapter.flushNow()).toBe(true);
    const root = first.root.getSnapshot();
    const chapter = first.chapter.getSnapshot();
    expect(chapter.baselineSource).toBe(split + "XY");
    await expect.poll(async () => !!(await cacheHistory(key))).toBe(true);
    using fresh = open(key, root.baselineSource, chapter.baselineSource, {
      root: root.baselineRevision,
      chapter: chapter.baselineRevision,
    });
    await expect.poll(() => fresh.restored.mock.calls.length).toBe(1);
    for (const [redo, text] of [
      [false, split],
      [false, "Body."],
      [true, split],
      [true, chapter.baselineSource],
    ] as const) {
      expect(fresh.session.paper.history(redo)).toBe(true);
      expect(fresh.chapter.getSnapshot().draftSource).toBe(text);
      expect(fresh.root.getSnapshot().draftSource).toBe(root.baselineSource);
      expect(fresh.session.current()).toBe(fresh.read().editorSnapshot);
    }
  } finally {
    await clearHistory(key);
  }
});

async function clearHistory(key: string) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("scient-ink-saved-history", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("history", "readwrite");
      tx.objectStore("history").delete(key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
