import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** Applies, to `from`, the change the editor makes when it shows `to`. */
const change = (from: string, to: string) =>
  applyLatexVisualDocumentChange(
    from,
    projectLatexVisualDocument(from),
    projectLatexVisualDocument(to).content,
  )?.source;

describe("Enter splits a paragraph as a splice, and Backspace joins it back", () => {
  it.each([
    [
      "two adjacent groups stay two",
      "A \\textbf{bright}\\textbf{green} day.",
      "A \\textbf{bright}\\textbf{green} d\n\nay.",
    ],
    [
      "a line comment stays on its line",
      "A word % important\n\\textbf{bold} text.",
      "A word % important\n\\textbf{bold} te\n\nxt.",
    ],
    [
      "a split after a comment keeps the comment's line",
      "A word % important\nnext text.",
      "A word % important\n\nnext text.",
    ],
  ])("%s", (_case, original, split) => {
    expect(change(document(original), document(split))).toBe(document(split));
    expect(change(document(split), document(original))).toBe(document(original));
  });

  it("closes and reopens only a group the split runs through", () => {
    const original = document("A \\textbf{bright} day.");
    expect(change(original, document("A \\textbf{bri}\n\n\\textbf{ght} day."))).toBe(
      document("A \\textbf{bri}\n\n\\textbf{ght} day."),
    );
  });
});

describe("a block inserted after another keeps the source around it", () => {
  it.each([
    [
      "\\begin{enumerate}\n\\item One\n\\end{enumerate} % end list",
      "\\begin{enumerate}\n\\item One\n\\end{enumerate} % end list\n\nX",
    ],
    [
      "\\begin{itemize}\n\\item One\n\\end{itemize} % end list\n\n  After.",
      "\\begin{itemize}\n\\item One\n\\end{itemize} % end list\n\nX\n\n  After.",
    ],
    [
      "\\begin{itemize}\n\\item One\n\\end{itemize}\n\n  After.",
      "\\begin{itemize}\n\\item One\n\\end{itemize}\n\nX\n\n  After.",
    ],
    ["\\section{Head}\nText.", "\\section{Head}\n\nX\n\nText."],
    ["First.\n\n% note\n  Second.", "First.\n\nX\n\n% note\n  Second."],
    ["\\[x\\]\n\n% note\n\n  Second.", "\\[x\\]\n\nX\n\n% note\n\n  Second."],
    [
      "\\begin{figure}\n\\caption{C}\n\\end{figure}\n% note\n  Second.",
      "\\begin{figure}\n\\caption{C}\n\\end{figure}\n\nX\n\n% note\n  Second.",
    ],
  ])("%j", (original, inserted) => {
    expect(change(document(original), document(inserted))).toBe(document(inserted));
  });
});

describe("deleting a paragraph removes its bytes and the one separator before it", () => {
  const theorem = "\\newtheorem{theorem}{Theorem}\n";
  const withPreamble = (body: string) =>
    `\\documentclass{article}\n${theorem}\\begin{document}\n${body}\n\\end{document}\n`;
  it.each([
    ["at the top level", "First.\n\nHi\n\n  Second.", "First.\n\n  Second."],
    [
      "in a quote",
      "\\begin{quote}\nFirst.\n\nHi\n\n  Second.\n\\end{quote}",
      "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}",
    ],
    [
      "in a theorem",
      "\\begin{theorem}\nFirst.\n\nHi\n\n  Second.\n\\end{theorem}",
      "\\begin{theorem}\nFirst.\n\n  Second.\n\\end{theorem}",
    ],
    ["before a comment line", "First.\n\nHi\n\n% note\n  Second.", "First.\n\n% note\n  Second."],
    ["at the end of the body", "First.\n\n  Hi", "First."],
    ["at the start of the body", "Hi\n\n  First.", "  First."],
    [
      "a heading whose line end alone follows",
      "First.\n\n\\section{X}\n  Second.",
      "First.\n\n  Second.",
    ],
  ])("%s", (_case, original, deleted) => {
    const source = withPreamble(original);
    const target = withPreamble(deleted);
    expect(
      applyLatexVisualDocumentChange(
        source,
        projectLatexVisualDocument(source),
        projectLatexVisualDocument(target).content,
      )?.source,
    ).toBe(target);
  });
});
