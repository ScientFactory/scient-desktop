import { savedProjectHistory } from "./scientTeX/inkProjectHistory";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it } from "vite-plus/test";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { planVisualProjectEdit } from "./latexProjectVisual";
import {
  invertLatexSourcePatches,
  latexOwnedSourcePatch,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";
import { compileScientTeX } from "./latexVisualDocument";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import { SourceSessionHistory } from "./sourceSessionHistory";

const path = "paper.tex";
const gap = "\r\n\r\n";
const opaque = "\\begin{customunknown}\r\nkeep this\r\n\\end{customunknown}";
const table = "\\begin{tabular}{cc}\r\n$x$ & $\\frac{a}{b}$\\\\\r\n\\end{tabular}";
const macro =
  "\\newcommand{\\entry}[1]{\\paragraph{Topic #1.}\\begin{equation}x=#1\\end{equation}}\r\n";

function open(body: string, declarations = "") {
  const f = rangeFixture(body, declarations);
  const identity = () => ({ documentId: path, path, editVersion: f.writes.length });
  const lease = {
    documentId: path,
    target: { relativePath: path },
    getSnapshot: () => ({ draftSource: f.read().document.source, editVersion: f.writes.length }),
    getPendingInput: () => null,
  } as unknown as MarkdownPersistenceLease;
  const history = new SourceSessionHistory(lease);
  let blocked = false;
  // A project returns physical inverses. Undoing a deletion cannot rely on
  // remapping its former range once the text is gone.
  function write({
    snapshot,
    edit,
    expectedTarget,
  }: LatexVisualEditRequest): LatexVisualEditOutcome {
    const live = f.read();
    if (blocked || live.editorSnapshot !== snapshot)
      return { accepted: false, reason: "Unavailable owner" };
    const plan = planVisualProjectEdit(live.document, edit, live.files, path, expectedTarget);
    const file = plan.edits.get(path);
    if (!file) return { accepted: false, reason: plan.error ?? "Missing edit" };
    const before = live.files.get(path)!.contents;
    const source = applyDocumentSourcePatches(before, file.patches);
    const patches = invertLatexSourcePatches(before, file.patches);
    f.editSource(0, before.length, source);
    return {
      accepted: true,
      snapshot: f.read().editorSnapshot,
      inverseEdit: {
        source,
        patches: [],
        physical: [{ path, documentId: file.documentId, source, patches }],
      },
    };
  }
  const owner = { read: f.read, write, reveal: () => {} };
  function mount() {
    const { editorSnapshot } = f.read();
    const session = createInkSession(
      compileScientTeX(editorSnapshot.source, 0, editorSnapshot.setupSource),
      editorSnapshot,
      { ...owner, history, identity: identity() },
    );
    history.registerHistory(session.paper.history);
    return session;
  }
  const session = mount();
  function edit(original: string, replacement: string) {
    const snapshot = session.current();
    const { source } = snapshot;
    const start = source.indexOf(original);
    expect(start).toBeGreaterThanOrEqual(0);
    const patch = latexOwnedSourcePatch(source, start, start + original.length, replacement)!;
    return session.editSource({ source, patches: [patch] }, snapshot);
  }
  // Check the running projection against a fresh compile. Correct file text
  // alone misses stale fields and broken offsets after a change in block count.
  function check(expected: string) {
    expect(f.read().files.get(path)!.contents).toBe(expected);
    expect(session.current()).toBe(f.read().editorSnapshot);
    expect(session.valid()).toBe(true);
    const fresh = createInkSession(
      compileScientTeX(expected, 0, session.current().setupSource),
      session.current(),
      owner,
    );
    const inspect = (live: typeof session) =>
      Array.from({ length: live.paper.length }, (_, i) => ({
        range: live.blockSource(i),
        fields: live.paper.block(i).fields.map((field) => field.text),
        heading: live.paper.block(i).heading,
        statement: live.paper.block(i).statement?.label,
        separated: !!live.paper.block(i).paragraphBreak,
        generated: live.paper.block(i).generatedInvocation,
      }));
    expect(inspect(session)).toEqual(inspect(fresh));
  }
  return {
    ...f,
    session,
    history,
    lease,
    identity,
    project: () => ({
      ...identity(),
      files: [{ ...identity(), contents: f.read().files.get(path)!.contents }],
    }),
    mount,
    check,
    edit,
    blockWrites(value: boolean) {
      blocked = value;
    },
  };
}

it.each([
  ["protected environment", opaque, opaque.replace("keep this", "changed")],
  ["type change", opaque, "\\section{Results}"],
  ["table and matrix", table, "\\[\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}\\]"],
  [
    "list and equation",
    "\\begin{itemize}\\item One\\item Two\\end{itemize}",
    "\\begin{equation}x=y\\end{equation}",
  ],
  ["figure", "\\begin{figure}\\includegraphics{one}\\end{figure}", "Caption only."],
  ["proof", "\\begin{proof}Done.\\end{proof}", "\\begin{proof}Done.\\[x=1\\]\\end{proof}"],
  [
    "code listing",
    "\\begin{lstlisting}\r\nx=1\r\n\\end{lstlisting}",
    "\\begin{verbatim}\r\nx=2\r\n\\end{verbatim}",
  ],
  ["bibliography", "\\begin{thebibliography}{9}\\bibitem{one} Author.\\end{thebibliography}", ""],
  ["page break", "\\newpage", ""],
  ["split", "One paragraph.", ["One.", table, "Three."].join(gap)],
  ["join", ["First.", opaque, "Last."].join(gap), "Joined."],
  ["insert before first", "Front.", [opaque, "Front."].join(gap)],
  ["delete first", table, ""],
] as const)(
  "round trips a %s as one history step, preserving gaps and the tail",
  (_, before, after) => {
    const f = open(before + gap + "% untouched\r\nTail.");
    const edited = f.initial.replace(before, () => after);
    expect(f.edit(before, after)).toBe(true);
    f.check(edited);
    expect(f.history.replay(false)).toBe(true);
    f.check(f.initial);
    expect(f.session.paper.history(false)).toBe(false);
    expect(f.session.paper.history(true)).toBe(true);
    f.check(edited);
    expect(f.history.replay(true)).toBe(false);
    expect(f.writes).toHaveLength(3);
  },
);

it("replays a root declaration and a new block together under the correct macro setup", () => {
  const f = open("Body.");
  const { source } = f.session.current();
  const preamble = source.indexOf("\\begin{document}");
  const body = source.indexOf("Body.");
  const invocation = "\\entry{A}";
  const change = {
    source,
    root: { source, patches: [latexOwnedSourcePatch(source, preamble, preamble, macro)!] },
    patches: [latexOwnedSourcePatch(source, body, body + 5, invocation)!],
  };
  const changed = source
    .replace("\\begin{document}", macro + "\\begin{document}")
    .replace("Body.", invocation);
  expect(f.session.editSource(change, f.session.current())).toBe(true);
  f.check(changed);
  expect(f.session.paper.block(1).generatedInvocation).toBe(true);
  expect(f.session.paper.history(false)).toBe(true);
  f.check(source);
  expect(f.session.paper.history(true)).toBe(true);
  f.check(changed);
  expect(f.writes).toHaveLength(3);
});

it("deletes the final block, types in the empty document and replays both changes", () => {
  const f = open(opaque);
  const empty = f.initial.replace(opaque, "");
  expect(f.edit(opaque, "")).toBe(true);
  f.check(empty);
  const { paper } = f.session;
  expect(paper.length).toBe(1);
  expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 3 }, "New")).toBe(true);
  const typed = f.read().document.source;
  expect(typed).toContain("New");
  expect(paper.history(false)).toBe(true);
  f.check(empty);
  expect(paper.history(false)).toBe(true);
  f.check(f.initial);
  expect(paper.history(true)).toBe(true);
  expect(paper.history(true)).toBe(true);
  f.check(typed);
});

