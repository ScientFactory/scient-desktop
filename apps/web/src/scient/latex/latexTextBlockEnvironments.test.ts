import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import {
  latexTextBlockEnvironment,
  latexTextBlockEnvironmentEdit,
  type LatexTextBlockEnvironment,
} from "./latexTextBlockEnvironments";
import { projectLatexVisualDocument } from "./latexVisualDocument";

/** Formats the blocks from the one starting with `first` to the one starting with `last`. */
function apply(
  source: string,
  first: string,
  target: LatexTextBlockEnvironment | null,
  last = first,
) {
  const projection = projectLatexVisualDocument(source);
  const start = (text: string) =>
    projection.blocks.findIndex((block) => block.source.startsWith(text));
  const index = start(first);
  expect(index).toBeGreaterThanOrEqual(0);
  const edit = latexTextBlockEnvironmentEdit(
    { projection, setup: source },
    { index, count: start(last) - index + 1 },
    target,
  );
  return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
}

describe("LaTeX text block environments", () => {
  const text = "A \\emph{kept} 50\\% line.";

  it("wraps blocks without touching their bytes, in the document's line endings", () => {
    expect(apply(`Before.\n\n${text}\n\nAfter.`, "A ", "flushright")).toBe(
      `Before.\n\n\\begin{flushright}\n${text}\n\\end{flushright}\n\nAfter.`,
    );
    expect(apply(`Before.\r\n\r\n${text}\r\n\r\nNext.`, "A ", "flushleft", "Next")).toBe(
      `Before.\r\n\r\n\\begin{flushleft}\r\n${text}\r\n\r\nNext.\r\n\\end{flushleft}`,
    );
    // A trailing comment stays before the closing line, so it hides nothing.
    expect(apply("Alpha. % tail\n\nNext.", "Alpha", "flushleft")).toBe(
      "\\begin{flushleft}\nAlpha. % tail\n\\end{flushleft}\n\nNext.",
    );
  });

  it("renames or removes an existing wrapper and keeps the text", () => {
    const wrapped = `\\begin{flushleft}\n${text}\n\\end{flushleft}`;
    expect(latexTextBlockEnvironment(wrapped)).toBe("flushleft");
    expect(apply(`X\n\n${wrapped}\n\nY`, "\\begin", "flushright")).toBe(
      `X\n\n\\begin{flushright}\n${text}\n\\end{flushright}\n\nY`,
    );
    expect(apply(`X\n\n${wrapped}\n\nY`, "\\begin", null)).toBe(`X\n\n${text}\n\nY`);
    // Only one line break on each side belongs to the wrapper.
    const spaced = "\\begin{quotation}\r\n\r\nAlpha.\r\n\r\n\\end{quotation}";
    expect(apply(spaced, "\\begin", null)).toBe("\r\nAlpha.\r\n");
    expect(apply(wrapped, "\\begin", "flushleft")).toBeNull();
    expect(apply(text, "A ", null)).toBeNull();
  });

  it("keeps the text after a wrapper's comment, and the paragraphs on either side apart", () => {
    // Removing the line breaks would join the paragraphs: they stay, as empty lines.
    expect(
      apply("Before.\n\\begin{quotation}\nAlpha.\n\\end{quotation}\nNext.", "\\begin", null),
    ).toBe("Before.\n\nAlpha.\n\nNext.");
    expect(
      apply("Before.\n\\begin{flushleft}\nAlpha.\n\\end{flushleft}\n\nNext.", "\\begin", null),
    ).toBe("Before.\n\nAlpha.\n\nNext.");
    // The comment would hide the next text, which would also join the paragraph: no removal.
    expect(
      apply("\\begin{quotation}\nAlpha. % tail\n\\end{quotation} Same line.", "\\begin", null),
    ).toBeNull();
    expect(
      apply("\\begin{flushleft}\nAlpha. % tail\n\\end{flushleft} Same line.", "\\begin", null),
    ).toBeNull();
  });

  it("offers a wrapper only when Visual can show its text in it", () => {
    // Long quotation shows a literal preview, which cannot hold math or formatting.
    expect(apply("Alpha $x$ and more.", "Alpha", "quotation")).toBeNull();
    expect(apply("Alpha \\textbf{bold} words.", "Alpha", "quotation")).toBeNull();
    expect(apply("Alpha words.", "Alpha", "quotation")).toBe(
      "\\begin{quotation}\nAlpha words.\n\\end{quotation}",
    );
    // Alignment keeps rich text editable.
    expect(apply("Alpha $x$ and \\textbf{bold}.", "Alpha", "flushright")).toBe(
      "\\begin{flushright}\nAlpha $x$ and \\textbf{bold}.\n\\end{flushright}",
    );
    const aligned = "\\begin{flushleft}\nAlpha $x$.\n\\end{flushleft}";
    expect(apply(aligned, "\\begin", "quotation")).toBeNull();
    expect(apply(aligned, "\\begin", null)).toBe("Alpha $x$.");
  });

  it("recognizes only a block that is exactly one supported environment", () => {
    expect(latexTextBlockEnvironment("\\begin{center}\nA\n\\end{center}")).toBeNull();
    expect(latexTextBlockEnvironment("\\begin{quotation}\nA\n\\end{quote}")).toBeNull();
    expect(latexTextBlockEnvironment("A \\begin{flushleft}B\\end{flushleft}")).toBeNull();
  });
});
