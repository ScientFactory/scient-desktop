import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const raw = String.raw;
function open(body: string, preamble = "") {
  const source = raw`\documentclass{article}
\usepackage{amsmath}
${preamble}
\begin{document}
${body}

\begin{equation}z\label{next}\end{equation}
\end{document}`;
  const session = createScientexSession(source);
  const { paper } = session;
  return { source, session, paper, display: paper.block(0), next: paper.block(paper.length - 1) };
}

const aligned = raw`\begin{align}a&=b\label{a}\\c&=d\notag\\e&=f\label{b}\end{align}`;

it("numbers each outer row, leaving space for the unnumbered ones", () => {
  const { display, next } = open(aligned.replace("=b", raw`=\begin{pmatrix}u\\v\end{pmatrix}`));
  expect(display.equationRows).toEqual(["(1)", "", "(2)"]);
  expect(next.equationNumber).toBe("(3)");
});

it("uses the same letters in the display as in references and skips unnumbered rows", () => {
  const { display, next } = open(raw`\begin{subequations}\label{all}${aligned}\end{subequations}`);
  expect(display.equationRows).toEqual(["(1a)", "", "(1b)"]);
  expect(next.equationNumber).toBe("(2)");
});

it("displays tags without advancing the counter and honors the star", () => {
  const { display, next } = open(raw`\begin{align}
a&=b\tag{A}\label{a}\\
c&=d\tag*{Case 2}\label{two}\\
e&=f\label{e}\\
p&=q\tag{\theequation}\label{q}
\end{align}`);
  expect(display.equationRows).toEqual(["(A)", "Case 2", "(1)", "(1)"]);
  expect(next.equationNumber).toBe("(2)");
});

it("shows explicit tags on otherwise unnumbered displays", () => {
  expect(open(raw`\begin{align*}a&=b\\c&=d\tag{X}\end{align*}`).display.equationRows).toEqual([
    "",
    "(X)",
  ]);
  expect(open(raw`\begin{equation*}a=b\tag*{Result}\end{equation*}`).display.equationNumber).toBe(
    "Result",
  );
  expect(open(raw`\[a=b\tag{IV}\]`).display.equationNumber).toBe("(IV)");
});

it.each([
  ["הַנָּחָה 3", "הַנָּחָה 3"],
  [raw`LP\_1`, "LP_1"],
  [raw`\dag`, "†"],
  [raw`$\ast$`, "∗"],
  [raw`\text{condition $\alpha$}`, "condition α"],
  [raw`P$_{12}$`, "P₁₂"],
  [raw`$x_i^2$`, "xᵢ²"],
])("preserves the printed tag %s and keeps the next equation at one", (tag, text) => {
  const { display, next } = open(raw`\begin{equation}a=b\tag{${tag}}\label{a}\end{equation}`);
  expect(display.equationNumber).toBe(`(${text})`);
  expect(next.equationNumber).toBe("(1)");
});

it("uses an earlier tag as literal text and keeps unknown tags visible", () => {
  const { display, next } = open(raw`\begin{align}
x&=a\tag{LP\_1}\label{lp}\\
y&=b\tag *{\ref{lp}$'$}\\
z&=c\tag{\custom{d}}
\end{align}`);
  expect(display.equationRows).toEqual(["(LP_1)", "LP_1′", raw`\tag{\custom{d}}`]);
  expect(next.equationNumber).toBe("(1)");
});

it("counts a trailing AMS row but never adds one to a matrix", () => {
  const { display, next } = open(raw`\begin{align}a&=b\\c&=d\\\end{align}`);
  expect(display.equationRows).toEqual(["(1)", "(2)", "(3)"]);
  expect(next.equationNumber).toBe("(4)");
});

it("tracks changes to the equation counter inside a display", () => {
  const set = open(raw`\begin{align}a&=b\\\setcounter{equation}{42}c&=d\end{align}`);
  expect(set.next.equationNumber).toBe("(44)");
  const add = open(raw`\begin{align*}a&=b\addtocounter{equation}{1}\tag{\theequation}\end{align*}`);
  expect(add.next.equationNumber).toBe("(2)");
  const unknown = open(raw`\begin{equation}\setcounter{equation}{\unknown}x\end{equation}`);
  expect(unknown.next.equationNumber).toBeUndefined();
});

it("shows only one number for multline, split or an inner alignment", () => {
  for (const body of [
    raw`\begin{multline}a+b\\+c=d\end{multline}`,
    raw`\begin{equation}\begin{split}a&=b\\&=c\end{split}\end{equation}`,
    raw`\begin{equation}\begin{aligned}a&=b\\c&=d\end{aligned}\end{equation}`,
  ]) {
    const { display, next } = open(body);
    expect(display.equationRows).toBeUndefined();
    expect(display.equationNumber).toBe("(1)");
    expect(next.equationNumber).toBe("(2)");
  }
});

it("retains numbering while editing, undoing and redoing a tagged alignment", () => {
  const { display, paper, session, source } = open(aligned.replace("\\notag", "\\tag*{C}"));
  const field = display.fields.findIndex((f) => f.text === "c");
  expect(field).toBeGreaterThanOrEqual(0);
  expect(paper.replace(paper.revision, { block: 0, field, caret: 2 }, "cx")).toBe(true);
  expect(session.source()).toBe(source.replace("c&=d", "cx&=d"));
  expect(paper.block(0).equationRows).toEqual(["(1)", "C", "(2)"]);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(paper.block(0).equationRows).toEqual(["(1)", "C", "(2)"]);
});
