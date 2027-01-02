import { compileScientex, createScientexSession } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";
import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { multiOwnerFixture } from "../inkMultiOwnerFixture";
import { rangeFixture } from "../scientTeXRangeFixture";
import { SourceSessionHistory } from "../sourceSessionHistory";
import { createInkSession } from "./inkDocument";
import { advanceInkHistory } from "./inkSavedHistory";
import { advanceProjectHistory } from "./inkProjectHistory";

type Paper = ReturnType<typeof createScientexSession>["paper"];
type Field = { block: number; field: number };

function open(body: string, declarations = "") {
  const { doc, read, write } = rangeFixture(body, declarations);
  return createInkSession(doc, read().editorSnapshot, { read, write, reveal: () => {} });
}
function fieldWith(paper: Paper, text: string): Field {
  for (let block = 0; block < paper.length; block++) {
    const field = paper.block(block).fields.findIndex((f) => f.text.includes(text));
    if (field >= 0) return { block, field };
  }
  throw new Error("No field contains " + text);
}
const textOf = (paper: Paper, at: Field) => paper.block(at.block).fields[at.field]!.text;
/** One accepted write per character, the way the editor sends them. */
function type(paper: Paper, at: Field, caret: number, typed: string, group: object = {}) {
  for (const char of typed) {
    const text = textOf(paper, at);
    const next = caret + char.length;
    expect(
      paper.replace(
        paper.revision,
        { ...at, caret: next },
        text.slice(0, caret) + char + text.slice(caret),
        group,
      ),
    ).toBe(true);
    caret = next;
  }
  return caret;
}
function undoCount(paper: Paper) {
  let count = 0;
  while (paper.history(false)) count++;
  return count;
}

const list = (item: string) => `\\begin{itemize}\n\\item ${item}\n\\item Second\n\\end{itemize}`;
const table = (cell: string) =>
  `\\begin{table}\n\\caption{Results}\n\\begin{tabular}{ll}\n${cell} & B \\\\\nC & $x$\n\\end{tabular}\n\\end{table}`;

describe("one typed run is one undo step", () => {
  it.each([
    ["paragraph", "Alpha beta end $x$."],
    ["list item", list("Alpha beta end \\emph{x}.")],
    [
      "nested item",
      "\\begin{itemize}\n\\item One\n\\begin{enumerate}\n\\item Alpha beta end\n\\end{enumerate}\n\\end{itemize}",
    ],
    ["heading", "\\section{Alpha beta end}\\label{s}\n\nSee \\ref{s}."],
    ["table cell", table("Alpha beta end")],
    ["caption", table("A").replace("Results", "Alpha beta end")],
    ["footnote", "Text\\footnote{Alpha beta end} more."],
    ["theorem", "\\begin{theorem}\nAlpha beta end $x$\n\\end{theorem}"],
    ["abstract", "\\begin{abstract}\nAlpha beta end\n\\end{abstract}"],
    ["verbatim", "\\begin{verbatim}\nAlpha beta end\n\\end{verbatim}"],
    ["macro argument", "\\entry{Alpha beta end}{Two}\n\nText."],
  ])("in a %s", (_, body) => {
    const session = open(
      body,
      "\\newtheorem{theorem}{Theorem}\n\\newcommand{\\entry}[2]{\\paragraph{Topic #1.}A #2 result.}\n",
    );
    const { paper } = session;
    const at = fieldWith(paper, "Alpha beta end");
    const original = session.current().source;
    const start = original.indexOf("Alpha beta end") + 5;
    // The first and last characters match the text after the caret. A diff alone would
    // place them one character late.
    const typed = " in שלום a ";
    const deltas: number[] = [];
    paper.subscribe(() => deltas.push(session.historyDelta()!.start));
    type(paper, at, 5, typed);
    const edited = original.replace("Alpha beta end", `Alpha${typed} beta end`);
    expect(session.current().source).toBe(edited);
    expect(deltas).toEqual(Array.from(typed, (_char, i) => start + i));
    const fresh = createScientexSession(edited).paper;
    expect(paper.block(at.block)).toEqual(fresh.block(at.block));
    expect(paper.history(false)).toBe(true);
    expect(session.current().source).toBe(original);
    expect(paper.canUndo).toBe(false);
    expect(paper.history(true)).toBe(true);
    expect(session.current().source).toBe(edited);
    expect(paper.canRedo).toBe(false);
  });

  it.each([
    ["\\begin{proof}Word\\end{proof}", "Word", 0, "[1] "],
    ["\\begin{tabular}{cc}A&B\\\\ Word&C\\end{tabular}", "Word", 0, "[1] "],
    ["\\begin{minipage}{5cm}Before\\\\ Word\\end{minipage}", " Word", 1, "*x"],
    ["Text\\footnote{Before\\\\ Word}", " Word", 1, "[1] "],
    [table("A").replace("Results", "Before\\\\ Word"), " Word", 1, "[1] "],
  ] as const)(
    "keeps the first guarded character with the rest of the typing in %s",
    (body, word, start, typed) => {
      const session = open(body);
      const { paper } = session;
      const original = session.current().source;
      const at = fieldWith(paper, word);
      type(paper, at, start, typed);
      const edited = session.current().source;
      expect(createScientexSession(edited).paper.block(at.block)).toEqual(paper.block(at.block));
      expect(textOf(paper, at)).toBe(word.replace("Word", typed + "Word"));
      expect(paper.history(false)).toBe(true);
      expect(session.current().source).toBe(original);
      expect(paper.history(true)).toBe(true);
      expect(session.current().source).toBe(edited);
    },
  );

  it("keeps the text a typed character replaced in the same step", () => {
    const session = open(table("say hello now"));
    const { paper } = session;
    const original = session.current().source;
    const at = fieldWith(paper, "say hello now");
    const group = {};
    // The replacement ends in the letter it replaced.
    expect(paper.replace(paper.revision, { ...at, caret: 5 }, "say o now", group)).toBe(true);
    type(paper, at, 5, "k then", group);
    expect(session.current().source).toContain("say ok then now");
    expect(paper.history(false)).toBe(true);
    expect(session.current().source).toBe(original);
  });

  it.each([
    table("say hello now"),
    list("say hello now"),
    "\\section{say hello now}",
    "say hello now",
  ])("keeps typing over a selected word with its continuation in %s", (body) => {
    const session = open(body);
    const { paper } = session;
    const original = session.current().source;
    const at = fieldWith(paper, "say hello now");
    const group = {};
    expect(
      paper.replaceSelection!(
        paper.revision,
        { ...at, caret: 4 },
        { ...at, caret: 9 },
        "o",
        undefined,
        group,
      ),
    ).toBe(true);
    type(paper, at, 5, "k then", group);
    const changed = original.replace("say hello now", "say ok then now");
    expect(session.current().source).toBe(changed);
    expect(paper.history(false)).toBe(true);
    expect(session.current().source).toBe(original);
    expect(paper.history(true)).toBe(true);
    expect(session.current().source).toBe(changed);
  });
});

