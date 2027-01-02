import { compileScientex, createScientexSession } from "@scientfactory/scientex";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "../latexProjectContext";
import { planVisualProjectEdit } from "../latexProjectVisual";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "../latexSourceEditPlan";
import { createInkSession } from "./inkDocument";

const first = { block: 0, field: 0, caret: 0 };

function projectFixture(body: string, include = "\\input{chapter}") {
  const root: string = "main.tex";
  const chapter: string = "chapter.tex";
  const main =
    "\\documentclass{article}\r\n\\begin{document}\r\nLead\r\n\r\n" +
    include +
    "\r\n\r\nEnd\r\n\\end{document}";
  let version = 0;
  function assemble(contents: string) {
    const files = new Map(
      (
        [
          [root, main],
          [chapter, contents],
        ] as const
      ).map(
        ([path, text]) =>
          [
            path,
            {
              contents: text,
              owner: { documentId: path, editVersion: version },
              revision: "r",
              truncated: false,
            },
          ] as const,
      ),
    );
    const { document, context } = assembleLatexProject(root, files, {
      absent: { has: (path) => !files.has(path) },
    });
    return {
      document,
      files,
      editorSnapshot: createLatexEditorSourceSnapshot(document.source, main, context.setupSource),
    };
  }
  let project = assemble(body);
  const doc = compileScientex(project.document.source, 0, project.editorSnapshot.setupSource);
  const contents = () => project.files.get(chapter)!.contents;
  const { paper } = createInkSession(doc, project.editorSnapshot, {
    read: () => project,
    reveal() {},
    write(request) {
      const plan = planVisualProjectEdit(
        project.document,
        request.edit,
        project.files,
        root,
        request.expectedTarget,
      );
      if (plan.error) return { accepted: false, reason: plan.error };
      expect([...plan.edits.keys()]).toEqual([chapter]);
      const edit = plan.edits.get(chapter)!;
      const old = contents();
      const source = applyDocumentSourcePatches(old, edit.patches);
      version++;
      project = assemble(source);
      return {
        accepted: true,
        snapshot: project.editorSnapshot,
        inverseEdit: {
          source: project.document.source,
          patches: [],
          physical: [
            {
              path: chapter,
              documentId: chapter,
              source,
              patches: invertLatexSourcePatches(old, edit.patches),
            },
          ],
        },
      };
    },
  });
  return {
    paper,
    contents,
    externalChange() {
      project = assemble(contents() + "changed");
    },
  };
}

it("restores an included file's leading block, keeping later edits at their physical offsets", () => {
  const body = "\\section{Test}\n\nNext\n\nLast\n";
  const { paper, contents } = projectFixture(body);
  const point = { ...first, block: 1 };
  expect(paper.command!(0, point, 0, { kind: "deleteBlock" })).toBe(true);
  expect(paper.replace(paper.revision, { ...point, caret: 4 }, "Edit")).toBe(true);
  expect(contents()).toBe("\n\nEdit\n\nLast\n");
  for (const redo of [false, false, true, true, false, false])
    expect(paper.history(redo)).toBe(true);
  expect(contents()).toBe(body);
});

it("never applies a stored deletion inverse to a changed document", () => {
  const f = projectFixture("First\n\nSecond\n");
  expect(f.paper.command!(0, { ...first, block: 1 }, 0, { kind: "deleteBlock" })).toBe(true);
  f.externalChange();
  expect(f.paper.history(false)).toBe(false);
  expect(f.contents()).toBe("\n\nSecond\nchanged");
});

it("normalizes clipboard lines to the included file before publishing the edit", () => {
  const { paper, contents } = projectFixture("Here\n");
  const point = { ...first, block: 1 };
  const markup = "\\begin{equation}\r\nx=1\r\n\\end{equation}";
  expect(paper.paste!(0, point, { ...point, caret: 4 }, { plain: "x=1", markup })).toBe(true);
  expect(contents()).toBe(markup.replaceAll("\r", "") + "\n");
  expect(paper.history(false)).toBe(true);
  expect(contents()).toBe("Here\n");
});

