import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import {
  latexBlockUnwrapEdit,
  latexParagraphFormatEdit,
  latexUnwrapNeedsListCommand,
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
    options.typed,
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
    // A list item keeps its trailing comment.
    expect(format("- Alpha. % tail", bullets, { typed: "- " })).toBe(
      tex("\\begin{itemize}\n\\item Alpha. % tail\n\\end{itemize}"),
    );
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

/** Removes the wrapper of the `index`-th block, or lifts its children `[first, last)`. */
function unwrap(body: string, children?: { first: number; last: number }, eol = "\n", index = 0) {
  const source = tex(body, eol);
  const projection = projectLatexVisualDocument(source);
  const edit = latexBlockUnwrapEdit({ projection, setup: source }, { index, count: 1 }, children);
  return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
}

describe("LaTeX paragraphs from a heading or quote", () => {
  it("keeps the content's own bytes and removes only the wrapper", () => {
    // The review's probes: spacing, a dash and an italic command stay as written.
    expect(unwrap("\\section{A -- B  C \\textit{kept}}\n\nNext.")).toBe(
      tex("A -- B  C \\textit{kept}\n\nNext."),
    );
    // The comment stays on Alpha's line.
    expect(unwrap("\\begin{quote}\nAlpha % note\nBeta\n\\end{quote}\n\nNext.")).toBe(
      tex("Alpha % note\nBeta\n\nNext."),
    );
    expect(unwrap("\\begin{quote}\r\nAlpha  a\r\n\\end{quote}", undefined, "\r\n")).toBe(
      tex("Alpha  a", "\r\n"),
    );
  });

  it("lifts the selected paragraphs of a quote and keeps the others quoted", () => {
    expect(
      unwrap("\\begin{quote}\n  A  a\n\n  B  b\n\n  C  c\n\\end{quote}\n\nNext.", {
        first: 1,
        last: 2,
      }),
    ).toBe(
      tex(
        "\\begin{quote}\n  A  a\n\\end{quote}\n\nB  b\n\n\\begin{quote}\nC  c\n\\end{quote}\n\nNext.",
      ),
    );
  });

  it("keeps a comment at either end of the quote with the paragraph lifted from that end", () => {
    // The review's probe: the comment opens the quote, before A.
    expect(unwrap("\\begin{quote}\n% keep\nA\n\nB\n\\end{quote}", { first: 0, last: 1 })).toBe(
      tex("% keep\nA\n\n\\begin{quote}\nB\n\\end{quote}"),
    );
    expect(unwrap("\\begin{quote}\nA\n\nB\n% keep\n\\end{quote}", { first: 1, last: 2 })).toBe(
      tex("\\begin{quote}\nA\n\\end{quote}\n\nB\n% keep"),
    );
  });

  it("refuses when a referenced label, a short title or the following prose would change", () => {
    // The review's probe: the reference would lose its label.
    expect(unwrap("\\section[Short]{Alpha}\\label{sec:a}\n\nSee \\ref{sec:a}.")).toBeNull();
    expect(unwrap("\\section{Alpha}\\label{sec:a}\n\nSee \\ref{sec:a}.")).toBeNull();
    expect(unwrap("\\section[Short]{Alpha}\n\nNext.")).toBeNull();
    // The label inside the title or item, or standing right after the heading, takes its number
    // from the wrapper; any reference command prints that number.
    expect(unwrap("\\section{A\\label{s}}\n\nSee \\autoref{s}.")).toBeNull();
    expect(unwrap("\\section{Alpha}\n\n\\label{s}\n\nSee \\ref{s}.")).toBeNull();
    expect(
      unwrap("\\begin{enumerate}\n\\item A\\label{s}\n\\end{enumerate}\n\nSee \\cref{s}."),
    ).toBeNull();
    // Another file of the project may refer to it.
    expect(unwrap("\\section{Alpha}\\label{s}\n\n\\input{more}")).toBeNull();
    // A bullet item has no number: its label keeps the section's.
    expect(unwrap("\\begin{itemize}\n\\item A\\label{s}\n\\end{itemize}")).toBe(tex("A\\label{s}"));
  });

  it("lifts an unreferenced label with its text", () => {
    expect(unwrap("\\section{Alpha}\\label{s}\n\nNext.")).toBe(tex("Alpha\\label{s}\n\nNext."));
    expect(unwrap("\\section{Alpha}\n\\label{s}\n\nNext.")).toBe(tex("Alpha\n\\label{s}\n\nNext."));
    expect(unwrap("\\section{A\\label{s}}\n\nNext.")).toBe(tex("A\\label{s}\n\nNext."));
    expect(unwrap("\\section{Alpha}\n\n\\label{s}\n\nNext.")).toBe(
      tex("Alpha\n\n\\label{s}\n\nNext."),
    );
    expect(unwrap("\\begin{enumerate}\n\\item A\\label{s}\n\\end{enumerate}")).toBe(
      tex("A\\label{s}"),
    );
  });

  it("keeps a lifted paragraph apart from the paragraphs next to it", () => {
    // The review's probes: without a blank line Alpha would join After, and Before too.
    expect(unwrap("\\begin{quote}\nAlpha\n\\end{quote}\nAfter.")).toBe(tex("Alpha\n\nAfter."));
    expect(unwrap("Before.\n\\begin{quote}\nAlpha\n\\end{quote}\nAfter.", undefined, "\n", 1)).toBe(
      tex("Before.\n\nAlpha\n\nAfter."),
    );
    expect(unwrap("\\section{S}\nB.")).toBe(tex("S\n\nB."));
    expect(unwrap("\\begin{itemize}\n\\item A\n\\end{itemize}\nB.")).toBe(tex("A\n\nB."));
    // Only the lifted end gets a line: the rest of the quote still separates B from After.
    expect(unwrap("\\begin{quote}\nA\n\nB\n\\end{quote}\nAfter.", { first: 0, last: 1 })).toBe(
      tex("A\n\n\\begin{quote}\nB\n\\end{quote}\nAfter."),
    );
    // A blank line already there is enough.
    expect(unwrap("\\begin{quote}\nAlpha\n\\end{quote}\n\nAfter.")).toBe(tex("Alpha\n\nAfter."));
  });
});

describe("LaTeX paragraphs from a list", () => {
  it("keeps each item's own bytes and comments", () => {
    // The review's probes: each paragraph keeps its own spacing; the comment stays on Alpha.
    expect(unwrap("\\begin{itemize}\n\\item A  B\n\\item A B\n\\end{itemize}")).toBe(
      tex("A  B\n\nA B"),
    );
    expect(unwrap("\\begin{itemize}\n\\item Alpha % c\n\\item Beta\n\\end{itemize}")).toBe(
      tex("Alpha % c\n\nBeta"),
    );
  });

  it("lifts the selected items and keeps the others in their list", () => {
    const list = "\\begin{itemize}\n\\item A\n\\item B  b\n\\item C\n\\end{itemize}";
    expect(unwrap(list, { first: 1, last: 2 })).toBe(
      tex(
        "\\begin{itemize}\n\\item A\n\\end{itemize}\n\nB  b\n\n\\begin{itemize}\n\\item C\n\\end{itemize}",
      ),
    );
    const numbered = "\\begin{enumerate}\n\\item A\n\\item B\n\\end{enumerate}";
    expect(unwrap(numbered, { first: 1, last: 2 })).toBe(
      tex("\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nB"),
    );
  });

  it("lifts a middle numbered item and starts the rest of the list where it was", () => {
    // The review's probe: No list on B; C keeps its number 3.
    const source = (body: string) =>
      `\\documentclass{article}\n\\usepackage{enumitem}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const lift = (body: string, first: number, last: number) => {
      const original = source(body);
      const projection = projectLatexVisualDocument(original);
      const edit = latexBlockUnwrapEdit(
        { projection, setup: original },
        { index: 1, count: 1 },
        { first, last },
      );
      return edit ? applyDocumentSourcePatches(edit.source, edit.patches) : null;
    };
    const list = "Intro.\n\n\\begin{enumerate}\n\\item A\n\\item B\n\\item C\n\\end{enumerate}";
    expect(lift(list, 1, 2)).toBe(
      source(
        "Intro.\n\n\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nB\n\n\\begin{enumerate}[start=3]\n\\item C\n\\end{enumerate}",
      ),
    );
    // Its own options stay; the start changes.
    expect(lift(list.replace("{enumerate}\n", "{enumerate}[start=4]\n"), 0, 1)).toBe(
      source("Intro.\n\nA\n\n\\begin{enumerate}[start=5]\n\\item B\n\\item C\n\\end{enumerate}"),
    );
  });

  it("leaves only a later number it cannot write to the list command", () => {
    const needs = (body: string, children: { first: number; last: number }) => {
      const source = tex(body);
      const projection = projectLatexVisualDocument(source);
      return latexUnwrapNeedsListCommand(
        { projection, setup: source },
        { index: 0, count: 1 },
        children,
      );
    };
    const list = "\\begin{enumerate}\n\\item A\n\\item B\n\\item C\n\\end{enumerate}";
    // No enumitem, or a resumed list: the list command counts and adds the package.
    expect(needs(list, { first: 1, last: 2 })).toBe(true);
    expect(
      needs(list.replace("{enumerate}\n", "{enumerate}[resume]\n"), { first: 1, last: 2 }),
    ).toBe(true);
    // The last item, a marker or bullets are not about numbering.
    expect(needs(list, { first: 2, last: 3 })).toBe(false);
    expect(needs(list.replace("\\item B", "\\item[*] B"), { first: 1, last: 2 })).toBe(false);
    expect(needs(list.replaceAll("enumerate", "itemize"), { first: 1, last: 2 })).toBe(false);
  });

  it("refuses when a marker, leading text or later numbering would be lost", () => {
    // The review's probe: Proof is the item's marker.
    expect(unwrap("\\begin{itemize}\n\\item[Proof] Alpha\n\\end{itemize}")).toBeNull();
    expect(unwrap("\\begin{itemize} % lead\n\\item A\n\\end{itemize}")).toBeNull();
    expect(
      unwrap("\\begin{enumerate}\n\\item A\n\\item B\n\\item C\n\\end{enumerate}", {
        first: 1,
        last: 2,
      }),
    ).toBeNull();
  });
});
