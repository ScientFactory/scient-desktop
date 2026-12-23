import { expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

function edit(body: string, change: (node: JSONContent) => void, preamble = "") {
  const source =
    "\\documentclass{article}\n" + preamble + "\n\\begin{document}\n" + body + "\n\\end{document}";
  const doc = projectLatexVisualDocument(source);
  const content = structuredClone(doc.content);
  expect(doc.rawBlocks).toBe(0);
  change(content.content![0]!);
  const next = applyLatexVisualDocumentChange(source, doc, content, {});
  if (!next) return null;
  expect(projectLatexVisualDocument(next.source).rawBlocks).toBe(0);
  return next.source.slice(source.indexOf(body), -"\n\\end{document}".length);
}

it("edits a printed heading while retaining its independent PDF bookmark", () => {
  const title = "\\section{Groups in \\texorpdfstring{$S_n$}{Sn}}";
  expect(
    edit(title, (node) => {
      expect(node.type).toBe("heading");
      node.content![0]!.text = "Actions in ";
    }),
  ).toBe(title.replace("Groups", "Actions"));
  expect(
    edit(title, (node) => {
      node.content![1]!.attrs!.tex = "S_m";
    }),
  ).toBe(title.replace("S_n", "S_m"));
  expect(
    edit(title, (node) => {
      node.content![0]!.text = "Actions in ";
      node.content![1]!.attrs!.tex = "S_m";
    }),
  ).toBe(title.replace("Groups", "Actions").replace("S_n", "S_m"));
});

it("edits a reference while retaining its header and original keys", () => {
  const refs =
    "\\begin{thebibliography}{9}\\raggedright\n\\bibitem{x} First.\n\\end{thebibliography}";
  expect(
    edit(refs, ({ attrs }) => {
      attrs!.items[0].body = "Revised.";
    }),
  ).toBe(refs.replace("First", "Revised"));
});

const table = String.raw`\begin{floattable}
\begin{deluxetable}{cc}
\tablecaption{Data. \label{tab:x}}
\tablehead{\colhead{parameter} & \colhead{prior}}
\startdata
$x$ & $y$ \\
\enddata
\end{deluxetable}
\end{floattable}`.replaceAll("\n", "\r\n");

it("patches AASTeX heading, caption and formula cells without replacing table markup", () => {
  expect(
    edit(table, ({ attrs }) => {
      expect(attrs!.kind).toBe("table");
      attrs!.rows[0][0] = "quantity";
      attrs!.rows[1][1] = "$z$";
      attrs!.caption = "Results.";
    }),
  ).toBe(table.replace("parameter", "quantity").replace("$y$", "$z$").replace("Data.", "Results."));
  expect(
    edit(table, ({ attrs }) => {
      attrs!.rows.push(["", ""]);
    }),
  ).toBeNull();
});

it("maps repeated paths to distinct arguments of a two-panel image command", () => {
  const preamble = String.raw`\newcommand{\twoplots}[2]{\begin{center}
\includegraphics[width=0.5\textwidth]{#1}
\includegraphics[width=0.5\textwidth]{#2}
\end{center}}`;
  const body =
    "\\begin{figure}\n\\twoplots{a}{a}\n\\caption{Value $x$}\\label{fig:x}\n\\end{figure}";
  expect(
    edit(
      body,
      ({ attrs }) => {
        expect(attrs!.sourceMeta.pairedImages).toBe(true);
        attrs!.items[1].path = "b";
      },
      preamble,
    ),
  ).toBe(body.replace("{a}{a}", "{a}{b}"));
  expect(
    edit(
      body,
      ({ attrs }) => {
        attrs!.caption = "Changed";
      },
      preamble,
    ),
  ).toBeNull();
});

it("requires a literal caption formatter and a standard figure float", () => {
  const preamble = String.raw`\makeatletter
\newcommand{\@makefigcaption}[2]{\vspace{10pt}{#1.--- #2\par}}
\renewcommand{\figure}{\let\@makecaption\@makefigcaption\@float{figure}}
\makeatother`;
  const body = "\\begin{figure}\n\\includegraphics{a}\n\\caption{Old}\\end{figure}";
  expect(
    edit(
      body,
      ({ attrs }) => {
        attrs!.caption = "New";
      },
      preamble,
    ),
  ).toBe(body.replace("Old", "New"));
  for (const invalid of [
    preamble.replace("#2", "\\input{other}"),
    preamble.replace("@float{figure}", "@float{table}"),
    preamble.replace("\\@makefigcaption\\@float", "\\unknown\\@float"),
  ]) {
    const source =
      "\\documentclass{article}\n" + invalid + "\n\\begin{document}\n" + body + "\n\\end{document}";
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(1);
  }
});

it.each([false, true])(
  "edits figure fields while retaining the image wrapper, macro %s",
  (macro) => {
    const definition = String.raw`\newcommand{\exampleplot}[1]{%
\begin{center}%
\includegraphics[width=0.5\textwidth]{#1}%
\end{center}%
}`;
    const figure =
      "\\begin{figure}[!htbp]\n" +
      (macro ? "\\exampleplot{old}" : "\\begin{center}\n\\includegraphics{old}\n\\end{center}") +
      "\n\\caption{Before}\\label{fig:a}\n\\end{figure}";
    expect(
      edit(
        figure,
        ({ attrs }) => {
          expect(attrs!.kind).toBe("figure");
          attrs!.path = "new";
          attrs!.caption = "After";
          attrs!.label = "fig:b";
        },
        definition,
      ),
    ).toBe(figure.replace("old", "new").replace("Before", "After").replace("fig:a", "fig:b"));
    if (macro) {
      expect(
        edit(
          figure,
          ({ attrs }) => {
            attrs!.figureWidth = "1";
          },
          definition,
        ),
      ).toBeNull();
      const custom =
        definition.replace("{#1}", "{prefix-#1}") +
        "\n\\begin{document}\n" +
        figure +
        "\n\\end{document}";
      expect(
        projectLatexVisualDocument(custom).blocks.some((b) => b.node.attrs?.sourceMeta?.imageAlias),
      ).toBe(false);
    }
  },
);
