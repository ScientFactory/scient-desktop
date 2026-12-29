import { describe, expect, it } from "vite-plus/test";
import { article as document, saveBlocks } from "./latexVisualDocument.testkit";
import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { latexBlockUnwrapEdit } from "./latexBlockConversion";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import { projectLatexVisualDocument } from "./latexVisualDocument";

function change(body: string, edit: (blocks: JSONContent[]) => JSONContent[]) {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  const content = edit(structuredClone(projection.content.content ?? []));
  return saveBlocks(source, projection, content)?.source;
}
/** Paragraph on block `index`, as the menu writes it. */
function paragraph(body: string, index = 0, preamble = "") {
  const source = document(body, preamble);
  const projection = projectLatexVisualDocument(source);
  const edit = latexBlockUnwrapEdit({ projection, setup: source }, { index, count: 1 });
  return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
}
const isLabel = (node: JSONContent) => node.attrs?.name === "label";
/** Item `at` of the list's inline content. */
const itemText = (list: JSONContent, at: number) => list.content![at]!.content![0]!.content!;

describe("a referenced label keeps what numbers it", () => {
  const listed = "\\begin{enumerate}\n\\item A\n\\item Alpha\\label{s}\n\\end{enumerate}";

  it("refuses a move of the label away from its item, and the lift of its item", () => {
    // The review's probe: dropped after Next., the label printed the section's number.
    const moved = change(`\\section{First}\n${listed}\n\nNext. See \\ref{s}.`, (blocks) => {
      const [, list, next] = blocks;
      const text = itemText(list!, 1);
      const label = text.splice(text.findIndex(isLabel), 1)[0]!;
      next!.content!.splice(1, 0, label);
      return blocks;
    });
    expect(moved).toBeUndefined();
    const lift = ([list, ...rest]: JSONContent[]) => [
      { ...list!, content: list!.content!.slice(0, 1) },
      ...list!.content![1]!.content!,
      ...rest,
    ];
    expect(change(`${listed}\n\nSee \\ref{s}.`, lift)).toBeUndefined();
    // With other files unknown, any label may be referenced.
    expect(change(`${listed}\n\n\\input{other}`, lift)).toBeUndefined();
    expect(change(`${listed}\n\nNext.`, lift)).toBe(
      document("\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nAlpha\\label{s}\n\nNext."),
    );
  });

  it("leaves removing the label itself, and typing beside it, to the person", () => {
    const body = `${listed}\n\nNext. See \\ref{s}.`;
    const cut = change(body, (blocks) => {
      const text = itemText(blocks[0]!, 1);
      text.splice(text.findIndex(isLabel), 1);
      return blocks;
    });
    expect(cut).toBe(document(body.replace("\\label{s}", "")));
    expect(
      change(body, (blocks) => {
        itemText(blocks[0]!, 1)[0]!.text = "Alphas";
        return blocks;
      }),
    ).toBe(document(body.replace("Alpha", "Alphas")));
  });

  it.each([
    ["\\eqref{e}", false],
    ["\\hyperref[e]{see it}", false],
    ["\\crefrange{e}{f}", false],
    ["\\crefrange{d}{e}", false],
    ["\\ref {e}", false],
    ["\\zcref[S]{d,e}", false],
    ["\\cref{e%secret, f\n,d}", false],
    ["\\zcref{d,%secret\n  e%\n}", false],
    ["\\cref{d%e\n}", true],
    ["\\ref{d}", true],
  ])("with %s in the text, an equation gives up its number and label: %s", (reference, saved) => {
    const equation = "\\begin{equation}\\label{e}a = b\\end{equation}";
    const unnumber = (node: JSONContent): JSONContent =>
      node.type === "latexDisplayMath"
        ? {
            ...node,
            attrs: { ...node.attrs, environment: null, numbering: null, numberingSource: null },
          }
        : { ...node, ...(node.content && { content: node.content.map(unnumber) }) };
    const list = `\\begin{itemize}\n\\item Text\n${equation}\n\\end{itemize}`;
    for (const block of [equation, list]) {
      const body = `${block}\n\nSee ${reference}.`;
      expect(change(body, (blocks) => blocks.map(unnumber))).toBe(
        saved ? document(body.replace(equation, "\\[a = b\\]")) : undefined,
      );
    }
    // Deleting the whole equation stays the person's choice.
    expect(change(`${equation}\n\nSee ${reference}.`, (blocks) => blocks.slice(1))).toBeDefined();
  });

  it("lifts or converts another item while the labelled one keeps its number", () => {
    // The review's probe: a label on A blocked changes to Alpha alone.
    const body = "\\begin{enumerate}\n\\item A\\label{a}\n\\item Alpha\n\\item C\n\\end{enumerate}";
    const referenced = `${body}\n\nSee \\ref{a}.`;
    const bullets = change(referenced, ([list, ...rest]) => [
      { ...list!, content: list!.content!.slice(0, 1) },
      { type: "bulletList", content: list!.content!.slice(1, 2) },
      {
        ...list!,
        attrs: { ...list!.attrs, sourceId: null, start: 3 },
        content: list!.content!.slice(2),
      },
      ...rest,
    ]);
    expect(bullets).toContain("\\begin{itemize}\n\\item Alpha\n\\end{itemize}");
    expect(
      change(referenced, ([list, ...rest]) => [{ ...list!, type: "bulletList" }, ...rest]),
    ).toBeUndefined();
  });

  it("refuses an unnumbered heading or Paragraph where the label belongs to the heading", () => {
    const unnumbered = (body: string) =>
      change(body, ([heading, ...rest]) => [
        { ...heading!, attrs: { ...heading!.attrs, unnumbered: true } },
        ...rest,
      ]);
    // The review's probes: \section* and Paragraph left the reference without a number.
    expect(unnumbered("\\section{Alpha}\\label{s}\n\nSee \\ref{s}.")).toBeUndefined();
    expect(unnumbered("\\section{Alpha}\\label{s}\n\nNo reference.")).toBe(
      document("\\section*{Alpha}\\label{s}\n\nNo reference."),
    );
    expect(paragraph("\\section{Alpha} % note\n\\label{s}\n\nSee \\ref{s}.")).toBeNull();
    expect(paragraph("\\section{Alpha}\n\\label{s}Body.\n\nSee \\ref{s}.")).toBeNull();
    expect(
      paragraph(
        "\\section{Alpha}\\label{s}\n\n\\section{Beta}\\label{t}\n\nSee \\crefrange{s}{t}.",
        0,
        "\\usepackage{cleveref}\n",
      ),
    ).toBeNull();
    expect(paragraph("\\section{Alpha}\\label{s}\n\nNo reference.")).toBe(
      document("Alpha\\label{s}\n\nNo reference."),
    );
  });

  function moves(body: string, edited: string, preamble = "") {
    const before = document(body, preamble);
    const after = document(edited, preamble);
    return latexMovesReferencedLabel(before, after, [
      { start: 0, end: before.length, replacement: after },
    ]);
  }

  it("protects a label when a literal could hide its only reference", () => {
    for (const command of ["\\verb", "\\lstinline", "\\mintinline{py}"]) {
      for (const close of ["|", ""]) {
        const body = `\\section{A}\\label{s}\n${command}|\\ref{s}${close}`;
        expect(moves(body, body.replace("{A}", "*{A}")), body).toBe(!close);
      }
    }
  });

  it("uses the current theorem setup and only counts owners in the document body", () => {
    const body = "\\section{A}\\begin{lemma}X\\label{s}\\end{lemma}\\ref{s}\\endinput\\label{s}";
    for (const star of ["", "*", ""]) {
      const preamble = `\\newtheorem${star}{lemma}{Lemma}\n\\newcommand{\\example}{\\begin{document}}\\label{s}\n`;
      expect(moves(body, body.replace("{A}", "*{A}"), preamble), preamble).toBe(!!star);
    }
  });

  it("reads an item's marker past a comment or a long run of spaces", () => {
    // TeX looks for the marker past spaces and comments, however far they run.
    const base = "\\begin{enumerate}\\item A\\label{s}\\end{enumerate}\\ref{s}";
    for (const gap of ["% note\n", `% ${"x".repeat(80)}\n`, " ".repeat(80)]) {
      const before = document(base);
      const after = document(base.replace("\\item A", `\\item ${gap}[x] A`));
      const start = before.indexOf("A\\label");
      const patch = { start, end: start, replacement: `${gap}[x] ` };
      expect(latexMovesReferencedLabel(before, after, [patch]), gap).toBe(true);
    }
  });

  it("reads what TeX attaches a label to", () => {
    // A starred heading numbers nothing; a marker item steps no counter.
    expect(moves("\\section{A}\n\\label{s}\\ref{s}", "\\section*{A}\n\\label{s}\\ref{s}")).toBe(
      true,
    );
    expect(
      moves(
        "\\begin{enumerate}\\item A\\label{s}\\end{enumerate}\\ref{s}",
        "\\begin{enumerate}\\item[x] A\\label{s}\\end{enumerate}\\ref{s}",
      ),
    ).toBe(true);
    // Text before what numbers it moves the step, not the owner.
    expect(moves("X \\section{A}\\label{s}\\ref{s}", "XY \\section{A}\\label{s}\\ref{s}")).toBe(
      false,
    );
    // An equation keeps its label when its text changes.
    expect(
      moves(
        "\\begin{equation}a\\label{e}\\end{equation}\\eqref{e}",
        "\\begin{equation}b\\label{e}\\end{equation}\\eqref{e}",
      ),
    ).toBe(false);
  });
});
