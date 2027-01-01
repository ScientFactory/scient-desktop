import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const containers: readonly [string, (body: string) => string][] = [
  [
    "the top level",
    (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
  ],
  [
    "a quote",
    (body) =>
      `\\documentclass{article}\n\\begin{document}\n\\begin{quote}\n${body}\n\\end{quote}\n\\end{document}\n`,
  ],
  [
    "a theorem",
    (body) =>
      `\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\begin{theorem}\n${body}\n\\end{theorem}\n\\end{document}\n`,
  ],
  [
    "a frame",
    (body) =>
      `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n${body}\n\\end{frame}\n\\end{document}\n`,
  ],
  [
    "a list item",
    (body) =>
      `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\item ${body}\n\\end{itemize}\n\\end{document}\n`,
  ],
];

/** Each gap kind: the gap, and what deleting a paragraph after one leaves of the gap after it. */
const gaps: readonly [string, string, string][] = [
  ["one blank line", "\n\n", ""],
  ["several blank lines", "\n\n\n\n", "\n\n"],
  ["a blank line with spaces", "\n  \n", ""],
  ["a comment line", "\n\n% keep\n", "% keep\n"],
  ["an upper line ending in %", "%\n\n", ""],
  ["\\par", "\\par\n", ""],
  ["an indented lower block", "\n\n   ", ""],
];

const crlf = (text: string) => text.replace(/\n/gu, "\r\n");

const change = (from: string, to: string) =>
  applyLatexVisualDocumentChange(
    from,
    projectLatexVisualDocument(from),
    projectLatexVisualDocument(to).content,
  )?.source;

// Line endings are read before containers are: both run at the top level, line feeds elsewhere.
const cases = containers.flatMap(([container, wrap], at) =>
  gaps.flatMap(([kind, gap, rest]) =>
    (at === 0 ? [false, true] : [false]).map((windows) => ({
      name: `${container}, ${kind}${windows ? ", CRLF" : ""}`,
      wrap: windows ? (body: string) => crlf(wrap(body)) : wrap,
      gap,
      rest,
    })),
  ),
);

describe("a gap has one model in every container", () => {
  it.each(cases)("deleting a paragraph: $name", ({ wrap, gap, rest }) => {
    // The upper line's `%` is its own: the deleted paragraph takes its own.
    const mid = gap.startsWith("%") ? "Mid%" : "Mid";
    const original = wrap(`First.${gap}${mid}${gap.replace(/^%/u, "")}Last.`);
    const deleted = wrap(`First.${gap}${rest}Last.`);
    expect(change(original, deleted)).toBe(deleted);
  });

  it.each(cases)("inserting a paragraph: $name", ({ wrap, gap }) => {
    const original = wrap(`First.${gap}Last.`);
    const inserted = wrap(
      `First.${gap.startsWith("%") ? "%" : ""}\n\nNew${gap.replace(/^%/u, "")}Last.`,
    );
    expect(change(original, inserted)).toBe(inserted);
  });

  it.each(containers)(
    "inserting before the first paragraph keeps its comment and indent: %s",
    (_name, wrap) => {
      const original = wrap("% keep\n  Last.");
      const inserted = wrap("New\n\n% keep\n  Last.");
      expect(change(original, inserted)).toBe(inserted);
    },
  );

  it.each(
    containers.flatMap(([name, wrap]) =>
      [
        ["First.\n\nMid 50\\%\n\n  Last.", "First.\n\n  Last."],
        ["First.\n\nMid%\n\n  Last.", "First.\n\n  Last."],
        ["First.\n\n% keep\n  Mid\n\n  Last.", "First.\n\n% keep\n  Last."],
        ["First.\n\n\n\nMid\n\nLast.", "First.\n\n\n\nLast."],
        ["First.\n\nMid % why\n\nLast.", "First.\n\n% why\n\nLast."],
      ].map(([original, deleted]) => [name, wrap(original!), wrap(deleted!)] as const),
    ),
  )("deleting a paragraph leaves the other bytes: %s", (_name, original, deleted) => {
    expect(change(original, deleted)).toBe(deleted);
  });
});

it.each([0, 1])("a direct edit without transaction history removes only copy %i", (index) => {
  const wrap = containers[0]![1];
  const copies = ["Old    text.", "Old text."];
  const source = wrap(copies.join("\n\n"));
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content);
  content.content!.splice(index, 1);
  expect(applyLatexVisualDocumentChange(source, projection, content)?.source).toBe(
    wrap(copies[1 - index]!),
  );
});
