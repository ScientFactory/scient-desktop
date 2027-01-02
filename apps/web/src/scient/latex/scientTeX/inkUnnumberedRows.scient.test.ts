import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const raw = String.raw;

function open(preamble: string, body: string) {
  const source = `\\documentclass{article}\n\\usepackage{amsmath}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const blocks = Array.from({ length: session.paper.length }, (_, i) => session.paper.block(i));
  return { source, session, blocks };
}

/** What a page prints, apart from where its characters are in the source. */
const drawing = (tree: InkNode | null) =>
  JSON.stringify(tree, (key, value: unknown) => (key === "from" || key === "to" ? 0 : value));

const displays = [
  raw`\begin{align}a&=b\nn\\c&=d\label{x}\end{align}`,
  raw`\begin{align}a&=b\label{x}\\&=\frac{c}{d}+e \nn \end{align}`,
  raw`\begin{eqnarray}a&=&b\,,\nn\\&&+c\nn\\&=&d\label{x}\end{eqnarray}`,
  raw`\begin{gather}a=b\nn\\[2pt]c=d\label{x}\end{gather}`,
  raw`\begin{multline}a+b\\+c=d\nn\end{multline}`,
  raw`\begin{equation}a=b\nn\end{equation}`,
  raw`\begin{align*}a&=b\nn\\c&=d\end{align*}`,
  raw`\[a=b\nn\]`,
];
const references = raw`\begin{equation}y\label{y}\end{equation}` + "\n\nSee \\ref{x} and \\ref{y}.";

it.each([
  raw`\newcommand{\nn}{\nonumber}`,
  raw`\newcommand\nn{\notag}`,
  raw`\providecommand*{\nn}{ \nonumber }`,
  raw`\def\nn{\nonumber}`,
  raw`\newcommand{\nn}{\nu}\renewcommand{\nn}{\nonumber}`,
])("draws and numbers a display with %s as with the command it names", (definition) => {
  for (const display of displays) {
    const body = `${display}\n\n${references}`;
    const own = open(definition, body);
    const plain = open("", body.replaceAll("\\nn", "\\nonumber"));
    expect(own.blocks[0]!.protectedBlock, display).toBeUndefined();
    expect(own.blocks.length).toBe(plain.blocks.length);
    for (const [i, block] of own.blocks.entries()) {
      expect(drawing(block.tree), display).toBe(drawing(plain.blocks[i]!.tree));
      expect(block.equationNumber, display).toBe(plain.blocks[i]!.equationNumber);
    }
    // The command itself is never text to edit.
    expect(own.blocks[0]!.fields.map((field) => field.text).join("")).not.toContain("nn");
  }
});

it("gives an unnumbered row's number to the row after it", () => {
  const { blocks } = open(raw`\def\nn{\nonumber}`, `${displays[0]}\n\n${references}`);
  expect(blocks.map((block) => block.equationNumber)).toEqual(["(1)", "(2)", undefined]);
  expect(drawing(blocks[2]!.tree)).toMatch(/See .*"1".* and .*"2"/u);
});

// Equation counting does not follow these, so drawing the row would show a wrong number.
it.each([
  raw`\let\nn\nonumber`,
  raw`\newcommand{\no}{\nonumber}\let\nn\no`,
  raw`\newcommand{\no}{\nonumber}\newcommand{\nn}{\no}`,
  raw`\newcommand{\no}{\nonumber}\newcommand{\nn}{\,\no}`,
  raw`\gdef\nn{\nonumber}`,
  raw`\newcommand{\nn}[0]{\nonumber}`,
  raw`\DeclareRobustCommand{\nn}{\nonumber}`,
  raw`\newcommand{\nn}{\nonumber\label{z}}`,
  raw`\newif\ifdraft\ifdraft\newcommand{\nn}{\nonumber}\fi`,
  raw`\newcommand{\nn}{\nonumber}\renewcommand{\nonumber}{x}`,
  raw`\newcommand{\nn}{\nonumber}\renewcommand{\nn}{\ifmmode x\fi}`,
])("keeps the source of a display whose row ends with %s", (definition) => {
  const { blocks } = open(definition, displays[0]!);
  expect(blocks[0]!.tree).toBeNull();
  expect(blocks[0]!.protectedBlock).toBeDefined();
});

it("keeps the source where the body gives the name another meaning", () => {
  const { blocks } = open(
    raw`\newcommand{\nn}{\nonumber}`,
    `${displays[0]}\n\n\\renewcommand{\\nn}{\\nu}\n\nText.`,
  );
  expect(blocks[0]!.protectedBlock).toBeDefined();
});

it("edits beside the command and restores the exact source", () => {
  const { source, session, blocks } = open(raw`\newcommand{\nn}{\nonumber}`, displays[0]!);
  const field = blocks[0]!.fields.findIndex(({ text }) => text.includes("b"));
  const text = blocks[0]!.fields[field]!.text;
  const { paper } = session;
  expect(
    paper.replace(paper.revision, { block: 0, field, caret: text.length + 2 }, text + "+x"),
  ).toBe(true);
  expect(session.source()).toBe(source.replace("b\\nn", "b+x\\nn"));
  expect(paper.block(0).equationNumber).toBe("(1)");
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(source.replace("b\\nn", "b+x\\nn"));
});
