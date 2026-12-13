import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import {
  latexParagraphFormatEdit,
  latexTypedPrefixSource,
  type LatexParagraphFormat,
} from "./latexBlockConversion";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const tex = (body: string, eol = "\n") =>
  `\\documentclass{article}${eol}\\begin{document}${eol}${body}${eol}\\end{document}${eol}`;

/** Formats the paragraphs from the one starting with `first` to the one starting with `last`. */
function format(
  body: string,
  target: LatexParagraphFormat,
  options: { first?: string; last?: string; typed?: string; eol?: string } = {},
) {
  const source = tex(body, options.eol);
  const projection = projectLatexVisualDocument(source);
  const start = (text: string) =>
    projection.blocks.findIndex((block) => block.source.startsWith(text));
  const index = start(options.first ?? body.slice(0, 3));
  const last = options.last === undefined ? index : start(options.last);
  expect(index).toBeGreaterThanOrEqual(0);
  const edit = latexParagraphFormatEdit(
    { projection, setup: source },
    { index, count: last - index + 1 },
    target,
    options.typed === undefined
      ? undefined
      : { visible: options.typed, source: latexTypedPrefixSource(options.typed) },
  );
  return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
}

const section = { kind: "heading", level: 1, unnumbered: false } as const;
const bullets = { kind: "list", list: "bulletList" } as const;

describe("LaTeX paragraph formats written around the original source", () => {
  it("keeps every byte of a typed heading's text and removes only the typed prefix", () => {
    expect(format("\\# Alpha~beta -- x  y.", section, { typed: "# " })).toBe(
      tex("\\section{Alpha~beta -- x  y.}"),
    );
    expect(format("\\# Alpha \\textit{kept}.", section, { typed: "# " })).toBe(
      tex("\\section{Alpha \\textit{kept}.}"),
    );
    expect(format("\\# Alpha % hidden\nBeta.", section, { typed: "# " })).toBe(
      tex("\\section{Alpha % hidden\nBeta.}"),
    );
    expect(format("\\# Alpha\r\nBeta.", section, { typed: "# ", eol: "\r\n" })).toBe(
      tex("\\section{Alpha\r\nBeta.}", "\r\n"),
    );
    expect(
      format("\\#\\# Alpha.", { kind: "heading", level: 2, unnumbered: true }, { typed: "## " }),
    ).toBe(tex("\\subsection*{Alpha.}"));
  });

  it("writes lists and quotes around the original bytes, in the document's line endings", () => {
    expect(format("- Alpha~beta \\textit{kept}.", bullets, { typed: "- " })).toBe(
      tex("\\begin{itemize}\n\\item Alpha~beta \\textit{kept}.\n\\end{itemize}"),
    );
    expect(format("+ Alpha.", bullets, { typed: "+ " })).toBe(
      tex("\\begin{itemize}\n\\item Alpha.\n\\end{itemize}"),
    );
    expect(
      format(
        "1. Alpha.\r\n\r\nNext.",
        { kind: "list", list: "orderedList" },
        {
          typed: "1. ",
          eol: "\r\n",
        },
      ),
    ).toBe(tex("\\begin{enumerate}\r\n\\item Alpha.\r\n\\end{enumerate}\r\n\r\nNext.", "\r\n"));
    expect(format("> Alpha  --  b.", { kind: "quote" }, { typed: "> " })).toBe(
      tex("\\begin{quote}\nAlpha  --  b.\n\\end{quote}"),
    );
    // Visual would show a list item with a trailing comment as raw LaTeX: no list is offered.
    expect(format("- Alpha. % tail", bullets, { typed: "- " })).toBeNull();
  });

  it("formats several selected paragraphs and keeps the text between them", () => {
    const body = "Alpha~one.\n\nBeta  two.\n\nGamma.";
    expect(format(body, bullets, { first: "Alpha", last: "Beta" })).toBe(
      tex("\\begin{itemize}\n\\item Alpha~one.\n\n\\item Beta  two.\n\\end{itemize}\n\nGamma."),
    );
    expect(format(body, { kind: "quote" }, { first: "Alpha", last: "Beta" })).toBe(
      tex("\\begin{quote}\nAlpha~one.\n\nBeta  two.\n\\end{quote}\n\nGamma."),
    );
    expect(
      format("Alpha.\n\n% kept\nBeta.", { kind: "quote" }, { first: "Alpha", last: "Beta" }),
    ).toBe(tex("\\begin{quote}\nAlpha.\n\n% kept\nBeta.\n\\end{quote}"));
    expect(format("Alpha.\n\nBeta.", section, { first: "Alpha", last: "Beta" })).toBe(
      tex("\\section{Alpha.}\n\n\\section{Beta.}"),
    );
  });

  it("refuses what it cannot write exactly", () => {
    // The closing brace would be commented out.
    expect(format("\\# Alpha. % tail", section, { typed: "# " })).toBeNull();
    expect(format("Alpha. % tail", section)).toBeNull();
    // The prefix is code or begins with a nonbreaking space, not the typed characters.
    expect(format("\\texttt{-} Alpha.", bullets, { typed: "- " })).toBeNull();
    expect(format("~- Alpha.", bullets, { typed: "- " })).toBeNull();
    // Nothing is left once the prefix is gone.
    expect(format("\\# ", section, { typed: "# ", first: "\\#" })).toBeNull();
  });
});
