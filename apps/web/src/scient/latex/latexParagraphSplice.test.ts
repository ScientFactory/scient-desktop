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
  ])("%j", (original, inserted) => {
    expect(change(document(original), document(inserted))).toBe(document(inserted));
  });
});
