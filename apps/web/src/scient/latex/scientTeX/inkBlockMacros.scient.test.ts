import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

it("projects repeated section macros without inventing editable source ranges", () => {
  const source = String.raw`\documentclass{article}
\usepackage{fancyhdr}
\pagestyle{fancy}
\fancyhead[R]{\bfseries\parttitle}
\newcommand{\parttitle}{}
\newcommand{\opening}[1]{%
  \renewcommand{\parttitle}{#1\quad Results}%
  \setcounter{section}{2}\setcounter{equation}{9}%
  \renewcommand{\theequation}{#1.\arabic{equation}}%
  \section{Evaluation}}
\newcommand{\results}{%
Some generated prose.
\begin{equation}
 x=1
\end{equation}
Additional prose.}
\begin{document}
\opening{A}

\results

Ordinary text.

\clearpage
\opening{B}

\results

After.
\end{document}`;
  const session = createScientexSession(source);
  const { paper } = session;
  const blocks = Array.from({ length: paper.length }, (_, i) => paper.block(i));
  expect(blocks.flatMap((b) => b.equationNumber ?? [])).toEqual(["(A.10)", "(B.10)"]);
  expect(blocks.flatMap((b) => b.heading?.number ?? [])).toEqual(["3", "3"]);
  expect(blocks.some((b) => b.protectedBlock)).toBe(false);
  const equations = blocks.flatMap((b, index) => (b.equationNumber ? [index] : []));
  for (const [page, firstBlock] of equations.entries()) {
    expect(paper.runningPage?.(page + 1, firstBlock).head[2]).toMatchObject({
      text: (page ? "B" : "A") + "\u2003Results",
      bold: true,
    });
  }
  const calls = [...source.matchAll(/^\\results$/gmu)];
  for (const [index, block] of equations.entries()) {
    for (const i of [block - 1, block, block + 1]) {
      expect(session.blockSource(i)).toMatchObject({
        from: calls[index]!.index,
        source: "\\results",
      });
      expect(paper.block(i).fields).toHaveLength(0);
    }
  }
  const block = blocks.findIndex((b) => b.fields[0]?.text === "After.");
  expect(paper.replace(0, { block, field: 0, caret: 6 }, "Later.")).toBe(true);
  expect(session.source()).toBe(source.replace("After.", "Later."));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("does not expand a recursive block or a call inside verbatim", () => {
  const source = String.raw`\documentclass{article}
\newcommand{\cycle}{\paragraph{Recursive}\cycle}
\newcommand{\bodytext}{\paragraph{Heading}Generated contents.}
\begin{document}
\cycle

\begin{verbatim}
\bodytext
\end{verbatim}
\end{document}`;
  const { paper } = createScientexSession(source);
  const blocks = Array.from({ length: paper.length }, (_, i) => paper.block(i));
  expect(blocks.some((b) => b.heading)).toBe(false);
  expect(JSON.stringify(blocks)).not.toContain("Generated contents.");
});
