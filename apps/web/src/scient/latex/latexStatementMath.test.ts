/**
 * Maths inside theorems and proofs: a formula outside the editor's maths set no longer turns the
 * whole statement into raw source. Only that formula is locked; the statement stays editable.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { openWhole, edited as editedDocument, walk as all } from "./latexVisualDocument.testkit";
import { latexMathNodeSource } from "./latexClipboard";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const r = String.raw;
const document = (body: string) => `\\documentclass{article}
\\usepackage{amsmath,amsthm,bbm}
\\newtheorem{theorem}{Theorem}
\\newtheorem{lemma}[theorem]{Lemma}
\\newtheorem*{remark*}{Remark}
\\begin{document}
${body}
\\end{document}
`;

const edited = (source: string, action: (nodes: JSONContent[]) => void) =>
  editedDocument(source, (content) => action(all(content)));

const text = (nodes: JSONContent[], start: string) =>
  nodes.find((node) => node.text?.startsWith(start) === true)!;

const statements = r`\begin{lemma}[Indicator]\label{lem:ind}
Let $\mathbbm{1}_A$ be the indicator of $A \subseteq X$. Then
\[
  \mathbb{E}\,\mathbbm{1}_A = \mu(A).
\]
\end{lemma}

\begin{proof}
Write $\mathbbm{1}_A(x) = 1$ for $x \in A$ and
\begin{equation}\label{eq:int}
  \int_X f \, d\mu = 0.
\end{equation}
\end{proof}

\begin{remark*}
Here $\smashoperator{\sum_{i \in I}} a_i$ is finite.
\end{remark*}

A closing paragraph.`;

describe("maths inside statements", () => {
  it("edits a split proof and keeps a substack's print-only spacing and label", () => {
    const input = document(r`\begin{proof}
\begin{equation}\begin{split}A&\lhd B\\C&\unrhd D\end{split}\end{equation}
\begin{align}
f &= \sum_{\substack{i\\\cdot\vspace{-2pt}\\j}} x_i \label{eq:a}\\
  &= y
\end{align}
\end{proof}`);
    for (const [index, before, after] of [
      [0, "B", "B7"],
      [1, "x_i", "x_k"],
    ] as const) {
      expect(
        edited(input, (nodes) => {
          const attrs = nodes.filter((n) => n.type === "latexDisplayMath")[index]!.attrs!;
          expect(attrs.locked || attrs.lockedSource).toBeFalsy();
          expect(attrs.tex).not.toContain("\\vspace");
          attrs.tex = attrs.tex.replace(before, after);
        }),
      ).toBe(input.replace(before, after));
    }
    expect(
      edited(input, (nodes) => {
        const attrs = nodes.filter((n) => n.type === "latexDisplayMath")[1]!.attrs!;
        attrs.tex = attrs.tex.replace("\\cdot\\\\j", "k");
      }),
    ).toBeNull();
  });

  const source = document(statements);

  it("opens every statement without raw source and locks only the unsupported formulas", () => {
    const projection = openWhole(source);
    expect(projection.content.content!.map((node) => node.type)).toEqual([
      "latexScientific",
      "latexScientific",
      "latexScientific",
      "paragraph",
    ]);
    const math = all(projection.content).filter((node) => /Math$/u.test(node.type ?? ""));
    expect(math.map((node) => [node.attrs?.tex, node.attrs?.locked === true])).toEqual([
      [r`\mathbbm{1}_A`, true],
      [r`A \subseteq X`, false],
      [r`\mathbb{E}\,\mathbbm{1}_A = \mu(A).`, true],
      [r`\mathbbm{1}_A(x) = 1`, true],
      [r`x \in A`, false],
      [r`\int_X f \, d\mu = 0.`, false],
      [r`\smashoperator{\sum_{i \in I}} a_i`, true],
    ]);
  });

  it("saves an unchanged document byte for byte", () => {
    expect(edited(source, () => {})).toBe(source);
  });

  it("edits prose beside a locked formula and changes only those bytes", () => {
    expect(
      edited(source, (nodes) => {
        const words = text(nodes, " be the indicator");
        words.text = words.text!.replace("indicator", "characteristic function");
      }),
    ).toBe(source.replace("be the indicator", "be the characteristic function"));
    expect(
      edited(source, (nodes) => {
        const words = text(nodes, " is finite");
        words.text = " is bounded.";
      }),
    ).toBe(source.replace("is finite.", "is bounded."));
  });

  it("edits a supported formula in the same statement narrowly", () => {
    expect(
      edited(source, (nodes) => {
        nodes.find((node) => node.attrs?.tex === r`x \in A`)!.attrs!.tex = r`x \notin A`;
      }),
    ).toBe(source.replace(r`$x \in A$`, r`$x \notin A$`));
  });

  it("leaves every statement byte for byte when a neighbouring paragraph changes", () => {
    expect(
      edited(source, (nodes) => {
        text(nodes, "A closing").text = "A final paragraph.";
      }),
    ).toBe(source.replace("A closing paragraph.", "A final paragraph."));
  });

  it("refuses a change to a locked formula but allows removing it", () => {
    expect(
      edited(source, (nodes) => {
        nodes.find((node) => node.attrs?.locked === true)!.attrs!.tex = r`\mathbbm{1}_B`;
      }),
    ).toBeNull();
    expect(
      edited(source, (nodes) => {
        const paragraph = nodes.find((node) =>
          node.content?.some((child) => child.attrs?.tex === r`\smashoperator{\sum_{i \in I}} a_i`),
        )!;
        paragraph.content = [{ type: "text", text: "Here the sum is finite." }];
      }),
    ).toBe(
      source.replace(
        r`Here $\smashoperator{\sum_{i \in I}} a_i$ is finite.`,
        "Here the sum is finite.",
      ),
    );
  });
});

describe("a locked formula cannot change in place", () => {
  const source = document(r`\begin{theorem}AB $\mathbbm{1}$ CD.\end{theorem}`);
  const locked = (nodes: JSONContent[]) => nodes.find((node) => node.attrs?.locked === true)!;
  const paragraph = (nodes: JSONContent[]) =>
    nodes.find((node) => node.content?.some((child) => child.attrs?.locked === true))!;

  it("refuses pasting another formula over it", () => {
    expect(
      edited(source, (nodes) => {
        const owner = paragraph(nodes);
        owner.content = owner.content!.map((child) =>
          child.attrs?.locked === true
            ? { type: "latexInlineMath", attrs: { tex: "z", wrapper: "dollar" } }
            : child,
        );
      }),
    ).toBeNull();
  });

  it("refuses a wrapper change even when the formula keeps its lock", () => {
    expect(
      edited(source, (nodes) => {
        locked(nodes).attrs!.wrapper = "paren";
      }),
    ).toBeNull();
  });

  it("refuses turning a locked multline into align", () => {
    const display = document(r`\begin{theorem}Text
\begin{multline}\mathbbm{1}\\x\end{multline}
\end{theorem}`);
    expect(
      edited(display, (nodes) => {
        locked(nodes).attrs!.environment = "align";
      }),
    ).toBeNull();
  });

  it("allows deleting it alone or with the text around it", () => {
    expect(
      edited(source, (nodes) => {
        // ProseMirror joins the text on both sides once the formula is gone.
        paragraph(nodes).content = [{ type: "text", text: "AB  CD." }];
      }),
    ).toBe(source.replace(r`AB $\mathbbm{1}$ CD.`, "AB  CD."));
    expect(
      edited(source, (nodes) => {
        paragraph(nodes).content = [{ type: "text", text: "Q CD." }];
      }),
    ).toBe(source.replace(r`AB $\mathbbm{1}$ CD.`, "Q CD."));
  });
});

describe("copying a locked display from a statement", () => {
  const display = r`\begin{multline}  \mathbbm{1}\\x   \end{multline}`;
  const source = document(r`\begin{theorem}Text
${display}
\end{theorem}`);

  it("gives the display as written, padding included", () => {
    const node = all(projectLatexVisualDocument(source).content).find(
      (candidate) => candidate.type === "latexDisplayMath",
    )!;
    expect(node.attrs?.locked).toBe(true);
    expect(latexMathNodeSource(node.attrs!, true)).toBe(display);
    expect(
      edited(source, (nodes) => {
        nodes.find((candidate) => candidate.text === "Text")!.text = "Texts";
      }),
    ).toBe(source.replace("Text\n", "Texts\n"));
  });
});

describe("a locked formula in a nested proof", () => {
  const source = document(
    r`\begin{theorem}Outside.\begin{proof}Inside $\mathbbm{1}$.\end{proof}\end{theorem}`,
  );

  it("leaves the prose at both levels editable", () => {
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expect(
      edited(source, (nodes) => {
        text(nodes, "Outside").text = "OutsideX.";
      }),
    ).toBe(source.replace("Outside.", "OutsideX."));
    expect(
      edited(source, (nodes) => {
        text(nodes, "Inside").text = "InsideX ";
      }),
    ).toBe(source.replace("Inside $", "InsideX $"));
  });

  it("still refuses a change to the nested formula", () => {
    expect(
      edited(source, (nodes) => {
        nodes.find((node) => node.attrs?.locked === true)!.attrs!.tex = r`\mathbbm{2}`;
      }),
    ).toBeNull();
  });
});