it("keeps ordinary edits on both sides of a structural replacement undoable in order", () => {
  const f = open(["Start", opaque, "End"].join(gap));
  const { paper } = f.session;
  const one = f.initial.replace("Start", "Start!");
  const two = one.replace(opaque, "Middle." + gap + table);
  const three = two.replace("End", "End!");
  expect(paper.replace(0, { block: 0, field: 0, caret: 6 }, "Start!")).toBe(true);
  expect(f.edit(opaque, "Middle." + gap + table)).toBe(true);
  expect(f.session.editBlockSource(3, "End!", f.session.current())).toBe(true);
  f.check(three);
  for (const expected of [two, one, f.initial]) {
    expect(paper.history(false)).toBe(true);
    f.check(expected);
  }
  for (const expected of [one, two, three]) {
    expect(f.history.replay(true)).toBe(true);
    f.check(expected);
  }
  expect(f.writes).toHaveLength(9);
});

it("restores a mixed line ending exactly before inserting deleted text at an older offset", () => {
  const f = rangeFixture("Alpha.\r\n\r\nBeta.\n\nGamma delta epsilon.\n\nLast.");
  const initial = f.initial.replaceAll("\r\n", "\n").replace("Alpha.\n\n", "Alpha.\r\n\r\n");
  f.editSource(0, f.initial.length, initial);
  const snap = f.read().editorSnapshot;
  const session = createInkSession(compileScientTeX(initial), snap, {
    read: f.read,
    reveal: () => {},
    write: f.write,
  });
  const p = session.paper;
  const at = { block: 2, field: 0, caret: 6 };
  expect(p.replaceSelection!(p.revision, at, { ...at, caret: 12 }, "")).toBe(true);
  const first = initial.replace("delta ", "");
  expect(session.current().source).toBe(first);
  expect(
    p.replaceSelection!(
      p.revision,
      { ...at, block: 0, caret: 3 },
      { ...at, block: 1, caret: 2 },
      "",
    ),
  ).toBe(true);
  const second = session.current().source;
  expect(second).not.toContain("\r");
  for (const [redo, expected] of [
    [false, first],
    [false, initial],
    [true, first],
    [true, second],
  ] as const) {
    expect(p.history(redo)).toBe(true);
    expect(session.current().source).toBe(expected);
  }
});

