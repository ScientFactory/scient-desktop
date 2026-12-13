import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import {
  latexTextBlockEnvironment,
  latexTextBlockEnvironmentEdit,
  type LatexTextBlockEnvironment,
} from "./latexTextBlockEnvironments";

function apply(source: string, block: string, target: LatexTextBlockEnvironment | null) {
  const from = source.indexOf(block);
  const edit = latexTextBlockEnvironmentEdit(source, from, from + block.length, target);
  return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
}

describe("LaTeX text block environments", () => {
  const text = "A \\emph{kept} 50\\% line.";

  it("wraps blocks without touching their bytes, in the document's line endings", () => {
    expect(apply(`Before.\n\n${text}\n\nAfter.`, text, "flushright")).toBe(
      `Before.\n\n\\begin{flushright}\n${text}\n\\end{flushright}\n\nAfter.`,
    );
    expect(apply(`Before.\r\n\r\n${text}\r\n\r\nNext.`, `${text}\r\n\r\nNext.`, "quotation")).toBe(
      `Before.\r\n\r\n\\begin{quotation}\r\n${text}\r\n\r\nNext.\r\n\\end{quotation}`,
    );
  });

  it("renames or removes an existing wrapper and keeps the text", () => {
    const wrapped = `\\begin{flushleft}\n${text}\n\\end{flushleft}`;
    expect(latexTextBlockEnvironment(wrapped)).toBe("flushleft");
    expect(apply(`X\n\n${wrapped}\n\nY`, wrapped, "flushright")).toBe(
      `X\n\n\\begin{flushright}\n${text}\n\\end{flushright}\n\nY`,
    );
    expect(apply(`X\n\n${wrapped}\n\nY`, wrapped, null)).toBe(`X\n\n${text}\n\nY`);
    // Only one line break on each side belongs to the wrapper.
    const spaced = `\\begin{quotation}\r\n\r\n${text}\r\n\r\n\\end{quotation}`;
    expect(apply(spaced, spaced, null)).toBe(`\r\n${text}\r\n`);
    expect(apply(wrapped, wrapped, "flushleft")).toBeNull();
    expect(apply(text, text, null)).toBeNull();
  });

  it("recognizes only a block that is exactly one supported environment", () => {
    expect(latexTextBlockEnvironment("\\begin{center}\nA\n\\end{center}")).toBeNull();
    expect(latexTextBlockEnvironment("\\begin{quotation}\nA\n\\end{quote}")).toBeNull();
    expect(latexTextBlockEnvironment("A \\begin{flushleft}B\\end{flushleft}")).toBeNull();
  });
});
