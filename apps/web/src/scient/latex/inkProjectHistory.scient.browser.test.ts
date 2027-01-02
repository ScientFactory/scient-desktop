import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { historyFixture } from "./inkMultiOwnerFixture";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import { compileScientex } from "./latexVisualDocument";
import { createInkSession } from "./scientTeX/inkDocument";
import { trackProjectHistory } from "./scientTeX/inkProjectHistory";
import { cacheHistory } from "./scientTeX/inkSavedHistory";
import { SourceSessionHistory } from "./sourceSessionHistory";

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
  function untrack() {
    detach?.();
    detach = undefined;
  }
  /** Unmount, then let go of every lease, as the editor does. */
  function close() {
    untrack();
    f.dispose();
  }
  return { ...f, track, untrack, close, restored, [Symbol.dispose]: close };
}

type Opened = ReturnType<typeof open>;

function type(f: Opened, text: string) {
  const { paper } = f.session;
  const caret = text.length;
  expect(paper.replace(paper.revision, { block: 0, field: 0, caret }, text)).toBe(true);
}

/** Edit both files in one step, leaving two saves to finish. */
function editBoth({ session }: Opened) {
  const old = session.current();
  const patches = ["Start.", "Body."].map((text) => {
    const start = old.source.indexOf(text);
    return latexOwnedSourcePatch(old.source, start, start + text.length, "Changed.")!;
  });
  expect(session.editSource({ source: old.source, patches }, old)).toBe(true);
}

function saved({ root, chapter }: Opened) {
  const [main, body] = [root.getSnapshot(), chapter.getSnapshot()];
  return [
    main.baselineSource,
    body.baselineSource,
    { root: main.baselineRevision, chapter: body.baselineRevision },
  ] as const;
}

it.each(["already running", "not started"])(
  "keeps undo when the editor closes with its save %s",
  async (save) => {
    const key = randomUUID();
    try {
      using f = open(key);
      const before = f.root.getSnapshot().draftSource;
      type(f, "Start.!");
      const edited = f.root.getSnapshot().draftSource;
      if (save === "already running") {
        void f.root.flushNow();
        expect(f.root.getSnapshot().inFlight).toBe(true);
      }
      f.close();
      expect(f.root.getSnapshot().baselineSource).toBe(before);
      expect(await cacheHistory(key)).toBeUndefined();
      await expect
        .poll(() => cacheHistory(key))
        .toMatchObject({ project: { undo: [expect.anything()], redo: [] } });
      expect(f.root.getSnapshot().baselineSource).toBe(edited);
      using next = open(key, ...saved(f));
      await expect.poll(() => next.restored.mock.calls.length).toBe(1);
      expect(next.session.paper.history(false)).toBe(true);
      expect(next.root.getSnapshot().draftSource).toBe(before);
    } finally {
      await clearHistory(key);
    }
  },
);

it("saves the edit made during an earlier save, never the state between them", async () => {
  const key = randomUUID();
  try {
    using f = open(key);
    type(f, "Start.!");
    void f.root.flushNow();
    expect(f.root.getSnapshot().inFlight).toBe(true);
    type(f, "Start.!?");
    const latest = f.root.getSnapshot().draftSource;
    f.close();
    await expect.poll(async () => !!(await cacheHistory(key))).toBe(true);
    expect(await cacheHistory(key)).toMatchObject({
      project: { files: [expect.anything(), { path: "main.tex", source: latest }] },
    });
    using next = open(key, ...saved(f));
    await expect.poll(() => next.restored.mock.calls.length).toBe(1);
    while (next.session.paper.history(false));
    expect(next.root.getSnapshot().draftSource).toContain("\r\nStart.\r\n");
  } finally {
    await clearHistory(key);
  }
});

it("drops undo when another view edits the file before the closed editor's save finishes", async () => {
  const key = randomUUID();
  try {
    using f = open(key);
    const other = f.registry.acquire(f.root.target, null)!;
    type(f, "Start.!");
    void f.root.flushNow();
    expect(f.root.getSnapshot().inFlight).toBe(true);
    f.close();
    const { draftSource, editVersion } = other.getSnapshot();
    expect(other.change("% elsewhere\r\n" + draftSource, editVersion)).toBe(true);
    // The same bytes again are still a newer edit, and their offsets are unproven.
    expect(other.change(draftSource, editVersion + 1)).toBe(true);
    expect(await other.flushNow()).toBe(true);
    expect(other.getSnapshot().baselineSource).toBe(draftSource);
    expect(await cacheHistory(key)).toBeUndefined();
    other.release();
  } finally {
    await clearHistory(key);
  }
});