it("does not reuse old block IDs when undo restores a deletion after a source rebuild", () => {
  const f = open(["One", "Two", "Three"].map((t) => `\\section{${t}}`).join(gap) + gap + "End.");
  const { paper } = f.session;
  expect(paper.command!(0, { block: 1, field: 0, caret: 0 }, 0, { kind: "deleteBlock" })).toBe(
    true,
  );
  const removed = f.session.current().source;
  expect(f.edit("End.", "End." + gap + "More.")).toBe(true);
  expect(paper.history(false)).toBe(true);
  f.check(removed);
  expect(paper.history(false)).toBe(true);
  f.check(f.initial);
  expect(paper.history(true)).toBe(true);
  f.check(removed);
});

it("accepts a pending bibliography when the last keystroke has been published", () => {
  const f = open("Intro." + gap + "See \\cite{k}." + gap + "\\bibliography{refs}");
  const { paper } = f.session;
  let applied = false;
  const cancel = paper.subscribe(() => {
    cancel();
    applied = f.session.setBibliography({ records: [{ key: "k", label: "77", body: "Ref." }] });
  });
  expect(paper.replace(0, { block: 0, field: 0, caret: 1 }, "XIntro.")).toBe(true);
  expect(applied).toBe(true);
  expect(JSON.stringify(paper.block(1).tree)).toContain("77");
  expect(paper.history(false)).toBe(true);
  expect(f.session.current().source).toBe(f.initial);
});

function normalizingHost(before: string) {
  const f = rangeFixture("One." + gap + "Two.");
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    reveal: () => {},
    write(request) {
      const result = f.write(request);
      if (!result.accepted || f.writes.length !== 3) return result;
      const end = result.snapshot.source.indexOf(before);
      expect(end).toBeGreaterThanOrEqual(0);
      f.editSource(end, end, "\r\n");
      const snapshot = f.read().editorSnapshot;
      const { source } = snapshot;
      const inverse = latexOwnedSourcePatch(source, 0, source.length, request.snapshot.source)!;
      return { accepted: true, snapshot, inverseEdit: { source, patches: [inverse] } };
    },
  });
  return { session, p: session.paper, initial: f.initial };
}

it("refuses a saved insertion when the host shifts its offset during an earlier undo", () => {
  const { session, p, initial } = normalizingHost("ne.");
  expect(p.replace(0, { block: 0, field: 0, caret: 0 }, "ne.")).toBe(true);
  expect(p.replace(1, { block: 1, field: 0, caret: 1 }, "YTwo.")).toBe(true);
  const edited = session.current().source;
  expect(p.history(false)).toBe(true);
  expect(p.canUndo).toBe(false);
  expect(p.canUndo).toBe(false);
  expect(p.canRedo).toBe(true);
  expect(p.history(false)).toBe(false);
  expect(session.current().source).toBe(initial.replace("One.", "\r\nne."));
  expect(p.history(true)).toBe(true);
  expect(session.current().source).toBe(edited);
});

