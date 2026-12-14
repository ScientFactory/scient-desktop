import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import {
  latexContinuedNumbering,
  latexKeyboardLiftChange,
  latexNestedLiftContent,
} from "./latexKeyboardLift";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** The document's blocks after `change`, through the keyboard lift. */
function lift(body: string, change: (blocks: JSONContent[]) => JSONContent[]) {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  const content = change(projection.content.content ?? []);
  return latexKeyboardLiftChange({ projection, setup: source }, { type: "doc", content });
}
/** Backspace at the start of a one-paragraph quote: the quote becomes its paragraph. */
const backspace = (body: string) =>
  lift(body, (blocks) =>
    blocks.flatMap((node) => (node.type === "blockquote" ? (node.content ?? []) : [node])),
  )?.source;
const kinds = (source: string | undefined) =>
  projectLatexVisualDocument(source ?? "").blocks.map((block) => block.node.type);

describe("Backspace lifting a quote", () => {
  it("lifts quoted prose as Paragraph does, keeping its bytes", () => {
    // The review's probe and its neighbours: italic, indent, a wrapped line, two spaces, a comment.
    for (const quoted of [
      "Alpha \\textit{B}",
      "  Alpha \\textit{B}",
      "Alpha\n\\textit{B}",
      "Alpha  \\textit{B}",
      "% keep\nAlpha \\textit{B}",
    ]) {
      const lifted = backspace(`Before.\n\\begin{quote}\n${quoted}\n\\end{quote}\nAfter.`);
      expect(lifted, quoted).toBe(document(`Before.\n\n${quoted}\n\nAfter.`));
      expect(kinds(lifted)).toEqual(["paragraph", "paragraph", "paragraph"]);
    }
  });

  it("stays apart from the paragraphs next to it", () => {
    // Without a blank line Alpha would join After, and Before too.
    expect(backspace("\\begin{quote}\nAlpha\n\\end{quote}\nAfter.")).toBe(
      document("Alpha\n\nAfter."),
    );
    expect(backspace("\\begin{quote}\nAlpha\n\\end{quote}\n\nAfter.")).toBe(
      document("Alpha\n\nAfter."),
    );
  });

  it("lifts the first paragraph of a longer quote and keeps the rest quoted", () => {
    const changed = lift("\\begin{quote}\nAlpha\n\nBeta\n\\end{quote}", ([quote]) => [
      quote!.content![0]!,
      { ...quote!, content: quote!.content!.slice(1) },
    ]);
    expect(changed?.source).toBe(document("Alpha\n\n\\begin{quote}\nBeta\n\\end{quote}"));
  });

  it("leaves other changes to the writer", () => {
    expect(lift("Alpha.\n\nBeta.", (blocks) => blocks.slice(1))).toBeUndefined();
    expect(
      lift("\\begin{quote}\nAlpha\n\\end{quote}", () => [
        { type: "paragraph", content: [{ type: "text", text: "Other" }] },
      ]),
    ).toBeUndefined();
  });
});

describe("Backspace or Shift-Tab lifting a one-item list", () => {
  it("lifts the item as No list does, apart from the prose beside it", () => {
    // The review's probe: no blank lines around the list; both keys made no write.
    for (const environment of ["itemize", "enumerate"]) {
      const body = `Before.\n\\begin{${environment}}\n\\item Alpha\n\\end{${environment}}\nAfter.`;
      const lifted = lift(body, (blocks) =>
        blocks.flatMap((node) =>
          node.type === "paragraph" ? [node] : (node.content![0]!.content ?? []),
        ),
      )?.source;
      expect(lifted, environment).toBe(document("Before.\n\nAlpha\n\nAfter."));
      expect(kinds(lifted)).toEqual(["paragraph", "paragraph", "paragraph"]);
    }
  });
});

it("keeps two identical subpart leads distinct when a lift splits the second list", () => {
  const lead = "\\ifprintanswers\\subpart[5] Hidden\\fi";
  const subparts = `\\begin{subparts}\n${lead}\n\\subpart A\n\\subpart B\n\\subpart C\n\\end{subparts}`;
  const source = `\\documentclass{exam}\n\\begin{document}\n\\begin{questions}\n\\question Q\n\\begin{parts}\n\\part P\n${subparts}\n\\part R\n${subparts}\n\\end{parts}\n\\end{questions}\n\\end{document}\n`;
  const projection = projectLatexVisualDocument(source);
  const before = projection.content;
  const questions = before.content![0]!;
  const question = questions.content![0]!;
  const parts = question.content![1]!;
  const parent = parts.content![1]!;
  const original = parent.content![1]!;
  const [a, b, c] = original.content!;
  // The two halves share the original metadata, as ProseMirror's copy does.
  const head = { ...original, content: [a!] };
  const tail = { ...original, content: [c!] };
  const lifted = { ...b!, content: [...b!.content!, tail] };
  const split = { ...parent, content: [parent.content![0]!, head] };
  const changed = { ...parts, content: [parts.content![0]!, split, lifted] };
  const item = { ...question, content: [question.content![0]!, changed] };
  const next = { ...before, content: [{ ...questions, content: [item] }] };
  const saved = applyLatexVisualDocumentChange(
    source,
    projection,
    latexNestedLiftContent(before, next),
  );
  expect(saved?.source).toBe(
    source.replace(
      `\\part R\n${subparts}`,
      `\\part R\n${subparts.replace("\\subpart B", "\\end{subparts}\n\\part B\n\n\\begin{subparts}")}`,
    ),
  );
});