it("copies across includes with statement and reference structure without authorizing a cross-file deletion", () => {
  const body = "\\begin{proof}\nSee \\cite{paper}.\n\\end{proof}\n";
  const { paper, contents } = projectFixture(body);
  const end = { ...first, block: paper.length - 1, caret: 3 };
  const clip = paper.clipboard!(0, first, end);
  expect(clip?.markup).toContain(body.trim());
  expect(clip?.markup).not.toContain("\\input");
  expect(paper.replaceSelection!(0, first, end, "")).toBe(false);
  expect(contents()).toBe(body);
});

it("does not copy hidden comments or opaque commands as rich source", () => {
  for (const body of ["Before\n\n% secret\n\nAfter", "Before \\mystery{private} After"]) {
    const { paper } = createScientexSession(body);
    const block = paper.length - 1;
    const field = paper.block(block).fields.length - 1;
    expect(
      paper.clipboard!(0, first, {
        block,
        field,
        caret: paper.block(block).fields[field]!.text.length,
      })?.markup,
    ).toBeUndefined();
  }
});

it("reserves unresolved equation keys and redirects references inside the copy only", () => {
  const equation = "\\begin{equation}\\label{eq:x}x=1\\end{equation}";
  const source = equation + "\n\nSee \\ref{eq:x} and \\ref{eq:x-copy}.\n\nHere";
  const f = createScientexSession(source);
  const markup = "See \\eqref{eq:x}.\n\n" + equation;
  const pt = { ...first, block: 2 };
  expect(f.paper.paste!(0, pt, { ...pt, caret: 4 }, { plain: "copy", markup })).toBe(true);
  expect(f.source()).toBe(source.replace("Here", markup.replaceAll("eq:x", "eq:x-copy-2")));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it("keeps starred multiline title syntax outside the editable fields", () => {
  const source = "\\section*{Data analysis recipes:\\\\\n  Making decisions}";
  const f = createScientexSession(source);
  expect(f.paper.block(0).fields[0]?.text).toBe("Data analysis recipes:");
  expect(f.paper.replace(0, { ...first, caret: 3 }, "New")).toBe(true);
  expect(f.source()).toBe(source.replace("Data analysis recipes:", "New"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it("keeps a long two-column article editable after reopen", () => {
  const body = Array.from(
    { length: 320 },
    (_, i) => "Paragraph " + i + " explains a result in a long article with two columns.",
  ).join("\n\n");
  const source =
    "\\documentclass[twocolumn]{article}\n\\begin{document}\n" + body + "\n\\end{document}";
  const f = createScientexSession(source);
  expect(f.paper.length).toBe(320);
  expect(f.paper.replace(0, { ...first, block: 200, caret: 4 }, "Edit")).toBe(true);
  expect(createScientexSession(f.source()).paper.block(200).fields[0]?.text).toBe("Edit");
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it("edits the included text inside an abstract without borrowing the parent's indentation", () => {
  const { paper, contents } = projectFixture(
    "Next",
    "\\begin{abstract}\n   \\input{chapter}\n\\end{abstract}",
  );
  const text = paper.block(1).fields[0]!.text;
  expect(text.trim()).toBe("Next");
  expect(paper.replace(0, { ...first, block: 1, caret: text.length + 1 }, text + "!")).toBe(true);
  expect(contents()).toBe("Next!");
  expect(paper.history(false)).toBe(true);
  expect(contents()).toBe("Next");
  expect(paper.history(true)).toBe(true);
  expect(contents()).toBe("Next!");
});

it("retains the column wrapper when editing a child heading", () => {
  const source =
    "\\documentclass[twocolumn]{article}\n\\begin{document}\n\\section{Intro}\n\nFirst paragraph.\n\nEnd.\n\\end{document}";
  const f = createScientexSession(source);
  expect(f.paper.block(0).fields[0]?.text).toBe("Intro");
  expect(f.paper.replace(0, { ...first, caret: 5 }, "Title")).toBe(true);
  expect(f.source()).toBe(source.replace("Intro", "Title"));
  expect(f.paper.block(0).columns).toBeDefined();
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it("preserves a complete statement and title across clipboard transfer and undo", () => {
  const setup = "\\documentclass{article}\n\\newtheorem{lemma}{Lemma}\n\\begin{document}\n";
  for (const markup of [
    "\\section{Intro}\\label{sec:intro}",
    "\\begin{lemma}[Result]\nValue $x$.\n\\end{lemma}",
  ]) {
    const a = createScientexSession(setup + markup + "\n\\end{document}");
    const b = createScientexSession(setup + "Here\n\\end{document}");
    const fields = a.paper.block(0).fields;
    const data = a.paper.clipboard!(0, first, {
      ...first,
      field: fields.length - 1,
      caret: fields.at(-1)!.text.length,
    })!;
    expect(data.markup).toBe(markup);
    expect(b.paper.paste!(0, first, { ...first, caret: 4 }, data)).toBe(true);
    expect(b.source()).toBe(a.source());
    expect(b.paper.history(false)).toBe(true);
    expect(b.source()).toContain("Here");
  }
});

it("starts a sized title after the final style switch separator", () => {
  const source =
    "\\twocolumn[\n\\begin{minipage}{\\textwidth}\n{\\fontsize{19}{22}\\selectfont\\bfseries Remote monitoring}\\par\n\\end{minipage}\n]";
  const f = createScientexSession(source);
  expect(f.paper.block(0).fields[0]?.text).toBe("Remote monitoring");
  expect(f.paper.replace(0, { ...first, caret: 1 }, "ZRemote monitoring")).toBe(true);
  expect(f.source()).toBe(source.replace("Remote", "ZRemote"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe(source);
});

it.each(["verbatim", "lstlisting"])(
  "allows example environment closers inside %s but keeps its own terminator protected",
  (env) => {
    const source = "\\begin{" + env + "}\n\\end{alignat}\n\\end{" + env + "}";
    const f = createScientexSession(source);
    expect(f.paper.replace(0, first, "\\end{" + env + "}")).toBe(false);
    expect(f.paper.replace(0, first, "line\nbreak")).toBe(false);
    expect(f.paper.replace(0, { ...first, caret: 1 }, "Z\\end{alignat}")).toBe(true);
    expect(f.source()).toBe(source.replace("\\end{alignat}", "Z\\end{alignat}"));
    expect(f.paper.history(false)).toBe(true);
    expect(f.source()).toBe(source);
  },
);

it("pastes a copied grid directly into an article with its rules and math intact", () => {
  const grid =
    "\\begin{tabular}{lc}\n\\hline\nName & $x^2$ \\\\\nLeft & Right \\\\\n\\hline\n\\end{tabular}";
  const from = createScientexSession(grid).paper;
  const fields = from.block(0).fields;
  const clip = from.clipboard!(0, first, {
    block: 0,
    field: fields.length - 1,
    caret: fields.at(-1)!.text.length,
  });
  expect(clip?.tableMarkup).toBe(grid);
  const f = createScientexSession("Here");
  expect(f.paper.paste!(0, first, { ...first, caret: 4 }, clip!)).toBe(true);
  expect(f.source()).toBe(grid);
  expect(createScientexSession(f.source()).paper.block(0).table).toBeDefined();
  expect(f.paper.history(false)).toBe(true);
  expect(f.source()).toBe("Here");
});

it("copies a whole projected grid without requiring metadata on its outer float", () => {
  const grid = "\\begin{tabular}{ll}\nA & B \\\\\nC & D \\\\\n\\end{tabular}";
  const f = createScientexSession("\\begin{table}\\bfseries" + grid + "\\end{table}");
  const fields = f.paper.block(0).fields;
  expect(fields.map((x) => x.text)).toEqual(["A", "B", "C", "D"]);
  expect(f.paper.clipboard!(0, first, { ...first, field: 3, caret: 1 })?.tableMarkup).toBe(grid);
  expect(f.paper.clipboard!(0, first, { ...first, field: 1, caret: 1 })?.tableMarkup).not.toBe(
    grid,
  );
});