it("replays the earlier edit if the host normalizes the last paragraph break during undo", () => {
  const { session, p, initial } = normalizingHost("\\end{document}");
  expect(p.replace(0, { block: 0, field: 0, caret: 1 }, "XOne.")).toBe(true);
  expect(p.replace(1, { block: 1, field: 0, caret: 1 }, "YTwo.")).toBe(true);
  const edited = session.current().source;
  expect(p.history(false)).toBe(true);
  const normalized = initial.replace("Two.", "Two.\r\n");
  expect(session.current().source).toBe(normalized.replace("One.", "XOne."));
  expect(p.canUndo).toBe(true);
  expect(p.history(false)).toBe(true);
  expect(session.current().source).toBe(normalized);
  expect(p.canUndo).toBe(false);
  expect(p.history(true)).toBe(true);
  expect(p.history(true)).toBe(true);
  expect(session.current().source).toBe(edited);
});

it("replaces one generated invocation with multiple blocks without serializing its expansion", () => {
  const f = open("\\entry{A}" + gap + "Tail.", macro);
  expect(f.session.paper.block(1).generatedInvocation).toBe(true);
  expect(f.session.editInvocation(1, "\\entry{Long}", f.session.current())).toBe(true);
  const before = f.initial.replace("\\entry{A}", "\\entry{Long}");
  const replacement = ["\\entry{B}", "More.", "\\entry{C}"].join(gap);
  expect(f.edit("\\entry{Long}", replacement)).toBe(true);
  f.check(before.replace("\\entry{Long}", replacement));
  expect(f.history.replay(false)).toBe(true);
  f.check(before);
  expect(f.history.replay(false)).toBe(true);
  f.check(f.initial);
  expect(f.history.replay(true)).toBe(true);
  expect(f.history.replay(true)).toBe(true);
  f.check(before.replace("\\entry{Long}", replacement));
});

it("records a multi-patch edit atomically and preserves redo across a denied write", () => {
  const f = open(["Top", opaque, "Bottom"].join(gap));
  const source = f.initial;
  const patches = ["Top", "Bottom"].map((word) => {
    const at = source.indexOf(word);
    return latexOwnedSourcePatch(source, at, at + word.length, "\\section{" + word + "}")!;
  });
  const snapshot = f.session.current();
  expect(f.session.editSource({ source, patches }, snapshot)).toBe(true);
  const edited = applyDocumentSourcePatches(source, patches);
  f.check(edited);
  expect(f.session.editSource({ source, patches }, snapshot)).toBe(false);
  f.blockWrites(true);
  expect(f.history.replay(false)).toBe(false);
  f.check(edited);
  f.blockWrites(false);
  expect(f.history.replay(false)).toBe(true);
  f.check(source);
  f.blockWrites(true);
  expect(f.edit(opaque, "Denied")).toBe(false);
  expect(f.history.replay(true)).toBe(false);
  f.blockWrites(false);
  expect(f.history.replay(true)).toBe(true);
  f.check(edited);
  expect(f.history.replay(false)).toBe(true);
  expect(f.edit(opaque, "Accepted")).toBe(true);
  expect(f.history.replay(true)).toBe(false);
  f.check(source.replace(opaque, "Accepted"));
  expect(f.writes).toHaveLength(5);
});

it("adopts an edit of protected text without indexing discarded fields", () => {
  // An explicit direction mark has no editable slot. Comments alone are safe prose.
  const f = open("Body. \u200f");
  const { session, history } = f;
  expect(session.paper.block(0).fields).toHaveLength(0);
  const previous = f.identity();
  const old = f.lease.getSnapshot();
  const at = old.draftSource.indexOf("Body.");
  f.editSource(at, at + 5, "Bod.");
  history.accepted(f.lease, old, f.read().document.source);
  const next = f.read().editorSnapshot;
  expect(session.adopt(next, previous, f.identity())).toBe(false);
  expect(session.adoptSource(next, previous, f.identity())).toBe(true);
  expect(history.replay(false)).toBe(true);
  expect(session.current().source).toBe(old.draftSource);
});

