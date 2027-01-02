import { createScientexSession, type InkBlock, type InkNode } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";

const raw = String.raw;
const setup = raw`\usepackage{amsmath}
\newtheorem{theorem}{Theorem}`;

function open(body: string, preamble = "") {
  const source = raw`\documentclass{article}
${setup}
${preamble}
\begin{document}
${body}

\begin{equation}z\label{next}\end{equation}
\end{document}`;
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const { paper } = session;
  const blocks = () => Array.from({ length: paper.length }, (_, i) => paper.block(i));
  return { source, session, paper, tags: () => blocks().flatMap(displays) };
}

/** What each display of a block prints, in reading order: one tag, or one for each row. */
function displays(block: InkBlock): (string | readonly string[])[] {
  const found: (string | readonly string[])[] = [];
  type Shown = { equationNumber?: string; equationRows?: readonly string[] };
  const show = (shown: Shown) => found.push(shown.equationRows ?? shown.equationNumber ?? "");
  const visit = (node: InkNode) => {
    if (node.kind === "row") {
      if (node.presentation === "display") return void show(node);
      node.items.forEach(visit);
    } else if (node.kind === "grid") node.rows.flat().forEach(visit);
    else if (node.kind === "block") {
      if (node.block.equationNumber) show(node.block);
      else if (node.block.tree) visit(node.block.tree);
    }
  };
  if (block.equationNumber || (block.display && block.fields.every(({ math }) => math)))
    show(block);
  else if (block.tree) visit(block.tree);
  return found;
}

const containers: [string, (body: string) => string][] = [
  ["theorem", (body) => raw`\begin{theorem}Let ${body} hold.\end{theorem}`],
  ["proof", (body) => raw`\begin{proof}Let ${body} hold.\end{proof}`],
  ["itemize", (body) => raw`\begin{itemize}\item Let ${body} hold.\item Last.\end{itemize}`],
  ["enumerate", (body) => raw`\begin{enumerate}\item Let ${body} hold.\end{enumerate}`],
  [
    "list in a proof",
    (body) =>
      raw`\begin{proof}By \begin{enumerate}\item Let ${body} hold.\end{enumerate}\end{proof}`,
  ],
  ["quote", (body) => raw`\begin{quote}Let ${body} hold.\end{quote}`],
  ["paragraph", (body) => `Let ${body} hold.`],
];

describe.each(containers)("in a %s", (_name, wrap) => {
  it("tags equations by what they print, not by their labels", () => {
    const body = [
      raw`\begin{equation}a\end{equation}`,
      raw`\begin{equation}b\label{b}\nonumber\end{equation}`,
      raw`\begin{equation}c\label{c}\tag{A}\end{equation}`,
      raw`\begin{equation}d\label{d}\tag*{B}\end{equation}`,
      raw`\begin{equation*}e\end{equation*}`,
      raw`\[f\]`,
      raw`\[g\tag{C}\]`,
      raw`\begin{equation}h\label{h}\end{equation}`,
    ].join(" and ");
    expect(open(wrap(body)).tags()).toEqual(["(1)", "", "(A)", "B", "", "", "(C)", "(2)", "(3)"]);
  });

  it("gives every aligned row its own tag", () => {
    const body = [
      raw`\begin{align}a&=\begin{pmatrix}1\\2\end{pmatrix}\\b&=c\notag\\d&=e\tag{A}\\f&=g\end{align}`,
      raw`\begin{align*}a&=b\\c&=d\tag{X}\end{align*}`,
      raw`\begin{gather}a\\b\end{gather}`,
      raw`\begin{eqnarray}a&=&b\\c&=&d\nonumber\end{eqnarray}`,
      raw`\begin{multline}a\\+b\end{multline}`,
      raw`\begin{equation}\begin{split}a&=b\\&=c\end{split}\end{equation}`,
      raw`\begin{align*}a&=b\\c&=d\end{align*}`,
    ].join(" and ");
    expect(open(wrap(body)).tags()).toEqual([
      ["(1)", "", "(A)", "(2)"],
      ["", "(X)"],
      ["(3)", "(4)"],
      ["(5)", ""],
      "(6)",
      "(7)",
      "",
      "(8)",
    ]);
  });

  it("letters subequations, with words between them", () => {
    const body = raw`\begin{subequations}\label{all}\begin{align}a&=b\\c&=d\end{align} and \begin{equation}e\end{equation}\end{subequations}`;
    expect(open(wrap(body)).tags()).toEqual([["(1a)", "(1b)"], "(1c)", "(2)"]);
  });
});