describe("separate edits stay separate", () => {
  it.each([
    ["cells", table("Alpha"), "Alpha", "B"],
    ["list items", list("Alpha"), "Alpha", "Second"],
    ["a caption and a cell", table("Alpha"), "Results", "Alpha"],
  ])("between %s", (_, body, first, second) => {
    const session = open(body);
    const { paper } = session;
    const group = {};
    type(paper, fieldWith(paper, first), 0, "ab", group);
    const middle = session.current().source;
    // The caret offset and the group match. Only the field differs.
    const other = fieldWith(paper, second);
    type(paper, other, 0, "cd", group);
    expect(paper.history(false)).toBe(true);
    expect(session.current().source).toBe(middle);
    expect(undoCount(paper)).toBe(1);
  });

  it("after the caret moved, a deletion, a source edit, an undo and a new group", () => {
    const session = open(list("Alpha"));
    const { paper } = session;
    const at = fieldWith(paper, "Alpha");
    const group = {};
    const states = [session.current().source];
    const step = (change: () => void) => {
      change();
      states.push(session.current().source);
    };
    step(() => type(paper, at, 5, "bc", group));
    step(() => type(paper, at, 0, "de", group));
    step(() => expect(paper.replace(paper.revision, { ...at, caret: 1 }, "dAlphabc")).toBe(true));
    step(() => type(paper, at, 1, "fg", group));
    step(() => {
      const value = paper.blockIdentity!(at.block).replace("Second", "Third");
      expect(session.editBlockSource(at.block, value, session.current())).toBe(true);
    });
    step(() => type(paper, at, 3, "hi", group));
    step(() => type(paper, at, 5, "jk"));
    expect(new Set(states).size).toBe(states.length);
    for (const state of states.toReversed().slice(1)) {
      expect(paper.history(false)).toBe(true);
      expect(session.current().source).toBe(state);
    }
    expect(paper.canUndo).toBe(false);
    expect(paper.history(true)).toBe(true);
    type(paper, at, 7, "z", group);
    expect(paper.history(false)).toBe(true);
    expect(session.current().source).toBe(states[1]);
  });

  it("keeps an adjacent Source edit apart from the typing on both sides of it", () => {
    const f = rangeFixture(list("Alpha"));
    const identity = { documentId: "paper.tex", path: "paper.tex" };
    const lease = {
      documentId: identity.documentId,
      target: { relativePath: identity.path },
      getSnapshot: () => ({ draftSource: f.read().document.source, editVersion: f.writes.length }),
      getPendingInput: () => null,
    } as unknown as MarkdownPersistenceLease;
    const history = new SourceSessionHistory(lease);
    const session = createInkSession(f.doc, f.read().editorSnapshot, {
      read: f.read,
      write: f.write,
      reveal: () => {},
      history,
      identity: { ...identity, editVersion: 0 },
    });
    const { paper } = session;
    history.registerHistory(paper.history);
    const at = fieldWith(paper, "Alpha");
    const group = {};
    type(paper, at, 5, "ab", group);
    const typed = lease.getSnapshot();
    const end = typed.draftSource.indexOf("Alphaab") + 7;
    f.editSource(end, end, "c");
    history.accepted(lease, typed, f.read().document.source);
    expect(
      session.adopt(
        f.read().editorSnapshot,
        { ...identity, editVersion: 2 },
        { ...identity, editVersion: 3 },
      ),
    ).toBe(true);
    type(paper, at, 8, "de", group);
    for (const text of ["Alphaabc", "Alphaab", "Alpha"]) {
      expect(paper.history(false)).toBe(true);
      expect(f.read().document.source).toBe(f.initial.replace("Alpha", text));
    }
    expect(paper.canUndo).toBe(false);
  });

  it("leaves formulas one step per key", () => {
    const session = open("\\[ab\\]");
    const { paper } = session;
    type(paper, fieldWith(paper, "ab"), 2, "cd");
    expect(undoCount(paper)).toBe(2);
  });
});

