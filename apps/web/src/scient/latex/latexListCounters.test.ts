// @effect-diagnostics nodeBuiltinImport:off -- reads the stylesheet the rules under test live in.
import * as NodeFS from "node:fs";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const article = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;

const types = (source: string) =>
  projectLatexVisualDocument(source).blocks.map((block) =>
    block.node.type === "latexRichPreview" ? `switch:${block.source}` : block.node.type,
  );

const steps = (node: JSONContent): (string | null)[] =>
  (node.type === "listItem"
    ? [(node.attrs?.latexCounterStep as string | undefined) ?? null]
    : []
  ).concat((node.content ?? []).flatMap(steps));

const inlinePieces = (node: JSONContent): string[] =>
  node.type === "latexInlineCommand"
    ? [String(node.attrs?.raw)]
    : (node.content ?? []).flatMap(inlinePieces);

function editText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  let done = false;
  const visit = (node: JSONContent) => {
    if (done) return;
    if (node.type === "text" && node.text?.includes(from)) {
      node.text = node.text.replace(from, to);
      done = true;
      return;
    }
    node.content?.forEach(visit);
  };
  visit(next);
  if (!done) throw new Error(`no text ${from}`);
  return next;
}

function expectNarrow(source: string, from: string, to: string) {
  const projection = projectLatexVisualDocument(source);
  expect(
    applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.source,
  ).toBe(source);
  expect(
    applyLatexVisualDocumentChange(source, projection, editText(projection.content, from, to))
      ?.source,
  ).toBe(source.replace(from, to));
  return projection;
}

describe("counter commands between blocks", () => {
  it("keeps a counter command as a small piece and the text around it editable", () => {
    const source = article(
      "\\section{A}\nText\n\n\\setcounter{section}{4}\n\n\\section{B}\nMore\n\n\\stepcounter{y}\nNext para\n\nText\n\\addtocounter{x}{3}\nMore text",
    );
    expect(types(source)).toEqual([
      "heading",
      "paragraph",
      "switch:\\setcounter{section}{4}",
      "heading",
      "paragraph",
      "switch:\\stepcounter{y}",
      "paragraph",
      "paragraph",
    ]);
    // Inside a paragraph the command is an inline piece.
    const projection = expectNarrow(source, "Next para", "Next paragraph");
    expect(inlinePieces(projection.content)).toEqual(["\\addtocounter{x}{3}"]);
    expectNarrow(source, "More text", "More words");
  });

  it("shows no contents numbers after a counter Visual does not read", () => {
    const contents = (source: string) =>
      projectLatexVisualDocument(source).blocks.flatMap((block) =>
        block.node.attrs?.kind === "toc"
          ? (block.node.attrs.tocEntries as { number: string }[]).map((entry) => entry.number)
          : [],
      );
    expect(
      contents(
        article("\\tableofcontents\n\n\\section{A}\n\n\\setcounter{section}{4}\n\n\\section{B}"),
      ),
    ).toEqual(["1", ""]);
    // A list's counter numbers only its items.
    expect(
      contents(
        article(
          "\\tableofcontents\n\n\\section{A}\n\n\\begin{enumerate}\n\\setcounter{enumi}{3}\n\\item x\n\\end{enumerate}\n\n\\section{B}",
        ),
      ),
    ).toEqual(["1", "2"]);
  });
});