it("waits for every file after closing and never records a half-saved project", async () => {
  const key = randomUUID();
  try {
    using f = open(key);
    // An input another view has not handed over holds the chapter's history back.
    const other = f.registry.acquire(f.chapter.target, null)!;
    editBoth(f);
    f.close();
    expect(other.retainPendingInput({ message: "typing", payload: null })).toBe(true);
    await expect.poll(() => f.root.getSnapshot().baselineSource).toContain("Changed.");
    expect(await cacheHistory(key)).toBeUndefined();
    expect(other.retainPendingInput(null)).toBe(true);
    await expect
      .poll(() => cacheHistory(key))
      .toMatchObject({ project: { undo: [[expect.anything(), expect.anything()]] } });
    other.release();
    using next = open(key, ...saved(f));
    await expect.poll(() => next.restored.mock.calls.length).toBe(1);
    expect(next.session.paper.history(false)).toBe(true);
    expect(next.root.getSnapshot().draftSource).toContain("Start.");
    expect(next.chapter.getSnapshot().draftSource).toBe("Body.");
  } finally {
    await clearHistory(key);
  }
});

it("publishes undo only after an explicit retry of a failed chapter save", async () => {
  const key = randomUUID();
  let attempts = 0;
  try {
    using f = open(key);
    f.transport.beforeWrite = (path) => {
      if (path === "chapter.tex" && ++attempts === 1) throw new Error("Save failed");
    };
    const other = f.registry.acquire(f.chapter.target, null)!;
    try {
      editBoth(f);
      f.close();
      await expect.poll(() => !!other.getSnapshot().error).toBe(true);
      await expect.poll(() => f.root.getSnapshot().baselineSource).toContain("Changed.");
      expect(other.getSnapshot().baselineSource).toBe("Body.");
      expect(await cacheHistory(key)).toBeUndefined();
      expect(attempts).toBe(1);
      expect(await other.retry()).toBe(true);
      await expect
        .poll(() => cacheHistory(key))
        .toMatchObject({
          project: { undo: [[expect.anything(), expect.anything()]] },
        });
      expect(attempts).toBe(2);
    } finally {
      other.release();
    }
    using next = open(key, ...saved(f));
    await expect.poll(() => next.restored.mock.calls.length).toBe(1);
    expect(next.session.paper.history(false)).toBe(true);
    expect(next.root.getSnapshot().draftSource).toContain("Start.");
    expect(next.chapter.getSnapshot().draftSource).toBe("Body.");
  } finally {
    await clearHistory(key);
  }
});

it("keeps undo for a new include when the editor closes before the include is saved", async () => {
  const key = randomUUID();
  const initial = "\\documentclass{article}\n\\begin{document}\nStart.\n\\end{document}\n% notes\n";
  const include = "\n\n\\input{chapter}";
  try {
    using f = open(key, initial);
    type(f, "Start.!");
    const typed = f.session.current();
    const start = typed.source.indexOf("Start.!") + "Start.!".length;
    const patch = {
      start,
      end: start,
      expected: "",
      replacement: include,
      insertionAffinity: "before" as const,
    };
    void f.root.flushNow();
    expect(f.session.editSource({ source: typed.source, patches: [patch] }, typed)).toBe(true);
    f.track();
    f.close();
    await expect
      .poll(() => cacheHistory(key))
      .toMatchObject({
        project: {
          files: [{ path: "chapter.tex" }, { path: "main.tex" }],
          undo: [expect.anything(), expect.anything()],
        },
      });
    using next = open(key, ...saved(f));
    await expect.poll(() => next.restored.mock.calls.length).toBe(1);
    expect(next.session.paper.history(false)).toBe(true);
    expect(next.root.getSnapshot().draftSource).toBe(initial.replace("Start.", "Start.!"));
  } finally {
    await clearHistory(key);
  }
});

it.each(["the same", "a new"])(
  "returns undo to an editor reopened in %s surface while the save is running",
  async (surface) => {
    const key = randomUUID();
    try {
      using f = open(key);
      const before = f.root.getSnapshot().draftSource;
      type(f, "Start.!");
      void f.root.flushNow();
      expect(f.root.getSnapshot().inFlight).toBe(true);
      f.untrack();
      const identity = f.identity();
      const history = surface === "the same" ? f.history : new SourceSessionHistory(f.root);
      const current = f.read().editorSnapshot;
      const session = createInkSession(
        compileScientex(current.source, 0, current.setupSource),
        current,
        { write: f.write, read: f.read, reveal: () => {}, history, identity },
      );
      history.setHistoryOwner(identity);
      history.registerHistory(session.paper.history);
      const restored = vi.fn();
      const stop = trackProjectHistory(
        key,
        session,
        history,
        identity,
        [f.root, f.chapter],
        f.read,
        restored,
      )!;
      await Promise.resolve();
      expect(restored).toHaveBeenCalledOnce();
      expect(f.root.getSnapshot().inFlight).toBe(true);
      // A newer edit extends the returned history rather than replacing it.
      const { paper } = session;
      expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 8 }, "Start.!?")).toBe(
        true,
      );
      stop();
      expect(await f.root.flushNow()).toBe(true);
      await expect.poll(async () => !!(await cacheHistory(key))).toBe(true);
      using next = open(key, ...saved(f));
      await expect.poll(() => next.restored.mock.calls.length).toBe(1);
      expect(next.session.paper.history(false)).toBe(true);
      expect(next.session.paper.history(false)).toBe(true);
      expect(next.root.getSnapshot().draftSource).toBe(before);
    } finally {
      await clearHistory(key);
    }
  },
);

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

