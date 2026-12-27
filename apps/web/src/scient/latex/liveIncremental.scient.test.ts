import { it, expect } from "vite-plus/test";
import { projectLatexVisualDocument, projectLatexSourceEdit } from "./latexVisualDocument";

const text = String.raw`\documentclass{article}
\newcommand{\town}{Paris}
\begin{document}
Start.

Neighbour.

\[ T = \frac{1}{23} \]

Following.

Final.

% original
\unknown{keep} \town
\end{document}`;
function compare(source: string, expected: string, replacement: string) {
  const before = projectLatexVisualDocument(source);
  const start = source.indexOf(expected);
  const fresh = projectLatexVisualDocument(source.replace(expected, replacement));
  const content = {
    ...fresh.content,
    content: fresh.blocks.map((b, i) => {
      const old = before.blocks[i];
      return old && JSON.stringify(old.node) === JSON.stringify(b.node) ? old.node : b.node;
    }),
  };
  const actual = projectLatexSourceEdit(
    { source, patches: [{ start, end: start + expected.length, expected, replacement }] },
    content,
    source,
    before,
  )!.projection;
  expect(actual.content).toEqual(fresh.content);
  expect(actual.blocks.map((b) => [b.from, b.to, b.source])).toEqual(
    fresh.blocks.map((b) => [b.from, b.to, b.source]),
  );
  expect(actual.source).toContain("% original\n\\unknown{keep}");
  return { before, actual };
}
it.each([
  { name: "a longer denominator", source: text, from: "23", to: "2345", reuse: "neighbours" },
  { name: "a changed declaration", source: text, from: "Paris", to: "Rome", reuse: "nothing" },
  {
    name: "a scoped redefinition",
    source: text.replace("Final.", "{\\renewcommand{\\town}{Oslo} \\town} \\town"),
    from: "Oslo",
    to: "Kyoto",
  },
])("matches a fresh reading after $name", ({ source, from, to, reuse }) => {
  const { before, actual } = compare(source, from, to);
  if (reuse === "nothing") expect(actual.setup).not.toBe(before.setup);
  if (reuse === "neighbours") {
    expect(actual.blocks[1]).toBe(before.blocks[1]);
    expect(actual.blocks[3]!.node).toBe(before.blocks[3]!.node);
    expect(actual.blocks[3]!.from).toBe(before.blocks[3]!.from + 2);
  }
});
