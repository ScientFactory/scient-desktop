import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { compileScientex } from "./latexVisualDocument";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import { createInkSession } from "./scientTeX/inkDocument";
import { trackProjectHistory } from "./scientTeX/inkProjectHistory";
import { cacheHistory } from "./scientTeX/inkSavedHistory";
import { SourceSessionHistory } from "./sourceSessionHistory";

function open(key: string, ...args: Parameters<typeof multiOwnerFixture>) {
  const f = multiOwnerFixture(...args);
  const history = new SourceSessionHistory(f.root);
  const files = Array.from(f.read().files, ([path, file]) => ({
    path,
    contents: file.contents,
    ...file.owner!,
  }));
  const identity = { ...files[0]!, files };
  const current = f.read().editorSnapshot;
  const session = createInkSession(
    compileScientex(current.source, 0, current.setupSource),
    current,
    {
      write: f.write,
      read: f.read,
      reveal: () => {},
      history,
      identity,
    },
  );
  history.setHistoryOwner(identity);
  history.registerHistory(session.paper.history);
  const restored = vi.fn();
  const detach = trackProjectHistory(
    key,
    session,
    history,
    identity,
    [f.root, f.chapter],
    f.read,
    restored,
  );
  return {
    ...f,
    session,
    restored,
    [Symbol.dispose]() {
      detach?.();
      f.dispose();
    },
  };
}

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
        { source: old.source, patches: [replace("Start."), replace("Body.")] },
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
});