it.each(["equation", "result"] as const)(
  "reopens a chapter %s edit as one physical undo step",
  async (kind) => {
    const key = randomUUID();
    const main = [
      "\\documentclass{book}",
      "\\newtheorem{claim}{Claim}[chapter]",
      "\\begin{document}",
      "\\chapter{One}",
      "See \\ref{old}, \\ref{new}, \\ref{proof}.",
      "\\input{chapter}",
      "\\end{document}",
    ].join("\r\n\r\n");
    const equation = "\\begin{equation}x\\label{old}\\end{equation}";
    const chapter = [
      "\\begin{claim}Statement.\\label{proof}\\end{claim}",
      equation,
      "\\begin{table}\\caption{Patients}\\begin{tabular}{ll}Drug & 41 \\\\\\end{tabular}\\end{table}",
      "% keep this end",
    ].join("\n\n");
    const declaration = "\\newcommand{\\resultFitHr}{0.72}";
    const replacement = equation.replace("x\\label{old}", "y\\label{new}");
    const desired =
      kind === "result"
        ? [
            main.replace("\\begin{document}", declaration + "\r\n\\begin{document}"),
            chapter.replace("41", "41 \\resultFitHr{}"),
          ]
        : [main, chapter.replace(equation, replacement)];
    const drafts = (f: Opened) =>
      [f.root, f.chapter].map((lease) => lease.getSnapshot().draftSource);
    const reading = ({ session }: Opened) => ({
      labels: session.labels(),
      views: Array.from({ length: session.paper.length }, (_, i) => session.paper.block(i).tree),
    });
    try {
      using f = open(key, main, chapter);
      const original = reading(f);
      const { session } = f;
      const { paper } = session;
      const blocks = Array.from({ length: paper.length }, (_, i) => paper.block(i));
      if (kind === "equation") {
        const index = blocks.findIndex((_, i) => session.blockSource(i)?.source === equation);
        expect(session.editBlockSource(index, replacement, session.current())).toBe(true);
        expect(session.labels()).toContainEqual(
          expect.objectContaining({ key: "new", number: "1.1" }),
        );
      } else {
        const block = blocks.findIndex((b) => b.fields.some((field) => field.text.includes("41")));
        const field = blocks[block]!.fields.findIndex((f) => f.text.includes("41"));
        const caret = blocks[block]!.fields[field]!.text.indexOf("41") + 2;
        expect(
          session.insertSource(
            { point: { block, field, caret }, end: caret },
            { name: "resultFitHr", display: false, packages: [], preamble: declaration },
            session.current(),
          ),
        ).toBe(true);
      }
      expect(drafts(f)).toEqual(desired);
      if (kind === "result") {
        // A subsequent correction in the same cell is a distinct undo step.
        const before = session.current();
        const at = before.source.indexOf("41 \\resultFitHr");
        const correction = latexOwnedSourcePatch(before.source, at, at + 2, "42")!;
        expect(session.editSource({ source: before.source, patches: [correction] }, before)).toBe(
          true,
        );
        expect(drafts(f)).toEqual([desired[0], desired[1]!.replace("41", "42")]);
        expect(paper.history(false)).toBe(true);
        expect(drafts(f)).toEqual(desired);
      }
      const edited = reading(f);
      f.track();
      f.close();
      await expect
        .poll(() => cacheHistory(key))
        .toMatchObject({
          project: {
            undo: [expect.anything()],
            redo: kind === "result" ? [expect.anything()] : [],
          },
        });
      using fresh = open(key, ...saved(f));
      await expect.poll(() => fresh.restored.mock.calls.length).toBe(1);
      expect(reading(fresh)).toEqual(edited);
      expect(fresh.session.paper.history(false)).toBe(true);
      expect(drafts(fresh)).toEqual([main, chapter]);
      expect(reading(fresh)).toEqual(original);
      expect(fresh.session.paper.history(true)).toBe(true);
      expect(drafts(fresh)).toEqual(desired);
      expect(reading(fresh)).toEqual(edited);
      if (kind === "result") {
        expect(fresh.session.paper.history(true)).toBe(true);
        expect(drafts(fresh)).toEqual([desired[0], desired[1]!.replace("41", "42")]);
      }
    } finally {
      await clearHistory(key);
    }
  },
);
