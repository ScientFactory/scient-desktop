import { createScientexSession } from "@scientfactory/scientex";
// oxlint-disable effecttsgo/node-builtin-import -- verify the saved bytes on a disposable chapter
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { assembleLatexProject } from "../latexProjectContext";
import { planVisualProjectEdit } from "../latexProjectVisual";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "../latexSourceEditPlan";
import { compileScientTeX } from "../latexVisualDocument";
import { expect, it } from "vite-plus/test";
import { rangeFixture } from "../scientTeXRangeFixture";
import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { SourceSessionHistory } from "../sourceSessionHistory";
import { createInkSession } from "./inkDocument";

function open(body: string) {
  const f = rangeFixture(body);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  return { ...f, ...session };
}
it("edits the second fraction, shifts following addresses, and round trips through the project writer", () => {
  const f = open("Twin $\\frac{1}{2}$ and $\\frac{1}{2}$.\r\n\r\nTail\r\n\r\n% retain");
  const { paper } = f;
  const hit = { block: 0, field: 8, caret: 2 };
  expect(paper.block(0).fields.map((v) => v.text)).toEqual([
    "Twin ",
    "",
    "1",
    "2",
    "",
    " and ",
    "",
    "1",
    "2",
    "",
    ".",
  ]);
  expect(JSON.stringify(paper.block(0))).not.toContain("frac{");
  expect(paper.replace(0, hit, "27")).toBe(true);
  expect(paper.replace(0, hit, "28")).toBe(false);
  expect(paper.replace(1, { block: 1, field: 0, caret: 5 }, "Tail!")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("{2}$.", "{27}$.").replace("Tail", "Tail!"));
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  expect(paper.history(true)).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("{2}$.", "{27}$."));
});
it("preserves cell ownership for repeated table values and embedded math", () => {
  const f = open(
    "\\begin{tabular}{lr}\r\nTwin & Twin \\\\\r\nTwin & $\\frac{1}{2}$ \\\\\r\n\\end{tabular}",
  );
  const { paper } = f;
  expect(paper.block(0).fields.map((v) => v.text)).toEqual([
    "Twin",
    "Twin",
    "Twin",
    "",
    "1",
    "2",
    "",
  ]);
  expect(paper.replace(0, { block: 0, field: 5, caret: 2 }, "27")).toBe(true);
  expect(paper.replace(1, { block: 0, field: 2, caret: 4 }, "Last")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("{2}", "{27}").replace("Twin & $", "Last & $"));
});
it("preserves the scope of compact script arguments during typing", () => {
  const f = open("$x^2$");
  expect(f.paper.replace(0, { block: 0, field: 1, caret: 2 }, "23")).toBe(true);
  expect(f.current().source).toContain("$x^{23}$");
  f.paper.history(false);
  expect(f.current().source).toContain("$x^2$");
});

it.each([
  ["\\frac12", "1", "x", "\\frac{x}2"],
  ["\\frac12", "2", "+", "\\frac1{+}"],
  ["\\sqrt2", "2", "t", "\\sqrt{t}"],
  ["\\sqrt 2", "2", "[", "\\sqrt {[}"],
  ["\\rlap/z", "/", "q", "\\rlap{q}z"],
  ["\\symbb2", "2", "k", "\\symbb{k}"],
  ["\\sqrt2", "2", "א", "\\sqrt{א}"],
  ["x^2", "2", "y", "x^y"],
] as const)(
  "keeps a replacement in its slot when editing %s with %s → %s",
  (math, old, text, next) => {
    const f = open("\\[" + math + "\\]");
    const field = f.paper.block(0).fields.findIndex((run) => run.text === old);
    expect(field).toBeGreaterThanOrEqual(0);
    expect(f.paper.replace(0, { block: 0, field, caret: text.length }, text)).toBe(true);
    expect(f.current().source).toBe(f.initial.replace(math, next));
    expect(f.paper.history(false)).toBe(true);
    expect(f.current().source).toBe(f.initial);
    expect(f.paper.history(true)).toBe(true);
    expect(f.current().source).toBe(f.initial.replace(math, next));
    expect(f.paper.history(false)).toBe(true);
    const start = { block: 0, field, caret: 0 };
    const end = { ...start, caret: old.length };
    expect(f.paper.paste!(f.paper.revision, start, end, { plain: text }, "field")).toBe(true);
    expect(f.current().source).toBe(f.initial.replace(math, next));
    expect(f.paper.history(false)).toBe(true);
    expect(f.current().source).toBe(f.initial);
  },
);

it("withholds unknown syntax and refuses structural or stale changes", () => {
  const f = open("Plain\r\n\r\n$\\unknown{x}$\r\n\r\n$x^2$");
  expect(f.paper.block(1).tree).toBeNull();
  expect(f.paper.replace(0, { block: 0, field: 0, caret: 2 }, "\\input{foo}")).toBe(false);
  expect(f.paper.replace(0, { block: 2, field: 1, caret: 2 }, "2}")).toBe(false);
  const other = createInkSession(f.doc, f.current(), {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  expect(other.paper.replace(0, { block: 0, field: 0, caret: 6 }, "Plain!")).toBe(true);
  expect(f.paper.replace(0, { block: 0, field: 0, caret: 6 }, "Plain?")).toBe(false);
  expect(f.writes).toHaveLength(1);
});

it.each([false, true])(
  "binds the chapter to a unique physical owner (repeated include %s)",
  async (repeated) => {
    const main = "main.tex",
      chapter = "chapter.tex";
    const include = "\\input{chapter}\r\n\r\n";
    const root =
      "\\documentclass{article}\r\n\\begin{document}\r\n" +
      include +
      (repeated ? include : "") +
      "End.\r\n\\end{document}\r\n";
    const original = "% retained\r\n\r\nTwin $\\frac{1}{2}$ and $\\frac{1}{2}$.\r\n";
    let version = 0;
    function assemble(body: string) {
      const files = new Map(
        [
          [main, root],
          [chapter, body],
        ].map(([path, contents]) => [
          path!,
          {
            contents: contents!,
            revision: "r",
            owner: { documentId: path!, editVersion: version },
            truncated: false,
          },
        ]),
      );
      const { document, context } = assembleLatexProject(main, files, {
        absent: { has: (path) => !files.has(path) },
      });
      return {
        document,
        files,
        editorSnapshot: createLatexEditorSourceSnapshot(document.source, root, context.setupSource),
      };
    }
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "scient-ink-"),
    );
    const chapterPath = NodePath.join(temp.path, chapter);
    const rootPath = NodePath.join(temp.path, main);
    await NodeFSP.writeFile(rootPath, root);
    await NodeFSP.writeFile(chapterPath, original);
    let project = assemble(await NodeFSP.readFile(chapterPath, "utf8"));
    const doc = compileScientTeX(project.document.source, 0, project.editorSnapshot.setupSource);
    const session = createInkSession(doc, project.editorSnapshot, {
      read: () => project,
      reveal: () => {},
      write: (request) => {
        const plan = planVisualProjectEdit(
          project.document,
          request.edit,
          project.files,
          main,
          request.expectedTarget,
        );
        if (plan.error) throw new Error(plan.error);
        expect([...plan.edits.keys()]).toEqual([chapter]);
        const edit = plan.edits.get(chapter)!;
        version++;
        const before = project.files.get(chapter)!.contents;
        project = assemble(applyDocumentSourcePatches(before, edit.patches));
        return {
          accepted: true,
          snapshot: project.editorSnapshot,
          inverseEdit: {
            source: project.document.source,
            patches: invertLatexSourcePatches(before, edit.patches),
          },
        };
      },
    });
    const i = doc.blocks.findIndex((b) => b.source.startsWith("Twin"));
    expect(i).toBeGreaterThanOrEqual(0);
    // The paragraph after this include belongs to a different physical file
    // (or a second occurrence). Even a whitespace-only boundary is off limits.
    expect(session.paper.transform!(0, { block: i, field: 10, caret: 1 }, 1, "joinNext")).toBe(
      false,
    );
    expect(version).toBe(0);
    expect(
      session.paper.replaceFields!(0, [
        { point: { block: i, field: 0, caret: 0 }, text: "Updated " },
        { point: { block: session.paper.length - 1, field: 0, caret: 0 }, text: "Last." },
      ]),
    ).toBe(false);
    expect(version).toBe(0);
    expect(session.paper.replace(0, { block: i, field: 8, caret: 2 }, "27")).toBe(!repeated);
    if (!repeated) {
      const saved = project.files.get(chapter)!.contents;
      expect(saved).toBe(original.replace("{2}$.", "{27}$."));
      await NodeFSP.writeFile(chapterPath, saved);
      const bytes = await NodeFSP.readFile(chapterPath, "utf8");
      expect(bytes).toBe(saved);
      expect(await NodeFSP.readFile(rootPath, "utf8")).toBe(root);
      const reopened = assemble(bytes);
      expect(compileScientTeX(reopened.document.source).blocks[i]!.source).toContain("{27}");
      expect(session.paper.history(false)).toBe(true);
    } else expect(version).toBe(0);
    expect(project.files.get(chapter)!.contents).toBe(original);
    expect(project.files.get(main)!.contents).toBe(root);
  },
);