const unread = raw`\begin{tikzcd}A\end{tikzcd}`;
it.each(containers.filter(([name]) => name !== "paragraph"))(
  "keeps the tags of a display it cannot draw in a %s",
  (_name, wrap) => {
    const body = raw`\begin{align}${unread}\\b\end{align} and \begin{equation}${unread}\tag{A}\end{equation} or \begin{equation}c\end{equation}`;
    expect(open(wrap(body)).tags()).toEqual(["(1), (2)", "(A)", "(3)", "(4)"]);
  },
);

it("never gives a display the number of one it cannot draw or count", () => {
  const { tags } = open(
    raw`\begin{proof}
First \begin{align}${unread}\\b\label{b}\end{align}
then \begin{equation}${unread}\nonumber\label{c}\end{equation}
then \begin{equation}c\end{equation}.
\end{proof}`,
  );
  expect(tags()).toEqual(["(1), (2)", "", "(3)", "(4)"]);

  // The reader of numbers gives up inside the first display. What follows has no known number.
  const lost = open(
    raw`\begin{proof}\begin{equation}a\end{equation} \begin{align}b\odd\end{align} \begin{equation}c\tag{A}\end{equation} \begin{equation}d\label{d}\end{equation}\end{proof}`,
    raw`\newcommand{\odd}{\ifmmode\nonumber\fi\def\nonumber{}}`,
  );
  expect(lost.tags().filter((_, i) => i !== 1)).toEqual(["(1)", "(A)", "", ""]);
});

it("tags displays that the author's own commands open, hold or print", () => {
  const { tags } = open(
    raw`\begin{proof}Let
\be a\ee
and \both{\begin{equation}b\end{equation} or \begin{align}c&=d\\e&=f\end{align}}
and \law{x}
and \begin{equation}g\tag{A}\end{equation}.\end{proof}`,
    raw`\newcommand{\be}{\begin{equation}}\newcommand{\ee}{\end{equation}}
\newcommand{\both}[1]{both #1}
\newcommand{\law}[1]{\begin{equation}#1\end{equation}}`,
  );
  const shown = tags();
  expect(shown.slice(0, 3)).toEqual(["(1)", "(2)", ["(3)", "(4)"]]);
  // Visual does not count what `\law` prints.
  expect(shown.slice(3)).toEqual(["(A)", ""]);
});

it("numbers a display that starts in an earlier block where it starts", () => {
  const { tags } = open(
    raw`Text \be

a \ee then \begin{equation}b\tag{A}\end{equation} \begin{equation}c\end{equation}.`,
    raw`\newcommand{\be}{\begin{equation}}\newcommand{\ee}{\end{equation}}`,
  );
  expect(tags().slice(-3)).toEqual(["(A)", "(2)", "(3)"]);
});

describe.each(containers)("while editing a %s", (_name, wrap) => {
  const body = wrap(
    raw`\begin{equation}a\end{equation} and \begin{align}b&=c\\d&=e\tag{A}\end{align} and \[f\] or \begin{equation}g\end{equation}`,
  );
  const shown = ["(1)", ["(2)", "(A)"], "", "(3)", "(4)"];

  it("keeps each tag through typing, undo and redo", () => {
    const { paper, session, source, tags } = open(body);
    expect(tags()).toEqual(shown);
    let expected = source;
    const edits = [
      ["Let", "Let us say"],
      ["hold.", "hold!"],
      ["d", "dx"],
      [" or ", " o "],
      ["g", "gh"],
      ["Let us say", "L"],
    ] as const;
    const states = [source];
    for (const [from, to] of edits) {
      const word = from.trim();
      const holds = ({ text }: { text: string }) =>
        word.length > 1 ? text.includes(word) : text.trim() === word;
      const block = Array.from({ length: paper.length }, (_, i) => i).find((i) =>
        paper.block(i).fields.some(holds),
      )!;
      const field = paper.block(block).fields.findIndex(holds);
      const old = paper.block(block).fields[field]!.text;
      const next = old.replace(word, to.trim());
      expect(paper.replace(paper.revision, { block, field, caret: next.length }, next)).toBe(true);
      const before = session.source();
      expect(before.length).toBe(expected.length + next.length - old.length);
      expected = before;
      states.push(expected);
      expect(tags(), `${from} → ${to}`).toEqual(shown);
    }
    for (const state of states.slice(0, -1).toReversed()) {
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(state);
      expect(tags()).toEqual(shown);
    }
    for (const state of states.slice(1)) {
      expect(paper.history(true)).toBe(true);
      expect(session.source()).toBe(state);
      expect(tags()).toEqual(shown);
    }
  });
});