describe("across project files", () => {
  function project(chapter: string, root?: string) {
    const fixture = multiOwnerFixture(root, chapter);
    const old = fixture.read().editorSnapshot;
    const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
      read: fixture.read,
      write: fixture.write,
      reveal: () => {},
    });
    const single = { undo: [], redo: [] };
    const saved = { undo: [], redo: [] };
    session.paper.subscribe(() => {
      const delta = session.historyDelta()!;
      const prefix = session.mergedTypingPrefix();
      const action = session.historyChange();
      advanceInkHistory(single, action, delta, prefix);
      advanceProjectHistory(saved, action, [{ ...delta, path: "chapter.tex" }], prefix);
    });
    return { fixture, session, paper: session.paper, single, saved };
  }
  const wrapped =
    "\\documentclass{article}\r\n\\begin{document}\r\nStart.\r\n\r\n\\begin{itemize}\r\n\\input{chapter}\r\n\\end{itemize}\r\n\\end{document}";

  it.each([
    ["a list", list("Alpha beta\nnext line"), undefined],
    ["a table", table("Alpha beta"), undefined],
    ["a heading", "\\section{Alpha beta}\n\nText.\n", undefined],
    ["a note", "Text\\footnote{Alpha beta} more.\n", undefined],
    ["items of a list the parent opens", "\\item Alpha beta\n\\item Second\n", wrapped],
  ])("undoes and redoes typing in %s in its own file", (_, body, root) => {
    for (const chapter of [body, body.replaceAll("\n", "\r\n")]) {
      const { fixture, paper, single, saved } = project(chapter, root);
      using f = fixture;
      const main = f.root.getSnapshot().draftSource;
      const typed = " in אב";
      const edited = chapter.replace("Alpha", "Alpha" + typed);
      const at = fieldWith(paper, "Alpha beta");
      const label = textOf(paper, at).indexOf("Alpha") + 5;
      type(paper, at, label, typed);
      expect(f.chapter.getSnapshot().draftSource).toBe(edited);
      expect(single.undo).toMatchObject([{ removed: "", inserted: typed }]);
      expect(saved.undo).toMatchObject([[{ removed: "", inserted: typed }]]);
      for (const [redo, expected] of [
        [false, chapter],
        [true, edited],
        [false, chapter],
      ] as const) {
        expect(paper.history(redo)).toBe(true);
        expect(f.chapter.getSnapshot().draftSource).toBe(expected);
        expect(f.root.getSnapshot().draftSource).toBe(main);
      }
      expect(paper.canUndo).toBe(false);
    }
  });

  it("never joins typing in two files that meet on the page", () => {
    const { fixture, paper } = project("Body.");
    using f = fixture;
    const main = f.root.getSnapshot().draftSource;
    const group = {};
    type(paper, fieldWith(paper, "Start."), 0, "ab", group);
    type(paper, fieldWith(paper, "Body."), 0, "cd", group);
    expect(f.chapter.getSnapshot().draftSource).toBe("cdBody.");
    expect(paper.history(false)).toBe(true);
    expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
    expect(f.root.getSnapshot().draftSource).toBe(main.replace("Start.", "abStart."));
    expect(paper.history(false)).toBe(true);
    expect(f.root.getSnapshot().draftSource).toBe(main);
  });
});
