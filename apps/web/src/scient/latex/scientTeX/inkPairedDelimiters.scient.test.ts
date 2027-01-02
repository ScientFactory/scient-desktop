import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const raw = String.raw;

function open(preamble: string, body: string) {
  const source = `\\documentclass{article}\n\\usepackage{mathtools}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  return { source, session, block: session.paper.block(0) };
}
const drawing = (tree: InkNode | null) =>
  JSON.stringify(tree, (key, value: unknown) => (key === "from" || key === "to" ? 0 : value));
const contexts = (formula: string) => [
  `Let $${formula}$ hold.`,
  `\\[${formula}\\]`,
  `\\begin{align}a&=${formula}\\\\b&=c\\end{align}`,
];

const ket = raw`\DeclarePairedDelimiter\ket{\lvert}{\rangle}`;
it.each([
  [ket, raw`\ket{x+y}`, raw`\ket{x+y}`, raw`\lvert #1\rangle`],
  [ket, raw`\ket x`, raw`\ket x`, raw`\lvert #1\rangle`],
  [ket, raw`\ket[]{x}`, raw`\ket{x}`, raw`\lvert #1\rangle`],
  [ket, raw`\ket*{\frac{x}{y}}`, raw`\ket{\frac{x}{y}}`, raw`\left\lvert #1\right\rangle`],
  [ket, raw`\ket * {x}_0^2`, raw`\ket{x}_0^2`, raw`\left\lvert #1\right\rangle`],
  [ket, raw`\ket[\big]{x}`, raw`\ket{x}`, raw`\bigl\lvert #1\bigr\rangle`],
  [ket, raw`\ket [ \Bigg ] {x}`, raw`\ket{x}`, raw`\Biggl\lvert #1\Biggr\rangle`],
  [
    raw`\DeclarePairedDelimiter{\ket}\lfloor\rceil`,
    raw`\ket*{x}`,
    raw`\ket{x}`,
    raw`\left\lfloor#1\right\rceil`,
  ],
  [raw`\DeclarePairedDelimiter{\ket}{\{}{\}}`, raw`\ket*{x}`, raw`\ket{x}`, raw`\left\{#1\right\}`],
  [raw`\DeclarePairedDelimiter{\ket}{[}{)}`, raw`\ket[\Big]{x}`, raw`\ket{x}`, raw`\Bigl[#1\Bigr)`],
  [
    raw`\DeclarePairedDelimiter\k{|}{|}\let\ket\k`,
    raw`\ket*{x}`,
    raw`\ket{x}`,
    raw`\left|#1\right|`,
  ],
])("draws %s in %s as %s with the fences written out", (preamble, call, literal, definition) => {
  const plain = contexts(literal);
  for (const [i, body] of contexts(call).entries()) {
    const { block } = open(preamble, body);
    const expected = open(raw`\newcommand{\ket}[1]{${definition}}`, plain[i]!).block;
    expect(block.protectedBlock).toBeUndefined();
    expect(JSON.stringify(block.tree)).not.toContain('"chip":true');
    expect(drawing(block.tree)).toBe(drawing(expected.tree));
    expect(block.equationNumber).toBe(expected.equationNumber);
  }
});

it.each([
  // Calls whose size or meaning is not known.
  [ket, raw`\ket[\small]{x}`],
  [ket, raw`\ket[2]{x}`],
  [ket, raw`\ket*[\big]{x}`],
  [ket, raw`\ket*`],
  // Declarations whose fences or meaning are not known.
  [raw`\DeclarePairedDelimiter\ket{.}{\rangle}`, raw`\ket{x}`],
  [raw`\DeclarePairedDelimiter\ket{\bigl|}{\rangle}`, raw`\ket{x}`],
  [raw`\DeclarePairedDelimiterX\ket[1]{|}{\rangle}{#1}`, raw`\ket{x}`],
  [raw`\newcommand{\ket}[1]{<#1>}\DeclarePairedDelimiter\ket{|}{\rangle}`, raw`\ket{x}`],
  [raw`\newif\ifa\ifa\DeclarePairedDelimiter\ket{|}{\rangle}\fi`, raw`\ket{x}`],
  [ket + raw`\reDeclarePairedDelimiterInnerWrapper{\ket}{star}{#1#2#3}`, raw`\ket*{x}`],
])("keeps the source of a display with %s and %s", (preamble, call) => {
  const { block } = open(preamble, `\\[${call}\\]`);
  expect(block.tree).toBeNull();
  expect(block.protectedBlock).toBeDefined();
});

it("follows a later definition", () => {
  const { block } = open(ket + raw`\renewcommand{\ket}[1]{[#1]}`, raw`\[\ket{x}\]`);
  const expected = open(raw`\newcommand{\ket}[1]{[#1]}`, raw`\[\ket{x}\]`).block;
  expect(drawing(block.tree)).toBe(drawing(expected.tree));
});

it.each([raw`\ket{x+y}`, raw`\ket*{x+y}`, raw`\ket[\big]{x+y}`])(
  "edits the argument of %s and restores the exact source",
  (call) => {
    for (const body of contexts(call)) {
      const { source, session, block } = open(ket, body);
      const field = block.fields.findIndex(({ text }) => text === "x+y");
      const { paper } = session;
      expect(paper.replace(paper.revision, { block: 0, field, caret: 5 }, "x+y+z")).toBe(true);
      expect(session.source()).toBe(source.replace("x+y", "x+y+z"));
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
      expect(paper.history(true)).toBe(true);
      expect(session.source()).toBe(source.replace("x+y", "x+y+z"));
    }
  },
);