// A list does not remove a display together with the text around it.
const flowing = containers.filter(([name]) => !/^(?:itemize|enumerate)$/u.test(name));
describe.each(flowing)("when a %s loses a display", (_name, wrap) => {
  const two = wrap(raw`\begin{equation}a\end{equation} and \begin{align}b&=c\\d&=e\end{align}`);
  const before = ["(1)", ["(2)", "(3)"], "(4)"];
  /** The point just before or after a word, in whichever block holds it. */
  const point = ({ paper }: ReturnType<typeof open>, word: string, after: boolean) => {
    for (let block = 0; block < paper.length; block++) {
      const field = paper.block(block).fields.findIndex(({ text }) => text.includes(word));
      if (field < 0) continue;
      const { text } = paper.block(block).fields[field]!;
      return { block, field, caret: text.indexOf(word) + (after ? word.length : 0) };
    }
    throw new Error(word);
  };

  it("counts again after removing one, and after undoing that", () => {
    const f = open(two);
    const { paper, session, source, tags } = f;
    expect(tags()).toEqual(before);
    expect(
      paper.replaceSelection!(paper.revision, point(f, "Let", true), point(f, "and", false), " "),
    ).toBe(true);
    const removed = session.source();
    expect(removed).not.toContain(raw`\begin{equation}a`);
    const after = [["(1)", "(2)"], "(3)"];
    expect(tags()).toEqual(after);
    for (const [redo, text, shown] of [
      [false, source, before],
      [true, removed, after],
      [false, source, before],
    ] as const) {
      expect(paper.history(redo)).toBe(true);
      expect(session.source()).toBe(text);
      expect(tags()).toEqual(shown);
    }
  });
});

it("renumbers a container when an equation before it goes", () => {
  const f = open(
    raw`\begin{equation}a\end{equation}

Before \begin{equation}b\end{equation} after.

\begin{itemize}\item Let \begin{align}c&=d\\e&=f\end{align} hold.\end{itemize}

\begin{proof}So \begin{equation}g\end{equation}.\end{proof}`,
  );
  const { paper, session, source, tags } = f;
  const before = ["(1)", "(2)", ["(3)", "(4)"], "(5)", "(6)"];
  expect(tags()).toEqual(before);
  const at = (word: string) => {
    const block = Array.from({ length: paper.length }, (_, i) => i).find((i) =>
      paper.block(i).fields.some(({ text }) => text.includes(word)),
    )!;
    return { block, field: 0, caret: 0 };
  };
  const from = { ...at("Before"), caret: "Before".length };
  expect(paper.replaceSelection!(paper.revision, from, at("after"), " ")).toBe(true);
  expect(tags()).toEqual(["(1)", ["(2)", "(3)"], "(4)", "(5)"]);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(tags()).toEqual(before);
});

it("edits the words and equations of a top-level group without opening it", () => {
  const f = open(raw`\begin{subequations}\label{all}
\begin{align}a&=b\\c&=d\end{align}
and also
\begin{equation}g\end{equation}
\end{subequations}`);
  const { paper, session, source, tags } = f;
  const shown = [["(1a)", "(1b)"], "(1c)", "(2)"];
  expect(tags()).toEqual(shown);
  expect(paper.block(0).richParagraph).toBe(true);
  const states = [source];
  for (const [from, to] of [
    ["also", "then"],
    ["c", "cx"],
    ["g", "g+1"],
  ] as const) {
    const field = paper
      .block(0)
      .fields.findIndex(({ text, math }) => (math ? text === from : text.includes(from)));
    const text = paper.block(0).fields[field]!.text.replace(from, to);
    expect(paper.replace(paper.revision, { block: 0, field, caret: text.length }, text)).toBe(true);
    expect(tags()).toEqual(shown);
    states.push(session.source());
  }
  expect(states.at(-1)).toBe(
    source.replace("also", "then").replace("\\\\c", "\\\\cx").replace("}g\\end", "}g+1\\end"),
  );
  // A paragraph can end inside the group, but no edit takes one of its delimiters.
  const field = paper.block(0).fields.findIndex(({ text }) => text.includes("then"));
  const caret = paper.block(0).fields[field]!.text.indexOf("then");
  const at = { block: 0, field, caret };
  const outside = { block: 1, field: 0, caret: 1 };
  expect(paper.replaceSelection!(paper.revision, at, outside, "")).toBe(false);
  expect(paper.transform!(paper.revision, at, caret, "split")).toBe(true);
  states.push(session.source());
  expect(states.at(-1)).toBe(states.at(-2)!.replace("and then", "and \n\nthen"));
  expect(paper.length).toBe(2);
  expect(tags()).toEqual(shown);
  for (const state of states.slice(0, -1).toReversed()) {
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(state);
    expect(tags()).toEqual(shown);
  }
});