describe("counter commands in numbered lists", () => {
  it("numbers an enumerate list that sets its counter before the first item", () => {
    const source = article(
      "Schemes\n\\begin{enumerate}\n\\setcounter{enumi}{25}\n\\item Schemes\n\\item Constructions\n\\end{enumerate}",
    );
    const projection = expectNarrow(source, "Constructions", "Constructions of Schemes");
    expect(steps(projection.content)).toEqual(["counter-set: list-item 26", null]);
  });

  it("carries changes inside items to the next numbered item, level by level", () => {
    const source = article(
      [
        "\\begin{enumerate}",
        "\\item A",
        "\\begin{enumerate}",
        "\\setcounter{enumii}{3}",
        "\\item B",
        "\\end{enumerate}",
        "\\addtocounter{enumi}{2}",
        "\\item C",
        "\\item[x] D \\stepcounter{enumi}",
        "\\item E",
        "\\item F",
        "\\end{enumerate}",
      ].join("\n"),
    );
    const projection = expectNarrow(source, "F", "Fine");
    // A = 1, B = 4, C = 4, D is labelled, E = 6, F = 7.
    expect(steps(projection.content)).toEqual([
      null,
      "counter-set: list-item 4",
      "counter-increment: list-item 3",
      null,
      "counter-increment: list-item 2",
      null,
    ]);
  });

  it("opens a list whose numbers cannot be told with no numbers, never a guess", () => {
    const numbers = (source: string) => projectLatexVisualDocument(source).content.content?.[0];
    for (const lead of ["\\setcounter{enumi}{\\x}", "\\addtocounter{enumi}{\\value{x}}"]) {
      const source = article(`\\begin{enumerate}\n${lead}\n\\item B\n\\item C\n\\end{enumerate}`);
      const list = numbers(source)!;
      expect(list.type, lead).toBe("orderedList");
      // Each item withholds its number until a readable `\setcounter`.
      expect(
        list.content!.map((item) => item.attrs?.latexItemNumbers),
        lead,
      ).toEqual(["unknown", "unknown"]);
      expect(steps(list), lead).toEqual([null, null]);
      expectNarrow(source, "C", "Cat");
    }
    const inItem = numbers(
      article(
        "\\begin{enumerate}\n\\item A\n\n\\addtocounter{enumi}{\\value{x}}\n\\item B\n\\end{enumerate}",
      ),
    )!;
    // From where the change stands: A keeps its number, B's is withheld.
    expect(inItem.attrs?.latexListNumbers).toBeUndefined();
    expect(inItem.content!.map((item) => item.attrs?.latexItemNumbers ?? null)).toEqual([
      null,
      "unknown",
    ]);
    // Text before the first item is not setup.
    expect(
      types(
        article("\\begin{enumerate}\n\\setcounter{enumi}{3} Intro\n\\item B\n\\end{enumerate}"),
      ),
    ).toEqual(["latexRawBlock"]);
  });

  it("leaves a list's numbers alone when a deeper level's counter changes", () => {
    // TeX resets enumii when a nested list opens, so the top-level list counts on from 1.
    const list = projectLatexVisualDocument(
      article(
        "\\begin{enumerate}\n\\setcounter{enumii}{6}\n\\item A\n\\item B \\setcounter{enumii}{2}\n\\item C\n\\end{enumerate}",
      ),
    ).content.content![0]!;
    expect(list.attrs?.latexListNumbers).toBeUndefined();
    expect(steps(list)).toEqual([null, null, null]);
    // An outer list's counter set inside a nested list numbers the outer list.
    const outer = projectLatexVisualDocument(
      article(
        "\\begin{enumerate}\n\\item A\n\\begin{enumerate}\n\\item B \\setcounter{enumi}{4}\n\\end{enumerate}\n\\item C\n\\end{enumerate}",
      ),
    ).content.content![0]!;
    expect(steps(outer)).toEqual([null, null, "counter-set: list-item 5"]);
  });

  it("draws no numbers for a resumed list, whose start it cannot prove", () => {
    const source = article(
      "\\begin{enumerate}[start=4]\n\\item Alpha\\setcounter{enumi}{7}\n\\item Beta\n\\end{enumerate}\n\nText.\n\n\\begin{enumerate}[resume]\n\\item Gamma\n\\end{enumerate}",
    );
    const lists = projectLatexVisualDocument(source).content.content!.filter(
      (node) => node.type === "orderedList",
    );
    expect(lists.map((list) => list.attrs?.latexListNumbers ?? null)).toEqual([null, "resumed"]);
    expect(steps(lists[0]!)).toEqual([null, "counter-set: list-item 8"]);
    expectNarrow(source, "Gamma", "Gamma ray");
  });

  it("starts after enumitem's start option when setup sets the counter", () => {
    const source = article(
      "\\begin{enumerate}[start=3]\n\\setcounter{enumi}{3}\n\\item B\n\\end{enumerate}",
    );
    expect(steps(expectNarrow(source, "B", "Bee").content)).toEqual(["counter-set: list-item 4"]);
  });

  it("numbers exam questions after a counter change in their list", () => {
    const source = exam(
      "\\begin{questions}\n\\setcounter{question}{4}\n\\question One\n\\question Two \\addtocounter{question}{1}\n\\question Three\n\\end{questions}",
    );
    const projection = expectNarrow(source, "Three", "Three more");
    expect(steps(projection.content)).toEqual([
      "counter-set: list-item 5",
      null,
      "counter-increment: list-item 2",
    ]);
  });

  it("numbers each questions environment from 1, whatever stands between them", () => {
    // The class starts the question counter again in each questions environment.
    for (const between of ["", "\\setcounter{question}{5}\n\n", "\\stepcounter{question}\n\n"]) {
      const source = exam(
        `\\begin{questions}\n\\question One\n\\end{questions}\n\n${between}\\begin{questions}\n\\question Again\n\\end{questions}`,
      );
      expect(steps(projectLatexVisualDocument(source).content), between).toEqual([null, null]);
    }
    // Markers print each list's own counter in the label's style; none counts across lists.
    const css = NodeFS.readFileSync(new URL("./scient-latex.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/scient-latex-question/u);
    expect(css).toMatch(
      /ol\[data-latex-exam-label="upper-roman"\] > li::marker \{\s*content: var\(--scient-latex-list-prefix\) counter\(list-item, upper-roman\)/u,
    );
  });
});

describe("literal text and unproved branches", () => {
  const items = (node: JSONContent): JSONContent[] =>
    (node.type === "listItem" ? [node] : []).concat((node.content ?? []).flatMap(items));

  it("never makes an item or a number from literal text or comments", () => {
    const literal = exam(
      "\\begin{questions}\n\\question Alpha \\verb|\\question[5]| here\n\\question Beta\n\\end{questions}",
    );
    const projection = expectNarrow(literal, "Beta", "Beta two");
    expect(items(projection.content)).toHaveLength(2);
    expect(items(projection.content).map((item) => item.attrs?.latexExamItem ?? null)).toEqual([
      null,
      null,
    ]);
    const listing = article(
      "\\begin{enumerate}\n\\item Write \\verb|\\item x| and \\verb+\\setcounter{enumi}{9}+\n% \\setcounter{enumi}{5}\n\\item Next\n\\end{enumerate}",
    );
    const list = expectNarrow(listing, "Next", "Next one");
    expect(items(list.content)).toHaveLength(2);
    expect(steps(list.content)).toEqual([null, null]);
    const verbatim = exam(
      "\\begin{questions}\n\\question Alpha\n\\begin{verbatim}\n\\setcounter{question}{99}\n\\question[5] Shown\n\\end{verbatim}\n\\question Beta\n\\end{questions}",
    );
    const shown = projectLatexVisualDocument(verbatim).content;
    expect(items(shown)).toHaveLength(2);
    expect(steps(shown)).toEqual([null, null]);
  });

  it("leaves the numbers out after a change inside a conditional or a definition", () => {
    for (const change of [
      "\\ifprintanswers\\setcounter{question}{6}\\fi",
      "\\newcommand{\\skipone}{\\stepcounter{question}}",
    ]) {
      const source = exam(
        `\\begin{questions}\n\\question Alpha\n\n${change}\n\n\\question Beta\n\\end{questions}`,
      );
      const list = projectLatexVisualDocument(source).content.content![0]!;
      expect(list.type, change).toBe("orderedList");
      expect(
        list.content!.map((item) => item.attrs?.latexItemNumbers ?? null),
        change,
      ).toEqual([null, "unknown"]);
      expect(steps(list), change).toEqual([null, null]);
    }
  });
});

describe("numbers after an unread lead", () => {
  it("resumes from a readable \\setcounter in an item", () => {
    const source = `\\documentclass{exam}\n\\begin{document}\n\\begin{questions}\n\\ifprintanswers\\question[5] Hidden\\fi\n\\question A \\setcounter{question}{9}\n\\question B\n\\question C\n\\end{questions}\n\\end{document}\n`;
    const list = projectLatexVisualDocument(source).content.content![0]!;
    expect(list.attrs?.latexListNumbers).toBeUndefined();
    expect(list.content!.map((item) => item.attrs?.latexItemNumbers ?? null)).toEqual([
      "unknown",
      null,
      null,
    ]);
    expect(steps(list)).toEqual([null, expect.stringMatching(/counter-set: \S+ 10/u), null]);
  });
});