it("keeps spaces between bursts and preserves physical lines when editing wrapped prose", () => {
  const f = open("Start\r\n\r\nA wrapped\r\nline with $\\frac{1}{2}$.");
  const { paper } = f;
  expect(paper.replace(0, { block: 0, field: 0, caret: 6 }, "Start ")).toBe(true);
  expect(paper.replace(1, { block: 0, field: 0, caret: 7 }, "Start x")).toBe(true);
  expect(paper.block(1).fields.map((v) => v.text)).toEqual([
    "A wrapped",
    "line with ",
    "",
    "1",
    "2",
    "",
    ".",
  ]);
  expect(paper.replace(2, { block: 1, field: 1, caret: 5 }, "lines with ")).toBe(true);
  expect(f.current().source).toBe(
    f.initial.replace("Start", "Start x").replace("line with", "lines with"),
  );
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("splits and joins a paragraph and routes later writes through undo and redo", () => {
  const f = open("FirstSecond\r\n\r\nTail");
  const p = f.paper;
  expect(p.transform!(0, { block: 0, field: 0, caret: 5 }, 5, "split")).toBe(true);
  expect(p.length).toBe(3);
  expect(p.replace(1, { block: 2, field: 0, caret: 5 }, "Tail!")).toBe(true);
  expect(f.current().source).toBe(
    f.initial.replace("FirstSecond", "First\r\n\r\nSecond").replace("Tail", "Tail!"),
  );
  expect(p.transform!(2, { block: 1, field: 0, caret: 0 }, 0, "joinPrevious")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("Tail", "Tail!"));
  for (let i = 0; i < 3; i++) expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  for (let i = 0; i < 3; i++) expect(p.history(true)).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("Tail", "Tail!"));
});
it("inserts a fraction on a selection and edits the new slot", () => {
  const f = open("Value 1 here.");
  const p = f.paper;
  expect(p.transform!(0, { block: 0, field: 0, caret: 6 }, 7, "fraction")).toBe(true);
  expect(p.block(0).fields.map((v) => v.text)).toEqual(["Value ", "", "1", "", "", " here."]);
  expect(p.replace(1, { block: 0, field: 3, caret: 1 }, "2")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("1", "$\\frac{1}{2}$"));
  expect(p.history(false)).toBe(true);
  expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});
it.each(["addRow", "addColumn", "deleteRow", "deleteColumn"] as const)(
  "edits a table structure and restores every byte for %s",
  (action) => {
    const f = open("\\begin{tabular}{lr}\r\nA & B \\\\\r\nC & D \\\\\r\n\\end{tabular}");
    const p = f.paper;
    expect(p.transform!(0, { block: 0, field: 0, caret: 0 }, 0, action)).toBe(true);
    expect(p.block(0).fields.length).toBe(action.startsWith("add") ? 6 : 2);
    expect(p.history(false)).toBe(true);
    expect(f.current().source).toBe(f.initial);
  },
);
it.each([
  "\\begin{tabular}{lll}\\multicolumn{2}{c}{Wide}&\\makecell{one\\\\two}\\\\A&B&North\\\\\\end{tabular}",
  "\\begin{longtable}{lr}\n\\caption{All sites}\\\\\nSite & Size\\\\\\endhead\nNorth & 12\\\\\n\\end{longtable}",
  "\\begin{table}\\caption{Names}\\begin{tabular}{lr}A & North\\\\\\end{tabular}\\end{table}",
])("edits only the physical cell in %s", (body) => {
  const f = open(body);
  const b = f.paper.block(0);
  expect(b.fields.map((v) => v.text)).toContain("North");
  const field = b.fields.findIndex((v) => v.text === "North");
  expect(f.paper.replace(0, { block: 0, field, caret: 5 }, "South")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("North", "South"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("splits and rejoins prose beside math and continues after a final formula", () => {
  const f = open("Start $x$ tailEnd");
  const p = f.paper;
  expect(p.transform!(0, { block: 0, field: 2, caret: 5 }, 5, "split")).toBe(true);
  expect(p.transform!(1, { block: 1, field: 0, caret: 0 }, 0, "joinPrevious")).toBe(true);
  expect(f.current().source).toBe(f.initial);
  expect(p.transform!(2, { block: 0, field: 2, caret: 5 }, 8, "root")).toBe(true);
  const last = p.block(0).fields.length - 1;
  expect(p.block(0).fields[last]!.text).toBe("");
  expect(p.replace(3, { block: 0, field: last, caret: 1 }, "!")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("End", "$\\sqrt{End}$!"));
});
it("merges and splits cells without disturbing following rows or history", () => {
  const f = open("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
  const p = f.paper,
    point = { block: 0, field: 0, caret: 0 };
  expect(p.transform!(0, point, 0, "mergeRight")).toBe(true);
  expect(p.block(0).table!.cells[0]![0]!.colSpan).toBe(2);
  expect(p.transform!(0, point, 0, "unmerge")).toBe(false);
  expect(p.transform!(1, point, 0, "unmerge")).toBe(true);
  expect(p.block(0).table!.cells[0]).toHaveLength(2);
  expect(p.history(false) && p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});
it("does not join across a comment or delete a row with protected content", () => {
  const f = open("Before\r\n\r\n% important\r\n\r\nAfter");
  expect(f.paper.transform!(0, { block: 0, field: 0, caret: 6 }, 6, "joinNext")).toBe(false);
  const t = open(
    "\\begin{tabular}{lll}\\multicolumn{2}{c}{Wide}&\\makecell{one\\\\two}\\\\A&B&North\\\\\\end{tabular}",
  );
  const p = t.paper;
  expect(p.transform!(0, { block: 0, field: 0, caret: 0 }, 0, "deleteRow")).toBe(false);
  expect(p.replace(0, { block: 0, field: 0, caret: 6 }, "Widest")).toBe(true);
  expect(t.current().source).toBe(t.initial.replace("Wide", "Widest"));
});

it("types into an empty paragraph created at the end and undoes it exactly", () => {
  const f = open("Body");
  const p = f.paper;
  expect(p.transform!(0, { block: 0, field: 0, caret: 4 }, 4, "split")).toBe(true);
  expect(p.replace(1, { block: 1, field: 0, caret: 1 }, "X")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("Body", "Body\r\n\r\nX"));
  expect(p.history(false) && p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("projects headings, references, styles, lists and figure captions without handing their syntax to Ink", () => {
  const f = open(
    "\\section[Short]{Title}\\label{sec:a}\r\n\r\nSee \\ref{sec:a} and \\textbf{bold}.\r\n\r\n\\begin{enumerate}\r\n\\item A\r\n\\item B $x$\r\n\\end{enumerate}\r\n\r\n\\begin{figure}\\includegraphics{secret-path.png}\\caption{Caption}\\end{figure}",
  );
  const p = f.paper;
  expect(p.block(0).heading?.number).toBe("1");
  expect(p.block(1).rich).toBe(true);
  expect(p.block(2).list).toBe("ordered");
  expect(p.block(3).figure).toBe(true);
  expect(f.eligible).toBe(true);
  expect(JSON.stringify(Array.from({ length: p.length }, (_, i) => p.block(i)))).not.toMatch(
    /sec:a|textbf|secret-path|enumerate|Short/u,
  );
  for (const [i, word] of ["Title", "bold", "A", "Caption"].entries()) {
    const field = p.block(i).fields.findIndex((v) => v.text === word);
    expect(p.replace(i, { block: i, field, caret: 1 }, "Q" + word)).toBe(true);
  }
  expect(f.current().source).toBe(
    f.initial
      .replace("Title", "QTitle")
      .replace("bold", "Qbold")
      .replace("item A", "item QA")
      .replace("Caption", "QCaption"),
  );
  for (let i = 0; i < 4; i++) expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});
it.each(["bold", "underline", "italic", "power", "subscript"] as const)(
  "formats the selected run using %s and restores it exactly",
  (action) => {
    const f = open("Use value here");
    expect(f.paper.transform!(0, { block: 0, field: 0, caret: 4 }, 9, action)).toBe(true);
    expect(f.paper.block(0).fields.map((v) => v.text)).toContain("value");
    expect(f.paper.history(false)).toBe(true);
    expect(f.current().source).toBe(f.initial);
  },
);
it("uses the table author to change alignment without touching the body", () => {
  const f = open("\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
  expect(f.paper.transform!(0, { block: 0, field: 0, caret: 0 }, 0, "alignRight")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("{ll}", "{rl}"));
});
it("declines an unsupported document as a whole", () => {
  expect(open("Good\r\n\r\n$\\unknown{z}$").eligible).toBe(false);
  expect(
    open("Good\r\n\r\n\\begin{tabular}{ll}A&\\makecell{one\\\\two}\\\\\\end{tabular}").eligible,
  ).toBe(false);
});

it("rejects stale, nonliteral and comment-crossing clipboard edits and preserves following addresses", () => {
  const f = open("Start\r\n\r\nEnd\r\n\r\n% untouched\r\n\r\nTail");
  const a = { block: 0, field: 0, caret: 1 },
    b = { ...a, block: 1 },
    c = { ...a, block: 2 },
    p = f.paper;
  expect(p.selection!(0, a, c)).toBe("tart\n\nEnd\n\nT");
  expect(p.clipboard!(0, a, c)?.markup).toBeUndefined();
  expect(p.replaceSelection!(0, a, c, "")).toBe(false);
  expect(f.current().source).toBe(f.initial);
  expect(p.replaceSelection!(0, a, b, "X\\input{file}")).toBe(false);
  expect(p.replaceSelection!(0, a, b, "a\nb\nc\nd")).toBe(true);
  expect(p.replaceSelection!(0, a, b, "stale")).toBe(false);
  expect(p.replace(1, { ...a, block: 4 }, "Tails")).toBe(true);
  expect(f.current().source).toBe(
    f.initial
      .replace("Start\r\n\r\nEnd", "Sa\r\n\r\nb\r\n\r\nc\r\n\r\ndnd")
      .replace("Tail", "Tails"),
  );
  expect(p.history(false) && p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it.each([
  ["Second", 0],
  ["$\\frac{1}{Second}$", 1],
  ["\\section{Second}", 0],
  ["\\begin{tabular}{ll}A&Second\\\\\\end{tabular}", 1],
] as const)(
  "resumes shared history for the same owner and consumes a Source edit once in %s",
  (body, field) => {
    const f = rangeFixture("First\r\n\r\n" + body);
    const identity = { documentId: "paper.tex", path: "paper.tex", editVersion: 0 };
    const lease = {
      documentId: identity.documentId,
      target: { relativePath: identity.path },
      getSnapshot: () => ({ draftSource: f.read().document.source, editVersion: f.writes.length }),
      getPendingInput: () => null,
    } as unknown as MarkdownPersistenceLease;
    const history = new SourceSessionHistory(lease);
    const create = (editVersion: number) =>
      createInkSession(compileScientTeX(f.read().document.source), f.read().editorSnapshot, {
        read: f.read,
        write: f.write,
        reveal: () => {},
        history,
        identity: { ...identity, editVersion },
      });
    const one = create(0);
    history.registerHistory(one.paper.history);
    expect(one.paper.replace(0, { block: 0, field: 0, caret: 6 }, "First!")).toBe(true);
    const prior = { ...identity, editVersion: 1 };
    one.retain(prior);
    history.registerHistory(null);
    expect(create(2).paper.history(false)).toBe(false);
    const two = create(1);
    history.registerHistory(two.paper.history);
    expect(history.replay(false)).toBe(true);
    expect(two.current().source).toBe(f.initial);
    expect(history.replay(true)).toBe(true);
    const old = lease.getSnapshot();
    const source = create(3);
    expect(source.paper.replace(0, { block: 1, field, caret: 7 }, "Second?")).toBe(true);
    history.accepted(lease, old, f.read().document.source);
    expect(
      two.adopt(
        f.read().editorSnapshot,
        { ...identity, editVersion: 3 },
        { ...identity, editVersion: 4 },
      ),
    ).toBe(true);
    expect(history.replay(false)).toBe(true);
    expect(two.current().source).toBe(f.initial.replace("First", "First!"));
    expect(history.replay(false)).toBe(true);
    expect(two.current().source).toBe(f.initial);
  },
);

it("shares a Source command deletion and its inverse across Visual and Source", () => {
  const f = rangeFixture(
    "First\r\n\r\n\\begin{longtable}{cc}\r\n$\\Prob{X_t=\\station{A}}$ & $\\Prob{X_t=\\station{B}}$\\\\\r\n\\end{longtable}",
    "\\usepackage{amsmath,amssymb,longtable,xcolor}\r\n" +
      "\\definecolor{ink}{HTML}{18405A}\r\n" +
      "\\newcommand{\\Prob}[1]{\\mathbb{P}\\!\\left(#1\\right)}\r\n" +
      "\\newcommand{\\station}[1]{\\textsf{\\textcolor{ink}{#1}}}\r\n",
  );
  const identity = { documentId: "paper.tex", path: "paper.tex", editVersion: 0 };
  const lease = {
    documentId: identity.documentId,
    target: { relativePath: identity.path },
    getSnapshot: () => ({ draftSource: f.read().document.source, editVersion: f.writes.length }),
    getPendingInput: () => null,
  } as unknown as MarkdownPersistenceLease;
  const history = new SourceSessionHistory(lease);
  const session = createInkSession(compileScientTeX(f.initial), f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
    history,
    identity,
  });
  history.registerHistory(session.paper.history);
  expect(session.paper.replace(0, { block: 0, field: 0, caret: 6 }, "First!")).toBe(true);
  const old = lease.getSnapshot();
  const at = old.draftSource.indexOf("\\Prob{X");
  f.editSource(at, at + "\\Prob".length, "");
  history.accepted(lease, old, f.read().document.source);
  expect(
    session.adopt(
      f.read().editorSnapshot,
      { ...identity, editVersion: 1 },
      { ...identity, editVersion: 2 },
    ),
  ).toBe(true);
  expect(f.writes).toHaveLength(2);
  const edited = old.draftSource.replace("\\Prob{X", "{X");
  expect(session.current().source).toBe(edited);
  expect(history.replay(false)).toBe(true);
  expect(f.read().document.source).toBe(old.draftSource);
  expect(session.paper.history(true)).toBe(true);
  expect(f.read().document.source).toBe(edited);
  expect(session.paper.history(false)).toBe(true);
  expect(history.replay(false)).toBe(true);
  expect(f.read().document.source).toBe(f.initial);
});

it("passes custom geometry and size through display values and declines multi-column layouts", () => {
  const setup = (options: string) => {
    const source =
      "\\documentclass[" +
      options +
      "]{article}\r\n\\usepackage[margin=1in]{geometry}\r\n\\begin{document}\r\nBody\r\n\\end{document}";
    return createInkSession(
      compileScientTeX(source),
      createLatexEditorSourceSnapshot(source, source, source),
      {
        reveal() {},
        write() {
          throw new Error("unexpected write");
        },
      },
    );
  };
  const custom = setup("12pt,a4paper");
  expect(custom.eligible).toBe(true);
  expect(custom.paper.page?.size).toBe(25);
  expect(custom.paper.page?.width).toBeGreaterThan(590);
  expect(custom.paper.page?.height).toBeGreaterThan(900);
  expect(setup("12pt,twocolumn").eligible).toBe(false);
});

it("makes only the title editable among the lines its declarations print", () => {
  function title(preamble: string) {
    const source =
      "\\documentclass{article}\n" +
      preamble +
      "\n\\begin{document}\n\\maketitle\n\nWrite here.\n\\end{document}";
    return createInkSession(
      compileScientTeX(source),
      createLatexEditorSourceSnapshot(source, source, source),
      {
        reveal() {},
        write() {
          throw Error("unexpected write");
        },
      },
    );
  }
  const fields = ({ paper }: ReturnType<typeof title>) =>
    paper.block(0).fields.map(({ text }) => text);
  const t = title("\\title{A result}\\author{One}\\date{}");
  expect(t.eligible).toBe(true);
  expect(t.paper.block(0).title).toEqual(["A result", "One"]);
  expect(fields(t)).toEqual(["A result"]);
  expect(t.paper.replace(0, { block: 0, field: 1, caret: 0 }, "bad")).toBe(false);
  expect(t.paper.block(1).fields[0]?.text).toBe("Write here.");
  const generated = title("\\title{A}\\date{\\today}");
  expect(generated.paper.block(0).title).toEqual([
    "A",
    new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(),
  ]);
  expect(fields(generated)).toEqual(["A"]);
  expect(title("\\title{A}").paper.block(0).title).toEqual(generated.paper.block(0).title);
  // LaTeX prints the last title declared.
  expect(title("\\title{First}\\title{Second}\\date{}").paper.block(0).title).toEqual(["Second"]);
  for (const pre of [
    "\\title{A}\\date{\\unknown}",
    "\\title{A $x$}\\date{}",
    "\\title{A}\\author{A\\unknown B}\\date{}",
  ]) {
    expect(title(pre).eligible, pre).toBe(false);
  }
});

it("renders shared theorem counters, macro arguments and numbered citations without exposing definitions", () => {
  const source = [
    "\\documentclass{article}",
    "\\usepackage{amsmath,amsthm}",
    "\\newtheorem{theorem}{Theorem}",
    "\\newtheorem{lemma}[theorem]{Lemma}",
    "\\newcommand{\\amin}{\\alpha_{\\min}}",
    "\\newcommand{\\ceil}[1]{\\left\\lceil #1 \\right\\rceil}",
    "\\title{Results}\\author{Name\\thanks{Contact}}\\date{}",
    "\\begin{document}",
    "\\maketitle",
    "",
    "\\begin{lemma}\\label{lem:first}We have \\(\\amin(x)\\).\\end{lemma}",
    "",
    "\\begin{theorem}[Main]By Lemma~\\ref{lem:first}, see \\cite{two,one}.",
    "\\[\\ceil{\\frac{n}{2}}\\quad\\text{and}\\quad\\ceil{\\frac{n}{2}}\\]",
    "\\end{theorem}",
    "",
    "\\begin{proof}By \\emph{case \\(x\\)}.\\end{proof}",
    "",
    "\\begin{thebibliography}{9}",
    "\\bibitem{one} First.",
    "\\bibitem{two} Second.",
    "\\end{thebibliography}",
    "\\end{document}",
  ].join("\r\n");
  const f = createScientexSession(source);
  expect(f.eligible).toBe(true);
  const p = f.paper;
  expect(p.block(0).title).toEqual(["Results", "Name*", "* Contact"]);
  expect(p.block(1).statement?.label).toBe("Lemma 1");
  expect(p.block(2).statement?.label).toBe("Theorem 2");
  expect(p.block(3).statement?.end).toBe(true);
  expect(p.block(4).list).toBe("ordered");
  const display = JSON.stringify(Array.from({ length: p.length }, (_, j) => p.block(j)));
  expect(display).toContain("[2, 1]");
  expect(display).not.toMatch(/lem:first|bibitem|newtheorem|amin|ceil|thanks|emph/u);
  const field = p.block(2).fields.findLastIndex((v) => v.text === "2");
  expect(p.replace(0, { block: 2, field, caret: 2 }, "25")).toBe(true);
  const changed = source.replace("{2}}\\]", "{25}}\\]");
  expect(f.source()).toBe(changed);
  expect(p.block(2)).toEqual(createScientexSession(changed).paper.block(2));
  const second = p.block(4).fields.findIndex((v) => v.text === "Second.");
  expect(p.replace(1, { block: 4, field: second, caret: 6 }, "Later.")).toBe(true);
  expect(f.source()).toBe(changed.replace("Second.", "Later."));
  expect(p.history(false) && p.history(false)).toBe(true);
  expect(f.source()).toBe(source);
  expect(p.history(true)).toBe(true);
  expect(f.source()).toBe(changed);
});

it("keeps unresolved or ambiguous reference and macro syntax out of Ink", () => {
  for (const body of [
    "See \\cite{none}.",
    "Lemma~\\ref{nothing}.",
    "\\Hello",
    "$\\left(x$",
    "$\\right)x$",
    "\\begin{abstract}A \\unknown{word}.\\end{abstract}",
  ]) {
    expect(open("First.\r\n\r\n" + body).eligible, body).toBe(false);
  }
});

it("preserves literal code and prevents an edit from ending the listing", () => {
  const f = open(
    "\\begin{lstlisting}[language={Python}]\r\nx = 1\r\nprint(x)\r\n\\end{lstlisting}",
  );
  const p = f.paper;
  expect(f.eligible).toBe(true);
  expect(p.actions!({ block: 0, field: 0, caret: 0 })).toEqual([]);
  expect(p.replace(0, { block: 0, field: 1, caret: 1 }, "\\end{lstlisting}")).toBe(false);
  expect(p.replace(0, { block: 0, field: 1, caret: 3 }, "y_1 = {x} # copy")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("print(x)", "y_1 = {x} # copy"));
  expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("keeps the space editable while deleting a prefix after reopening a statement", () => {
  const f = open("\\begin{abstract}\r\nTest For a graph \\(G\\).\r\n\\end{abstract}");
  const p = f.paper;
  for (const prefix of ["est ", "st ", "t ", " ", ""]) {
    expect(p.replace(p.revision, { block: 0, field: 0, caret: 0 }, prefix + "For a graph ")).toBe(
      true,
    );
    expect(f.current().source).toBe(f.initial.replace("Test ", prefix));
  }
});

it("keeps the subscript attached when a displayed base grows", () => {
  const f = open("\\[\r\n  T_n = \\frac{n(n+1)}{2}.\r\n\\]");
  const p = f.paper;
  expect(p.replace(0, { block: 0, field: 0, caret: 2 }, "Tx")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("T_n", "{Tx}_n"));
  expect(p.replace(1, { block: 0, field: 0, caret: 3 }, "Txy")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("T_n", "{Txy}_n"));
  expect(p.history(false) && p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("supports heading, list, inline code, clear formatting, math and table commands with exact undo", () => {
  const f = open("Hello world");
  const p = f.paper;
  expect(p.canUndo).toBe(false);
  expect(p.canRedo).toBe(false);

  // Heading conversion, numbered toggle, and back to paragraph
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "heading1")).toBe(true);
  expect(f.current().source).toContain("\\section{Hello world}");
  expect(p.block(0).heading).toEqual({ level: 1, number: "1", numbered: true, startsPage: true });
  expect(p.canUndo).toBe(true);
  expect(
    p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "toggleHeadingNumbered"),
  ).toBe(true);
  expect(f.current().source).toContain("\\section*{Hello world}");
  expect(p.block(0).heading?.numbered).toBe(false);
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "paragraph")).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // List conversion and switching
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "bulletList")).toBe(true);
  expect(f.current().source).toContain("\\begin{itemize}");
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "orderedList")).toBe(true);
  expect(f.current().source).toContain("\\begin{enumerate}");
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 0, "paragraph")).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // Inline code wrap, toggle off, and clearFormatting
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 5, "code")).toBe(true);
  expect(f.current().source).toContain("\\texttt{Hello} world");
  expect(p.block(0).fields[0]?.styles).toEqual(["code"]);
  expect(p.transform!(p.revision, { block: 0, field: 0, caret: 0 }, 5, "code")).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // Table insertion, insertRowAbove, insertColumnLeft, deleteTable
  expect(
    p.command!(p.revision, { block: 0, field: 0, caret: 0 }, 0, {
      kind: "insertTable",
      rows: 2,
      columns: 2,
    }),
  ).toBe(true);
  expect(p.length).toBe(2);
  expect(p.block(1).table?.cells).toHaveLength(2);
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "insertRowAbove")).toBe(
    true,
  );
  expect(p.block(1).table?.cells).toHaveLength(3);
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "deleteTable")).toBe(true);
  expect(p.length).toBe(1);

  // Matrix and symbol insertion
  expect(
    p.command!(p.revision, { block: 0, field: 0, caret: 0 }, 0, {
      kind: "insertMatrix",
      environment: "bmatrix",
      rows: 2,
      columns: 2,
      display: true,
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\begin{bmatrix}");
  expect(
    p.command!(p.revision, { block: 0, field: 0, caret: 5 }, 5, {
      kind: "insertMath",
      notation: "\\alpha",
      display: false,
    }),
  ).toBe(true);
  expect(f.current().source).toContain("$\\alpha$");

  // Undo everything back to original bytes
  while (p.canUndo) expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  expect(p.canRedo).toBe(true);
});

it("edits complex equations, multicols, nested lists, composite figures, custom callouts and macros in Ink", () => {
  const source = [
    "\\documentclass{article}",
    "\\usepackage{amsmath,amssymb,bm,multicol,subcaption,tikz}",
    "\\definecolor{ink}{HTML}{18405A}",
    "\\definecolor{lake}{HTML}{007568}",
    "\\newcommand{\\vect}[1]{\\bm{#1}}",
    "\\newcommand{\\Prob}[1]{\\mathbb{P}\\!\\left(#1\\right)}",
    "\\newcommand{\\station}[1]{\\textsf{\\textcolor{ink}{#1}}}",
    "\\DeclareMathOperator{\\diag}{diag}",
    "\\newenvironment{checkpoint}{\\begin{quote}\\small\\color{lake}\\sffamily}{\\end{quote}}",
    "\\begin{document}",
    "\\noindent{\\LARGE\\bfseries A walk on three stations}\\par",
    "",
    "Call \\station{A} and $X_t$.\\footnote{One step.}",
    "",
    "\\begin{equation}\\label{eq:one}",
    "\\underbrace{\\vect p_{t+1}}_{\\text{next}} = \\Prob{X_t=\\station{A}}.",
    "\\end{equation}",
    "",
    "\\begin{figure}[htbp]",
    "\\begin{subfigure}[b]{.48\\linewidth}",
    "\\begin{tikzpicture}\\draw (0,0)--(1,0);\\end{tikzpicture}",
    "\\caption{First panel.}\\label{fig:a}",
    "\\end{subfigure}",
    "\\caption{Outer caption \\subref{fig:a}.}\\label{fig:main}",
    "\\end{figure}",
    "",
    "\\begin{checkpoint}",
    "See \\eqref{eq:one} and Figure~\\ref{fig:main}\\subref{fig:a}.",
    "\\end{checkpoint}",
    "",
    "\\begin{multicols}{2}",
    "\\subsection*{Left}",
    "First column text.",
    "\\columnbreak",
    "\\subsection*{Right}",
    "\\[\\diag\\!\\left(1,0,\\frac12\\right).\\]",
    "\\end{multicols}",
    "",
    "\\begin{enumerate}",
    "\\item Outer item.",
    "\\begin{itemize}",
    "\\item Nested child.",
    "\\end{itemize}",
    "\\end{enumerate}",
    "\\end{document}",
  ].join("\r\n");

  const f = createScientexSession(source);
  expect(f.eligible).toBe(true);
  const p = f.paper;

  // Equation number, figureLayout, callout, multicols, nested list all represented
  expect(p.block(2).equationNumber).toBe("(1)");
  expect(p.block(3).figureLayout?.panels).toHaveLength(1);
  expect(p.block(4).callout?.kind).toBe("quote");
  expect(p.block(5).columns?.count).toBe(2);
  expect(p.block(6).list).toBe("ordered");

  // Edit inside styled heading, vector script base, subfigure caption, multicols, and nested list
  const edits: [number, string, string][] = [
    [0, "A walk on three stations", "A walk on four stations"],
    [1, "One step.", "Two steps."],
    [2, "p", "px"],
    [3, "First panel.", "Updated panel."],
    [5, "First column text.", "Edited column text."],
    [6, "Nested child.", "Edited child."],
  ];
  for (const [blockIdx, beforeText, afterText] of edits) {
    const fieldIdx = p.block(blockIdx).fields.findIndex((fld) => fld.text === beforeText);
    expect(fieldIdx, `block ${blockIdx} field ${beforeText}`).toBeGreaterThanOrEqual(0);
    expect(
      p.replace(
        p.revision,
        { block: blockIdx, field: fieldIdx, caret: afterText.length },
        afterText,
      ),
    ).toBe(true);
  }
  expect(f.source()).toContain("\\vect {px}_{t+1}");
  expect(f.source()).toContain("Updated panel.");
  expect(f.source()).toContain("Edited column text.");
  expect(f.source()).toContain("Edited child.");

  // Undo restores every byte identically
  while (p.canUndo) expect(p.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it("supports strikethrough, quote, alignment, links, footnotes, references and font commands", () => {
  const f = open("\\section{Intro}\\label{sec:intro}\r\n\r\nPlain text");
  const p = f.paper;

  // Strikethrough wrap & unwrap
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 5, "strike")).toBe(true);
  expect(f.current().source).toContain("\\sout{Plain} text");
  expect(p.block(1).fields[0]?.styles).toEqual(["strike"]);
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 5, "strike")).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // Quote & flushleft & back to paragraph
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "quote")).toBe(true);
  expect(f.current().source).toContain("\\begin{quote}");
  expect(p.block(1).callout?.kind).toBe("quote");
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "flushleft")).toBe(true);
  expect(f.current().source).toContain("\\begin{flushleft}");
  expect(p.block(1).alignment).toBe("left");
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "paragraph")).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // Link, footnote, reference, font size & family
  expect(
    p.command!(p.revision, { block: 1, field: 0, caret: 0 }, 5, {
      kind: "insertLink",
      url: "https://example.org",
      label: "Site",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\href{https://example.org}{Site}");
  expect(
    p.command!(p.revision, { block: 1, field: 1, caret: 5 }, 5, {
      kind: "insertReference",
      command: "ref",
      key: "sec:intro",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\ref{sec:intro}");
  expect(
    p.command!(p.revision, { block: 1, field: 1, caret: 0 }, 0, {
      kind: "insertFootnote",
      text: "Note",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\footnote{Note}");

  while (p.canUndo) expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("supports table of contents, external and manual bibliographies, and empty title initialization", () => {
  const f = open("\\section{Background}\r\n\r\nBody text");
  const p = f.paper;

  // Insert Table of contents
  expect(
    p.command!(p.revision, { block: 1, field: 0, caret: 0 }, 0, {
      kind: "insertBlock",
      block: "contents",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\tableofcontents");
  const tocBlock = Array.from({ length: p.length }, (_, i) => p.block(i)).find((b) => b.contents);
  expect(tocBlock?.contents?.heading).toBe("Contents");
  expect(tocBlock?.contents?.items).toEqual([{ level: 1, number: "1", label: "Background" }]);

  // Insert BibTeX bibliography
  expect(
    p.command!(p.revision, { block: 1, field: 0, caret: 0 }, 0, {
      kind: "insertBibliography",
      mode: "bib",
      style: "plain",
      fileKey: "refs",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\bibliographystyle{plain}");
  expect(f.current().source).toContain("\\bibliography{refs}");
  const bibBlock = Array.from({ length: p.length }, (_, i) => p.block(i)).find(
    (b) => b.referenceList,
  );
  expect(bibBlock?.referenceList?.heading).toBe("References");
  expect(bibBlock?.referenceList?.detail).toContain("refs");

  // Insert manual thebibliography and verify editable entry
  expect(
    p.command!(p.revision, { block: 1, field: 0, caret: 0 }, 0, {
      kind: "insertBibliography",
      mode: "manual",
    }),
  ).toBe(true);
  expect(f.current().source).toContain("\\begin{thebibliography}{99}");

  while (p.canUndo) expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);

  // Empty title declarations (as created by prepareLatexDocumentTitle) remain Ink-eligible.
  const source =
    "\\documentclass{article}\n\\title{}\n\\author{}\n\\date{}\n\\begin{document}\n\\maketitle\n\nBody.\n\\end{document}";
  const doc = compileScientTeX(source, 0, source);
  const snap = createLatexEditorSourceSnapshot(source, source, source);
  const session = createInkSession(doc, snap, {
    write: () => ({ accepted: false, reason: "ro" }),
    reveal: () => {},
  });
  expect(session.eligible).toBe(true);
  expect(session.paper.block(0).title).toEqual(["Untitled"]);
});

it("keeps unknown inline commands as protected chips while editing surrounding prose, and supports rich math, wrapped tables and TikZ figures", () => {
  // 1. Inline protected chip keeps surrounding paragraph editable while strict eligible stays false.
  const mixed = open("Before \\unknownmacro{arg} after.");
  expect(mixed.eligible).toBe(false);
  expect(mixed.canOpen).toBe(true);
  const b0 = mixed.paper.block(0);
  expect(b0.protectedBlock).toBeUndefined();
  expect(b0.tree).toBeTruthy();
  expect(b0.fields.some((f) => f.text.includes("Before"))).toBe(true);
  expect(b0.fields.some((f) => f.text.includes("after"))).toBe(true);
  const firstIdx = b0.fields.findIndex((f) => f.text.includes("Before"));
  expect(
    mixed.paper.replace(
      mixed.paper.revision,
      { block: 0, field: firstIdx, caret: 0 },
      "X" + b0.fields[firstIdx]!.text,
    ),
  ).toBe(true);
  expect(mixed.current().source).toContain("XBefore \\unknownmacro{arg} after.");
  expect(mixed.paper.history(false)).toBe(true);
  expect(mixed.current().source).toBe(mixed.initial);

  // 2. Rich math constructs (\sqrt[3]{x}, \binom, \mathfrak, \boxed, \cancel, \overset, #? template).
  const mathDoc = open(
    "$\\sqrt[3]{x} + \\binom{n}{k} + \\mathfrak{g} + \\boxed{y} + \\cancel{z} + \\overset{a}{b} + \\coth t$",
  );
  expect(mathDoc.eligible).toBe(true);
  expect(mathDoc.paper.block(0).protectedBlock).toBeUndefined();
  const ins = open("Hello");
  expect(
    ins.paper.command!(ins.paper.revision, { block: 0, field: 0, caret: 5 }, 5, {
      kind: "insertMath",
      notation: "\\binom{#0}{#?}",
      display: false,
    }),
  ).toBe(true);
  expect(ins.current().source).toContain("$\\binom{}{}$");

  // 3. Wrapped styled table with \renewcommand{\arraystretch}, \multicolumn, rules and editable cells.
  const wrappedTable = open(
    [
      "\\begin{table}[ht]",
      "{",
      "\\renewcommand{\\arraystretch}{1.5}",
      "\\begin{center}",
      "\\begin{tabular}{|l|c|}",
      "\\toprule",
      "\\multicolumn{2}{|c|}{Header} \\\\",
      "\\midrule",
      "Alpha & Beta \\\\",
      "\\bottomrule",
      "\\end{tabular}",
      "\\end{center}",
      "}",
      "\\caption{Wrapped table}",
      "\\end{table}",
    ].join("\r\n"),
  );
  const tb = wrappedTable.paper.block(0);
  expect(tb.protectedBlock).toBeUndefined();
  expect(tb.table?.cells.length).toBe(2);
  expect(tb.table?.cells[0]![0]!.colSpan).toBe(2);
  expect(tb.table?.rules?.[0]).toBe("thick");
  const alphaField = tb.fields.findIndex((f) => f.text === "Alpha");
  expect(alphaField).toBeGreaterThanOrEqual(0);
  expect(
    wrappedTable.paper.replace(
      wrappedTable.paper.revision,
      { block: 0, field: alphaField, caret: 5 },
      "Alpha2",
    ),
  ).toBe(true);
  expect(wrappedTable.current().source).toContain("Alpha2 & Beta");
  expect(wrappedTable.paper.history(false)).toBe(true);
  expect(wrappedTable.current().source).toBe(wrappedTable.initial);

  // 4. Raw TikZ figure inside \begin{center} / \begin{subfigure} with % comments and editable caption.
  const tikzFig = open(
    [
      "\\begin{figure}[htbp]",
      "\\centering",
      "% ===== (a) =====",
      "\\begin{subfigure}{0.47\\textwidth}",
      "\\centering",
      "\\begin{tikzpicture}",
      "\\draw (0,0) -- (1,1);",
      "\\end{tikzpicture}",
      "\\caption{Panel A}",
      "\\end{subfigure}",
      "\\caption{Main TikZ}",
      "\\end{figure}",
    ].join("\r\n"),
  );
  const fb = tikzFig.paper.block(0);
  expect(fb.protectedBlock).toBeUndefined();
  expect(fb.figureLayout?.panels).toHaveLength(1);
  expect(tikzFig.artwork(0, "p0")).toMatchObject({ kind: "tikz" });
  const mainCapIdx = fb.fields.findIndex((f) => f.text === "Main TikZ");
  expect(mainCapIdx).toBeGreaterThanOrEqual(0);
  expect(
    tikzFig.paper.replace(
      tikzFig.paper.revision,
      { block: 0, field: mainCapIdx, caret: 9 },
      "Main TikZ Edited",
    ),
  ).toBe(true);
  expect(tikzFig.current().source).toContain("\\caption{Main TikZ Edited}");
  expect(tikzFig.paper.history(false)).toBe(true);
  expect(tikzFig.current().source).toBe(tikzFig.initial);
});

it("projects and edits Beamer slides, algorithms, color boxes, description lists, exam lists, and layouts natively", async () => {
  const checkEditAndUndo = (
    tex: string,
    find: string,
    replaceWith: string,
    assertBlock: (session: ReturnType<typeof createScientexSession>) => void,
  ) => {
    const session = createScientexSession(tex);
    expect(session.eligible).toBe(true);
    for (let i = 0; i < session.paper.length; i++) {
      expect(session.paper.block(i).protectedBlock).toBeUndefined();
    }
    assertBlock(session);
    let hit: { block: number; field: number; text: string } | null = null;
    for (let i = 0; i < session.paper.length && !hit; i++) {
      const b = session.paper.block(i);
      for (let f = 0; f < b.fields.length; f++) {
        if (b.fields[f]!.text.includes(find)) {
          hit = { block: i, field: f, text: b.fields[f]!.text };
          break;
        }
      }
    }
    expect(hit).not.toBeNull();
    const nextText = hit!.text.replace(find, replaceWith);
    expect(
      session.paper.replace(
        session.paper.revision,
        { block: hit!.block, field: hit!.field, caret: nextText.length },
        nextText,
      ),
    ).toBe(true);
    expect(session.source()).toContain(replaceWith);
    expect(session.paper.history(false)).toBe(true);
    expect(session.source()).toBe(tex);
    expect(session.paper.history(true)).toBe(true);
    expect(session.source()).toContain(replaceWith);
  };

  // 1. Beamer slides (titlepage, subtitle, block, alertblock, columns, note)
  checkEditAndUndo(
    [
      "\\documentclass[aspectratio=169]{beamer}",
      "\\title{My Talk}",
      "\\author{Jane Doe}",
      "\\begin{document}",
      "\\begin{frame}",
      "\\titlepage",
      "\\end{frame}",
      "\\begin{frame}{Overview}{Key ideas}",
      "Intro text with \\alert{important} point.",
      "\\begin{block}{Main Result}",
      "Every $x \\in \\mathbb{R}$ satisfies $x^2 \\ge 0$.",
      "\\end{block}",
      "\\begin{columns}",
      "\\begin{column}{0.5\\textwidth}",
      "Left column text.",
      "\\end{column}",
      "\\begin{column}{0.5\\textwidth}",
      "\\begin{alertblock}{Caution}Watch out!\\end{alertblock}",
      "\\end{column}",
      "\\end{columns}",
      "\\note{Remember to explain slowly.}",
      "\\end{frame}",
      "\\end{document}",
    ].join("\n"),
    "Main Result",
    "Core Theorem",
    (s) => {
      expect(s.paper.length).toBe(2);
      expect(s.paper.block(0).slide?.number).toBe(1);
      expect(s.paper.block(1).slide?.number).toBe(2);
      expect(s.paper.block(1).slide?.aspect).toBe("16 / 9");
    },
  );

  // 2. Algorithms (algpseudocode with line numbers, caption, label, comments, \gets)
  checkEditAndUndo(
    [
      "\\documentclass{article}",
      "\\usepackage{algorithm,algpseudocode}",
      "\\begin{document}",
      "\\begin{algorithm}",
      "\\caption{Binary Search}\\label{alg:bs}",
      "\\begin{algorithmic}[1]",
      "\\Require Sorted array $A$ and target $x$",
      "\\State $l \\gets 0$, $r \\gets n - 1$ \\Comment{initialize bounds}",
      "\\While{$l \\le r$}",
      "\\State $m \\gets \\lfloor (l+r)/2 \\rfloor$",
      "\\EndWhile",
      "\\end{algorithmic}",
      "\\end{algorithm}",
      "See Algorithm~\\ref{alg:bs}.",
      "\\end{document}",
    ].join("\n"),
    "Binary Search",
    "Fast Search",
    (s) => {
      const alg = s.paper.block(0).algorithm;
      expect(alg?.heading).toBe("Algorithm 1");
      expect(alg?.lines.length).toBeGreaterThanOrEqual(4);
      expect(alg?.lines.some((l) => l.comment !== undefined)).toBe(true);
    },
  );

  // 3. Color boxes (tcolorbox with title, colors, drop shadow, \tcblower split)
  checkEditAndUndo(
    [
      "\\documentclass{article}",
      "\\usepackage[most]{tcolorbox}",
      "\\begin{document}",
      "\\begin{tcolorbox}[title={Important Note},colback=blue!5,colframe=blue!60!black,drop shadow]",
      "Upper text with $a + b = c$.",
      "\\tcblower",
      "Lower explanation here.",
      "\\end{tcolorbox}",
      "\\end{document}",
    ].join("\n"),
    "Lower explanation",
    "Detailed proof",
    (s) => {
      const cb = s.paper.block(0).colorBox;
      expect(cb?.shadow).toBe(true);
      expect(cb?.lower?.length).toBe(1);
    },
  );

  // 4. Description lists (term & body editing with math and nextline style)
  checkEditAndUndo(
    [
      "\\documentclass{article}",
      "\\usepackage{enumitem}",
      "\\begin{document}",
      "\\begin{description}[style=nextline,leftmargin=2em]",
      "\\item[Latency] Time from keypress to paint ($t \\le 16\\text{ ms}$).",
      "\\item[Throughput] Sustained operations per second.",
      "\\end{description}",
      "\\end{document}",
    ].join("\n"),
    "Latency",
    "Response Time",
    (s) => {
      const desc = s.paper.block(0).description;
      expect(desc?.style).toBe("nextline");
      expect(desc?.leftMargin).toBe("2em");
      expect(desc?.items).toHaveLength(2);
    },
  );

  // 5. Exam lists (questions, titledquestion, points, nested parts, choices, oneparcheckboxes)
  checkEditAndUndo(
    [
      "\\documentclass[answers]{exam}",
      "\\begin{document}",
      "\\begin{questions}",
      "\\titledquestion{Limits}[10] Evaluate the following:",
      "\\begin{parts}",
      "\\part[5] Compute $\\lim_{x \\to 0} \\frac{\\sin x}{x}$.",
      "\\part[5] Choose one:",
      "\\begin{choices}",
      "\\choice $0$",
      "\\CorrectChoice $1$",
      "\\end{choices}",
      "\\end{parts}",
      "\\question[8] Select all:",
      "\\begin{oneparcheckboxes}",
      "\\choice Continuous",
      "\\CorrectChoice Differentiable",
      "\\end{oneparcheckboxes}",
      "\\end{questions}",
      "\\end{document}",
    ].join("\n"),
    "Differentiable",
    "Smooth",
    (s) => {
      const ex = s.paper.block(0).examList;
      expect(ex?.answers).toBe(true);
      expect(ex?.items).toHaveLength(2);
      expect(ex?.items[0]!.points).toContain("10");
      expect(ex?.items[0]!.title).toBeDefined();
    },
  );

  // 6. Real layout fixture (multicols + description + tcolorbox + minipage rows + framed figure)
  const layoutsPath = new URL("../fixtures/layouts.tex", import.meta.url);
  const layoutsSource = await NodeFSP.readFile(layoutsPath, "utf8");
  checkEditAndUndo(layoutsSource, "Key point", "Key insight", (s) => {
    expect(s.paper.length).toBeGreaterThanOrEqual(25);
  });
});

it("supports % Guide: placeholders, figure width, listing styles, deleteBlock, and blockSource inspection", () => {
  // 1. % Guide: placeholder above \par and inside a guided environment
  const guidedTex = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Introduction}",
    "% Guide: Explain the problem.",
    "\\par",
    "",
    "\\begin{abstract}",
    "% Guide: Summarize your results.",
    "\\end{abstract}",
    "\\end{document}",
  ].join("\n");
  const guided = createScientexSession(guidedTex);
  expect(guided.paper.block(1).placeholder).toBe("Explain the problem.");
  expect(guided.paper.block(2).placeholder).toBe("Summarize your results.");
  expect(
    guided.paper.replace(guided.paper.revision, { block: 1, field: 0, caret: 11 }, "Real intro."),
  ).toBe(true);
  expect(guided.source()).toContain("Real intro.");
  expect(guided.source()).not.toContain("\\par");
  expect(
    guided.paper.replace(guided.paper.revision, { block: 2, field: 0, caret: 12 }, "Key finding."),
  ).toBe(true);
  expect(guided.source()).toContain("\\begin{abstract}\nKey finding.\n\\end{abstract}");
  expect(guided.paper.history(false)).toBe(true);
  expect(guided.paper.history(false)).toBe(true);
  expect(guided.source()).toBe(guidedTex);

  // 2. Figure width & deleteBlock commands
  const figTex = [
    "\\documentclass{article}",
    "\\usepackage{graphicx}",
    "\\begin{document}",
    "Lead paragraph.",
    "",
    "\\begin{figure}[htbp]",
    "\\centering",
    "\\includegraphics[width=0.8\\linewidth]{plot.png}",
    "\\caption{Sample plot}",
    "\\end{figure}",
    "\\end{document}",
  ].join("\n");
  const fig = createScientexSession(figTex);
  expect(fig.paper.block(1).figureWidth).toBe(80);
  expect(
    fig.paper.command!(fig.paper.revision, { block: 1, field: 0, caret: 0 }, 0, {
      kind: "setFigureWidth",
      widthPercent: 60,
    }),
  ).toBe(true);
  expect(fig.paper.block(1).figureWidth).toBe(60);
  expect(fig.source()).toContain("[width=0.6\\linewidth]");
  expect(
    fig.paper.command!(fig.paper.revision, { block: 1, field: 0, caret: 0 }, 0, {
      kind: "deleteBlock",
    }),
  ).toBe(true);
  expect(fig.paper.length).toBe(1);
  expect(fig.paper.history(false)).toBe(true);
  expect(fig.paper.history(false)).toBe(true);
  expect(fig.source()).toBe(figTex);

  // 3. Listing style toggles (frame & line numbers)
  const codeTex = [
    "\\documentclass{article}",
    "\\usepackage{listings}",
    "\\begin{document}",
    "\\begin{lstlisting}",
    "x = 1",
    "\\end{lstlisting}",
    "\\end{document}",
  ].join("\n");
  const code = createScientexSession(codeTex);
  expect(code.paper.block(0).listing?.framed).toBe(false);
  expect(
    code.paper.command!(code.paper.revision, { block: 0, field: 0, caret: 0 }, 0, {
      kind: "setListingStyle",
      framed: true,
      numbered: true,
    }),
  ).toBe(true);
  expect(code.paper.block(0).listing?.framed).toBe(true);
  expect(code.paper.block(0).listing?.first).toBe(1);
  expect(code.source()).toContain("\\begin{lstlisting}[frame=single,numbers=left]");
  expect(code.paper.history(false)).toBe(true);
  expect(code.source()).toBe(codeTex);

  // 4. blockSource inspection on a protected block
  const protTex = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\begin{customunknown}",
    "raw payload",
    "\\end{customunknown}",
    "\\end{document}",
  ].join("\n");
  const prot = createScientexSession(protTex);
  const info = prot.blockSource(0);
  expect(info).not.toBeNull();
  expect(info?.source).toContain("raw payload");
  expect(protTex.slice(info!.from, info!.to)).toBe(info!.source);
});

it("supports cross-block rich selection, rich clipboard copy/paste, multi-field replacement, and exact offsetOfPoint", () => {
  const initial = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Overview}",
    "",
    "Alpha \\textbf{bold} and $x^2$ omega.",
    "",
    "Tail paragraph.",
    "\\end{document}",
  ].join("\n");
  const s = createScientexSession(initial);
  const lastField = s.paper.block(1).fields.length - 1;
  const lastLen = s.paper.block(1).fields[lastField]!.text.length;

  // 1. Cross-block rich selection & clipboard payload (plain, html, lossless markup)
  const payload = s.paper.clipboard!(
    s.paper.revision,
    { block: 0, field: 0, caret: 0 },
    { block: 1, field: lastField, caret: lastLen },
  );
  expect(payload).not.toBeNull();
  expect(payload!.plain).toContain("Overview");
  expect(payload!.plain).toContain("Alpha bold and x2 omega.");
  expect(payload!.html).toContain("<h1>Overview</h1>");
  expect(payload!.html).toContain("<strong>bold</strong>");
  expect(payload!.markup).toBe("\\section{Overview}\n\nAlpha \\textbf{bold} and $x^2$ omega.");

  // 2. Multi-block rich paste into Tail paragraph & undo round-trip
  expect(
    s.paper.paste!(
      s.paper.revision,
      { block: 2, field: 0, caret: 0 },
      { block: 2, field: 0, caret: "Tail paragraph.".length },
      payload!,
    ),
  ).toBe(true);
  expect(s.paper.length).toBe(4);
  expect(s.source().match(/\\section\{Overview\}/gu)).toHaveLength(2);
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(initial);

  // 3. Inline rich clipboard copy & paste of formatted span (\textbf{bold})
  const boldIdx = s.paper.block(1).fields.findIndex((f) => f.text === "bold");
  expect(boldIdx).toBeGreaterThan(0);
  const inlinePayload = s.paper.clipboard!(
    s.paper.revision,
    { block: 1, field: boldIdx, caret: 0 },
    { block: 1, field: boldIdx, caret: 4 },
  );
  expect(inlinePayload?.markup).toBe("bold");
  const fullBoldPayload = s.paper.clipboard!(
    s.paper.revision,
    { block: 1, field: 0, caret: 0 },
    { block: 1, field: boldIdx, caret: 4 },
  );
  expect(fullBoldPayload?.markup).toBe("Alpha \\textbf{bold}");
  expect(
    s.paper.paste!(
      s.paper.revision,
      { block: 2, field: 0, caret: 5 },
      { block: 2, field: 0, caret: 5 },
      fullBoldPayload!,
    ),
  ).toBe(true);
  expect(s.source()).toContain("Tail Alpha \\textbf{bold}paragraph.");
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(initial);

  // 4. Multi-field replacement across \textbf{bold} expands style wrapper cleanly
  expect(
    s.paper.replaceSelection!(
      s.paper.revision,
      { block: 1, field: 0, caret: 0 },
      { block: 1, field: boldIdx, caret: 4 },
      "Replaced",
    ),
  ).toBe(true);
  expect(s.source()).toContain("Replaced and $x^2$ omega.");
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(initial);

  // 5. Exact point offset for double-click Visual -> Source reveal
  const wordRange = s.offsetOfPoint({ block: 1, field: boldIdx, caret: 0 }, 4);
  expect(wordRange).not.toBeNull();
  expect(initial.slice(wordRange!.from, wordRange!.to)).toBe("bold");
});

it("phase 5: unwraps multirow table cells, direction blocks, twocolumn titles and nested texthebrew", () => {
  const twoColSource = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\twocolumn[\\section*{Banner} Lead summary.]",
    "",
    "Column body paragraph.",
    "\\end{document}",
    "",
  ].join("\n");
  const twoCol = createScientexSession(twoColSource);
  expect(twoCol.paper.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < twoCol.paper.length; i++) {
    expect(twoCol.paper.block(i).protectedBlock).toBeUndefined();
  }

  const source = [
    "\\documentclass{article}",
    "\\usepackage{polyglossia}",
    "\\setmainlanguage{hebrew}",
    "\\setotherlanguage{english}",
    "\\usepackage{multirow}",
    "\\begin{document}",
    "\\begin{english}",
    "English direction block with $\\text{\\texthebrew{שלום}}$ inline.",
    "\\end{english}",
    "",
    "Lead paragraph before table.",
    "",
    "\\begin{table}[ht]",
    "{\\renewcommand{\\arraystretch}{1.5}",
    "\\begin{center}",
    "\\begin{tabular}{|c|c|}",
    "\\hline",
    "Nr. & Ref. \\\\",
    "\\hline",
    "N1 & \\multirow{5}{*}{\\footnotesize{Thm.~\\ref{N1}}} \\\\",
    "N2 & \\footnotesize{\\multirow{1.2}{1.3cm}{}} \\\\",
    "\\hline",
    "\\end{tabular}",
    "\\end{center}}",
    "\\end{table}",
    "\\end{document}",
    "",
  ].join("\n");

  const s = createScientexSession(source);
  expect(s.paper.length).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < s.paper.length; i++) {
    expect(s.paper.block(i).protectedBlock).toBeUndefined();
  }
  const hasHebrewMath = Array.from({ length: s.paper.length }, (_, i) =>
    s.paper.block(i).fields.some((f) => f.text === "שלום"),
  ).some(Boolean);
  expect(hasHebrewMath).toBe(true);
  const tableIdx = Array.from({ length: s.paper.length }, (_, i) => i).find(
    (i) => s.paper.block(i).table !== undefined,
  );
  expect(tableIdx).toBeDefined();
  const table = s.paper.block(tableIdx!).table!;
  for (const row of table.cells) {
    for (const cellInfo of row) {
      expect(cellInfo.locked).toBe(false);
    }
  }
  const thmFieldIdx = s.paper.block(tableIdx!).fields.findIndex((f) => f.text.includes("Thm."));
  expect(thmFieldIdx).toBeGreaterThanOrEqual(0);
  const before = s.paper.block(tableIdx!).fields[thmFieldIdx]!.text;
  expect(
    s.paper.replace(
      s.paper.revision,
      { block: tableIdx!, field: thmFieldIdx, caret: before.length },
      `${before}X`,
    ),
  ).toBe(true);
  expect(s.source()).toContain("\\multirow{5}{*}{\\footnotesize{Thm.X~\\ref{N1}}}");
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(source);
});

it("keeps commands, transforms and clipboard on the same live revision across undo", () => {
  const f = open("Study result.\r\n\r\nStudy result.");
  const { paper } = f;
  const start = { block: 1, field: 0, caret: 0 };
  const end = { ...start, caret: 5 };
  const cite = { kind: "insertCitation", key: "first, second" } as const;
  const initial = paper.revision;
  expect(paper.command!(initial, end, 4, cite)).toBe(false);
  expect(
    paper.command!(initial, end, 5, { kind: "insertReference", command: "ref", key: "bad key" }),
  ).toBe(false);
  expect(paper.revision).toBe(initial);
  expect(paper.command!(initial, end, 5, cite)).toBe(true);
  expect(f.current().source).toBe(
    f.initial.replace(
      "Study result.\r\n\r\nStudy",
      "Study result.\r\n\r\nStudy\\cite{first, second}",
    ),
  );
  expect(paper.clipboard!(initial, start, end)).toBeNull();
  expect(paper.transform!(initial, start, 5, "bold")).toBe(false);
  expect(paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  expect(paper.command!(initial, end, 5, cite)).toBe(false);
  expect(paper.clipboard!(paper.revision, start, end)).not.toBeNull();
  expect(paper.transform!(paper.revision, start, 5, "bold")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("\r\n\r\nStudy", "\r\n\r\n\\textbf{Study}"));
});

it("validates every field before publishing a bulk edit", () => {
  const f = open("First\r\n\r\nLast");
  const changes = ["Updated", "\\input{other}"].map((text, block) => ({
    point: { block, field: 0, caret: 0 },
    text,
  }));
  expect(f.paper.replaceFields!(0, changes)).toBe(false);
  expect(f.writes).toHaveLength(0);
  expect(f.current().source).toBe(f.initial);
  expect(f.paper.canUndo).toBe(false);
});

it("keeps contents and reference text equal to a fresh compile through renumbering and history", () => {
  const f = open(
    "\\tableofcontents\r\n\r\nBefore\r\n\r\n\\section{Background}\\label{sec:b}\r\n\r\nSee \\ref{sec:b}.",
  );
  const p = f.paper;
  function check() {
    const fresh = createScientexSession(f.current().source).paper;
    expect(p.length).toBe(fresh.length);
    for (let j = 0; j < p.length; j++) {
      expect(p.block(j).contents).toEqual(fresh.block(j).contents);
      expect(p.block(j).heading).toEqual(fresh.block(j).heading);
      expect(p.block(j).tree).toEqual(fresh.block(j).tree);
    }
  }
  check();
  expect(p.replace(0, { block: 2, field: 0, caret: 3 }, "New title")).toBe(true);
  check();
  expect(p.transform!(p.revision, { block: 1, field: 0, caret: 0 }, 0, "heading1")).toBe(true);
  check();
  for (const redo of [false, false, true, true]) {
    expect(p.history(redo)).toBe(true);
    check();
  }
});

it("recomputes dependent figure references after deletion and undo", () => {
  const figure = (key: string) =>
    "\\begin{figure}\\includegraphics{plot.png}\\caption{Plot}\\label{" + key + "}\\end{figure}";
  const f = open(["Lead.", figure("a"), figure("b"), "See \\ref{b}."].join("\r\n\r\n"));
  const p = f.paper;
  const was = p.block(3).tree;
  expect(p.command!(0, { block: 1, field: 0, caret: 0 }, 0, { kind: "deleteBlock" })).toBe(true);
  expect(p.block(2).tree).not.toEqual(was);
  expect(p.block(2).tree).toEqual(createScientexSession(f.current().source).paper.block(2).tree);
  expect(p.history(false)).toBe(true);
  expect(p.block(3).tree).toEqual(was);
});

it("does not erase a heading, a hidden comment, or protected material on rich paste", () => {
  const payload = { markup: "First\r\n\r\nLast", plain: "First\n\nLast" };
  const f = open("\\section{Heading}\r\n\r\nBody");
  const point = { block: 0, field: 0, caret: 3 };
  expect(f.paper.paste!(0, point, point, payload)).toBe(false);
  expect(f.current().source).toBe(f.initial);
  expect(f.paper.paste!(0, point, point, { plain: " X ", markup: " X " })).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("Heading", "Hea X ding"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  for (const middle of ["% preserve", "\\begin{unknown}\r\nKeep\r\n\\end{unknown}"]) {
    const g = open("Alpha\r\n\r\n" + middle + "\r\n\r\nOmega");
    const end = { ...point, block: g.paper.length - 1 };
    expect(g.paper.paste!(0, point, end, payload)).toBe(false);
    expect(g.paper.replaceSelection!(0, point, end, "Oops")).toBe(false);
    expect(g.current().source).toBe(g.initial);
  }
});

it("preserves spaces, internal gaps and the caret when pasting rich text at a cursor", () => {
  const f = open("Before after");
  const point = { block: 0, field: 0, caret: 7 };
  const markup = "A\r\n\r\n\r\nB";
  let caret;
  const unsubscribe = f.paper.subscribe((p) => {
    caret = p;
  });
  expect(f.paper.paste!(0, point, point, { markup, plain: "A\n\nB" })).toBe(true);
  expect(f.current().source).toBe(
    f.initial.replace("Before after", "Before \r\n\r\n" + markup + "\r\n\r\nafter"),
  );
  expect(caret).toEqual({ block: 2, field: 0, caret: 1 });
  expect(f.paper.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
  expect(f.paper.paste!(f.paper.revision, point, point, { markup: " two ", plain: " two " })).toBe(
    true,
  );
  expect(f.current().source).toBe(f.initial.replace("Before after", "Before  two after"));
  unsubscribe();
});

it("keeps symbols and literals between fields in plain text and HTML clipboard data", () => {
  const f = open("Paid \\$2 for $x+\\alpha y$ today.");
  const fields = f.paper.block(0).fields;
  const payload = f.paper.clipboard!(
    0,
    { block: 0, field: 0, caret: 0 },
    { block: 0, field: fields.length - 1, caret: fields.at(-1)!.text.length },
  );
  expect(payload?.plain).toBe("Paid $2 for x+\u03b1 y today.");
  expect(payload?.html).toContain("Paid $2 for x+\u03b1 y today.");
  expect(payload?.markup).toBe("Paid \\$2 for $x+\\alpha y$ today.");
});

it("copies table boundaries and edits a symbol-only cell without consuming its neighbor", () => {
  const f = open("\\begin{tabular}{ll}A & $\\alpha$\\\\B & C\\\\\\end{tabular}");
  const p = f.paper;
  const start = { block: 0, field: 0, caret: 0 },
    end = { ...start, field: 3, caret: 1 };
  expect(p.clipboard!(0, start, end)?.plain).toBe("A\t\u03b1\nB\tC");
  expect(p.clipboard!(0, start, end)?.markup).toBeUndefined();
  expect(p.replaceSelection!(0, start, end, "")).toBe(false);
  expect(p.actions!({ ...start, field: 0 })).toContain("inlineMath");
  expect(p.replace(0, { ...start, field: 1, caret: 1 }, "x")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("\\alpha", "\\alpha{x}"));
  expect(p.history(false)).toBe(true);
  expect(f.current().source).toBe(f.initial);
});

it("anchors longtable rules to visible rows even with repeated headings and a caption", () => {
  const f = open(
    "\\begin{longtable}{ll}\r\n\\caption{Values}\\\\\r\n\\toprule A&B\\\\\\midrule\\endfirsthead\r\n\\toprule C&D\\\\\\midrule\\endhead\r\n\\bottomrule\\endlastfoot\r\nE&F\\\\\r\nG&H\\\\\r\n\\end{longtable}",
  );
  const table = f.paper.block(0).table!;
  expect(table.cells).toHaveLength(3);
  expect(table.rules).toEqual(["thick", "thin", "none", "thick"]);
});

it("completes math commands inside a table's text macro without breaking the surrounding formula", () => {
  const raw =
    "\\documentclass{article}\n\\newcommand{\\station}[1]{\\textsf{\\textcolor{blue}{#1}}}\n\\begin{document}\n\\begin{tabular}{cc}$X=\\station{A}$&$X=\\station{B}$\\\\\\end{tabular}\n\\end{document}";
  const s = createScientexSession(raw);
  const p = s.paper;
  const field = p.block(0).fields.findIndex((f) => f.text === "B");
  expect(field).toBeGreaterThan(0);
  expect(p.typeMath!(0, { block: 0, field, caret: 10 }, "B\\epsilon ")).toBe(true);
  expect(s.source()).toBe(raw.replace("{B}", "{B\\ensuremath{\\epsilon} }"));
  expect(p.history(false)).toBe(true);
  expect(s.source()).toBe(raw);
});

it("retains source coordinates for declared alphabets, unbraced fractions and spaced scripts", () => {
  const body =
    "\\begin{equation}\\mathcal C_{\\rm LQG}(p) = \\frac1n + \\frac1\\varepsilon + x _{i} ^2 \\not\\equiv 0\\label{eq:cap}\\end{equation}";
  const f = open(body);
  const block = f.paper.block(0);
  expect(block.protectedBlock).toBeUndefined();
  expect(block.equationNumber).toBe("(1)");
  expect(JSON.stringify(block.tree)).toContain("≢");
  const field = block.fields.findIndex((item) => item.text === "LQG");
  expect(field).toBeGreaterThanOrEqual(0);
  expect(f.paper.replace(0, { block: 0, field, caret: 3 }, "LQR")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("LQG", "LQR"));
});

it("preserves paragraph headings and appendix numbering", () => {
  const f = open(
    "\\section{Main}\n\n\\paragraph{Timing.}\n\nStep one.\n\n\\appendix\n\n\\section{Proofs}\n\n\\subsection{First}",
  );
  expect(f.paper.block(1).heading?.level).toBe(4);
  expect(f.paper.block(3).protectedBlock).toBeUndefined();
  expect(f.paper.block(4).heading?.number).toBe("A");
  expect(f.paper.block(5).heading?.number).toBe("A.1");
});

it("keeps algorithm step offsets across a local paragraph spacing reset", () => {
  const f = open(
    "\\begin{algorithm}[H]\n\\caption{Steps}\n\\small\n\\setlength{\\parskip}{0pt}\n\\begin{algorithmic}[1]\n\\State Start\n\\end{algorithmic}\n\\end{algorithm}",
  );
  const block = f.paper.block(0);
  expect(block.algorithm).toBeDefined();
  const field = block.fields.findIndex((item) => item.text === "Start");
  expect(f.paper.replace(0, { block: 0, field, caret: 3 }, "End")).toBe(true);
  expect(f.current().source).toBe(f.initial.replace("Start", "End"));
});

it("propagates standalone counter changes into sections, nested displays and subsequent equations", () => {
  const initial = [
    "\\documentclass{article}",
    "\\usepackage{amsmath,amsthm}",
    "\\newtheorem{theorem}{Theorem}",
    "\\begin{document}",
    "\\setcounter{section}{2}",
    "\\setcounter{equation}{9}",
    "\\section{Results}",
    "\\begin{equation}\\label{a}x=1\\end{equation}",
    "\\begin{theorem}",
    "We have",
    "\\begin{equation}\\begin{aligned}[c]y&=2\\\\z&=3\\end{aligned}\\end{equation}",
    "\\end{theorem}",
    "\\begin{equation}\\label{b}z=4\\end{equation}",
    "See \\eqref{a} and \\eqref{b}.",
    "\\end{document}",
  ].join("\n");
  const s = createScientexSession(initial);
  const blocks = Array.from({ length: s.paper.length }, (_, index) => s.paper.block(index));
  expect(blocks.find((b) => b.heading)?.heading?.number).toBe("3");
  expect(blocks.some((b) => b.protectedBlock)).toBe(false);
  expect(blocks.filter((b) => b.equationNumber).map((b) => b.equationNumber)).toEqual([
    "(10)",
    "(12)",
  ]);
  const theorem = blocks.findIndex((b) => b.statement);
  expect(JSON.stringify(blocks[theorem]!.tree)).toContain('"equationNumber":"(11)"');
  const field = blocks[theorem]!.fields.findIndex((f) => f.text.includes("y"));
  expect(s.paper.replace(0, { block: theorem, field, caret: 1 }, "w")).toBe(true);
  expect(s.source()).toBe(initial.replace("y&=", "w&="));
  expect(s.paper.history(false)).toBe(true);
  expect(s.source()).toBe(initial);
});
