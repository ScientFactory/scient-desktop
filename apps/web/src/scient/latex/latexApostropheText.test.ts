import { describe, expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange,
  escapeText,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

it("writes an apostrophe in prose as ', and leaves code and a straight quote as they were", () => {
  expect(escapeText("don’t")).toBe("don't");
  expect(escapeText("don't")).toBe("don\\textquotesingle{}t");
  expect(escapeText("don’t", true)).toBe("don’t");
  // Two together would read as a closing double quote: {} keeps them two apostrophes.
  expect(escapeText("a’’b")).toBe("a'{}'b");
});

describe("a typed apostrophe writes its own bytes at its place", () => {
  const document = (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  /** Writes `body` with its first paragraph's text made `text`. */
  const typed = (body: string, text: string) => {
    const source = document(body);
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content);
    content.content![0] = { type: "paragraph", content: [{ type: "text", text }] };
    return applyLatexVisualDocumentChange(source, projection, content)?.source;
  };
  it.each([
    ["Cat'.", "Cat’’.", "Cat'{}'."],
    ["Cat'   sat.", "Cat’’ sat.", "Cat'{}'   sat."],
    ["Cat' % hi\nsat.", "Cat’’ sat.", "Cat'{}' % hi\nsat."],
    ["'Cat.", "’’Cat.", "'{}'Cat."],
    ["a'x'b", "a’’b", "a'{}'b"],
    ["Cat'.", "Cat’s.", "Cat's."],
  ])("%j becomes %j", (body, text, written) => {
    expect(typed(body, text)).toBe(document(written));
  });
});