describe("Shift-Tab on a middle numbered item", () => {
  const article = (body: string, packages = "") =>
    `\\documentclass{article}\n${packages}\\begin{document}\n${body}\n\\end{document}\n`;
  /** What Shift-Tab builds for item `at` of list `index`: the list before, the item's text, the rest. */
  function outdent(source: string, index: number, at: number) {
    const projection = projectLatexVisualDocument(source);
    const blocks = projection.content.content ?? [];
    const list = blocks[index]!;
    const items = list.content ?? [];
    const content = [
      ...blocks.slice(0, index),
      ...(at > 0 ? [{ ...list, content: items.slice(0, at) }] : []),
      ...(items[at]!.content ?? []),
      { ...list, content: items.slice(at + 1) },
      ...blocks.slice(index + 1),
    ];
    const next = latexContinuedNumbering(projection, { type: "doc", content });
    return applyLatexVisualDocumentChange(source, projection, next, { setupSource: source })
      ?.source;
  }
  const list = "Intro.\n\n\\begin{enumerate}\n\\item A\n\\item Alpha\n\\item C\n\\end{enumerate}";
  const lifted =
    "Intro.\n\n\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nAlpha\n\n\\begin{enumerate}[start=3]\n\\item C\n\\end{enumerate}";

  it("lifts only the caret's item and the rest keeps its numbers", () => {
    // The review's probe, with and without enumitem: C stays 3.
    expect(outdent(article(list, "\\usepackage{enumitem}\n"), 1, 1)).toBe(
      article(lifted, "\\usepackage{enumitem}\n"),
    );
    expect(outdent(article(list), 1, 1)).toBe(article(lifted, "\\usepackage{enumitem}\n"));
  });

  it("keeps an exam list's later numbers by the class's counter", () => {
    const exam = (body: string) =>
      `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;
    expect(
      outdent(
        exam("\\begin{questions}\n\\question A\n\\question Alpha\n\\question C\n\\end{questions}"),
        0,
        1,
      ),
    ).toBe(
      exam(
        "\\begin{questions}\n\\question A\n\\end{questions}\n\nAlpha\n\n\\begin{questions}\n\\setcounter{question}{2}\n\\question C\n\\end{questions}",
      ),
    );
  });

  it("counts from where the list starts or resumes", () => {
    const enumitem = "\\usepackage{enumitem}\n";
    expect(
      outdent(article(list.replace("{enumerate}\n", "{enumerate}[start=4]\n"), enumitem), 1, 1),
    ).toContain("\\begin{enumerate}[start=6]\n\\item C");
    // One item in an earlier list, then a resumed list: C is item 4.
    const resumed = `\\begin{enumerate}\n\\item Z\n\\end{enumerate}\n\n${list.replace("{enumerate}\n", "{enumerate}[resume]\n")}`;
    expect(outdent(article(resumed, enumitem), 2, 1)).toContain(
      "\\begin{enumerate}[start=4]\n\\item C",
    );
    // A marker item does not step the counter.
    expect(outdent(article(list.replace("\\item A", "\\item[*] A"), enumitem), 1, 1)).toContain(
      "\\begin{enumerate}[start=2]\n\\item C",
    );
  });

  it("keeps the numbers after the first item too and leaves bullet lists alone", () => {
    expect(outdent(article(list), 1, 0)).toBe(
      article(
        "Intro.\n\nA\n\n\\begin{enumerate}[start=2]\n\\item Alpha\n\\item C\n\\end{enumerate}",
        "\\usepackage{enumitem}\n",
      ),
    );
    const bullets = article(list.replaceAll("enumerate", "itemize"));
    expect(outdent(bullets, 1, 1)).toBe(
      article(
        "Intro.\n\n\\begin{itemize}\n\\item A\n\\end{itemize}\n\nAlpha\n\n\\begin{itemize}\n\\item C\n\\end{itemize}",
      ),
    );
  });
});