it("adopts a verified multi-block Source edit once and retains the chain on remount", () => {
  const f = open(["Start", "A", "B"].join(gap));
  const { session, history } = f;
  expect(session.paper.replace(0, { block: 0, field: 0, caret: 6 }, "Start!")).toBe(true);
  const previous = f.identity();
  const old = f.lease.getSnapshot();
  const start = old.draftSource.indexOf("A" + gap + "B");
  f.editSource(start, start + ("A" + gap + "B").length, opaque);
  history.accepted(f.lease, old, f.read().document.source);
  const next = f.read().editorSnapshot;
  expect(session.adopt(next, previous, f.identity())).toBe(false);
  expect(
    session.adoptSource(
      next,
      previous,
      f.identity(),
      compileScientTeX(next.source, 0, next.setupSource),
    ),
  ).toBe(true);
  expect(f.writes).toHaveLength(2);
  session.retain(f.identity());
  history.registerHistory(null);
  const reopened = f.mount();
  expect(history.replay(false)).toBe(true);
  expect(reopened.current().source).toBe(old.draftSource);
  expect(history.replay(false)).toBe(true);
  expect(reopened.current().source).toBe(f.initial);
  expect(reopened.paper.history(true)).toBe(true);
  expect(reopened.paper.history(true)).toBe(true);
  expect(reopened.current().source).toBe(next.source);
  expect(f.writes).toHaveLength(6);
});

it("refuses unverified external edits and replay against a newer owner with identical bytes", () => {
  const f = open(opaque);
  expect(f.edit(opaque, "Body.")).toBe(true);
  const previous = f.identity();
  const at = f.read().document.source.indexOf("Body.");
  f.editSource(at, at + 5, "Else.");
  expect(f.session.adoptSource(f.read().editorSnapshot, previous, f.identity())).toBe(false);
  f.editSource(at, at + 5, "Body.");
  expect(f.history.replay(false)).toBe(false);
  expect(f.writes).toHaveLength(3);
  expect(f.read().document.source).toBe(f.initial.replace(opaque, "Body."));
});

it("restores undo and redo in their original order without reapplying saved changes", () => {
  const original = open("Start.");
  const middle = "One." + gap + table;
  const delta = (before: string, after: string) => {
    expect(original.edit(before, after)).toBe(true);
    const { undo, redo } = savedProjectHistory(original.session, [original.lease]);
    expect(redo).toEqual([]);
    return undo.at(-1)!;
  };
  const first = delta("Start.", opaque);
  const second = delta(opaque, middle);
  const third = delta(table, "\\section{Three}");
  const fourth = delta("One.", "Fourth.");
  const f = open(middle);
  const { session } = f;
  expect(session.restoreProjectHistory(f.project(), [first, second], [fourth, third])).toBe(true);
  expect(f.writes).toHaveLength(0);
  expect(session.paper.canUndo).toBe(true);
  expect(session.paper.canRedo).toBe(true);
  expect(session.restoreProjectHistory(f.project(), [first, second], [])).toBe(false);
  for (const body of [opaque, "Start."]) {
    expect(f.history.replay(false)).toBe(true);
    expect(session.paper.canRedo).toBe(true);
    f.check(f.initial.replace(middle, body));
  }
  expect(session.paper.history(false)).toBe(false);
  for (const body of [
    opaque,
    middle,
    "One." + gap + "\\section{Three}",
    "Fourth." + gap + "\\section{Three}",
  ]) {
    expect(session.paper.history(true)).toBe(true);
    expect(session.paper.canUndo).toBe(true);
    f.check(f.initial.replace(middle, body));
  }
  expect(session.paper.history(true)).toBe(false);
  expect(f.writes).toHaveLength(6);
});

it("rejects a damaged stored chain as a unit without hiding newer edits", () => {
  const f = open("Text \u{1F4D6}" + gap + "Tail.");
  const { session } = f;
  const start = f.initial.indexOf("Text");
  const valid = [{ path, start, removed: "Old", inserted: "Text" }];
  const stale = [{ path, start, removed: "Older", inserted: "Wrong" }];
  expect(session.restoreProjectHistory(f.project(), [stale, valid], [])).toBe(false);
  for (const offset of [
    f.initial.indexOf(gap) + 1,
    f.initial.indexOf("\u{1F4D6}") + 1,
    f.initial.length + 1,
  ]) {
    expect(
      session.restoreProjectHistory(
        f.project(),
        [valid],
        [[{ path, start: offset, removed: "", inserted: "x" }]],
      ),
    ).toBe(false);
  }
  expect(session.paper.canUndo).toBe(false);
  expect(session.paper.canRedo).toBe(false);
  expect(f.writes).toHaveLength(0);
  expect(f.edit("Tail.", opaque)).toBe(true);
  expect(session.restoreProjectHistory(f.project(), [valid], [])).toBe(false);
  expect(session.paper.history(false)).toBe(true);
  f.check(f.initial);
  expect(session.paper.history(false)).toBe(false);
});
