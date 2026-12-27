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

const title = "\\section{Groups in \\texorpdfstring{$S_n$}{Sn}}";
const refs =
  "\\begin{thebibliography}{9}\\raggedright\n\\bibitem{x} First.\n\\end{thebibliography}";
const table = String.raw`\begin{floattable}
\begin{deluxetable}{cc}
\tablecaption{Data. \label{tab:x}}
\tablehead{\colhead{parameter} & \colhead{prior}}
\startdata
$x$ & $y$ \\
\enddata
\end{deluxetable}
\end{floattable}`.replaceAll("\n", "\r\n");

const twoPlots = String.raw`\newcommand{\twoplots}[2]{\begin{center}
\includegraphics[width=0.5\textwidth]{#1}
\includegraphics[width=0.5\textwidth]{#2}
\end{center}}`;
const pair = "\\begin{figure}\n\\twoplots{a}{a}\n\\caption{Value $x$}\\label{fig:x}\n\\end{figure}";
const captionSetup = String.raw`\makeatletter
\newcommand{\@makefigcaption}[2]{\vspace{10pt}{#1.--- #2\par}}
\renewcommand{\figure}{\let\@makecaption\@makefigcaption\@float{figure}}
\makeatother`;
const captioned = "\\begin{figure}\n\\includegraphics{a}\n\\caption{Old}\\end{figure}";
const examplePlot = String.raw`\newcommand{\exampleplot}[1]{%
\begin{center}%
\includegraphics[width=0.5\textwidth]{#1}%
\end{center}%
}`;
const figure = (image: string) =>
  "\\begin{figure}[!htbp]\n" + image + "\n\\caption{Before}\\label{fig:a}\n\\end{figure}";
const plotted = figure("\\exampleplot{old}");
const centered = figure("\\begin{center}\n\\includegraphics{old}\n\\end{center}");
const renamed = (source: string) =>
  source.replace("old", "new").replace("Before", "After").replace("fig:a", "fig:b");
const rename = ({ attrs }: JSONContent) => {
  expect(attrs!.kind).toBe("figure");
  Object.assign(attrs!, { path: "new", caption: "After", label: "fig:b" });
};

it.each<[string, string, string, (node: JSONContent) => void, string | null]>([
  [
    "heading words beside an independent bookmark",
    title,
    "",
    (node) => {
      expect(node.type).toBe("heading");
      node.content![0]!.text = "Actions in ";
    },
    title.replace("Groups", "Actions"),
  ],
  [
    "heading words and math beside an independent bookmark",
    title,
    "",
    ({ content }) => {
      content![0]!.text = "Actions in ";
      content![1]!.attrs!.tex = "S_m";
    },
    title.replace("Groups", "Actions").replace("S_n", "S_m"),
  ],
  [
    "a reference under its header and key",
    refs,
    "",
    ({ attrs }) => {
      attrs!.items[0].body = "Revised.";
    },
    refs.replace("First", "Revised"),
  ],
  [
    "AASTeX heading, caption and formula cells",
    table,
    "",
    ({ attrs }) => {
      expect(attrs!.kind).toBe("table");
      attrs!.rows[0][0] = "quantity";
      attrs!.rows[1][1] = "$z$";
      attrs!.caption = "Results.";
    },
    table.replace("parameter", "quantity").replace("$y$", "$z$").replace("Data.", "Results."),
  ],
  [
    "the second of two equal image paths",
    pair,
    twoPlots,
    ({ attrs }) => {
      expect(attrs!.sourceMeta.pairedImages).toBe(true);
      attrs!.items[1].path = "b";
    },
    pair.replace("{a}{a}", "{a}{b}"),
  ],
  [
    "a caption under a literal caption formatter",
    captioned,
    captionSetup,
    ({ attrs }) => {
      attrs!.caption = "New";
    },
    captioned.replace("Old", "New"),
  ],
  ["figure fields around an image macro", plotted, examplePlot, rename, renamed(plotted)],
  ["figure fields around a centered image", centered, "", rename, renamed(centered)],
  [
    "an added AASTeX row",
    table,
    "",
    ({ attrs }) => {
      attrs!.rows.push(["", ""]);
    },
    null,
  ],
  [
    "a caption holding math the field would drop",
    pair,
    twoPlots,
    ({ attrs }) => {
      attrs!.caption = "Changed";
    },
    null,
  ],
  [
    "a width the image macro fixes",
    plotted,
    examplePlot,
    ({ attrs }) => {
      attrs!.figureWidth = "1";
    },
    null,
  ],
])("edits %s in place, or refuses", (_name, body, preamble, change, expected) => {
  expect(edit(body, change, preamble)).toBe(expected);
});

it.each([
  [
    "a caption formatter that reads a file",
    captionSetup.replace("#2", "\\input{other}"),
    captioned,
  ],
  [
    "a figure that floats as a table",
    captionSetup.replace("@float{figure}", "@float{table}"),
    captioned,
  ],
  [
    "an unknown caption formatter",
    captionSetup.replace("\\@makefigcaption\\@float", "\\unknown\\@float"),
    captioned,
  ],
  ["an image macro that changes its path", examplePlot.replace("{#1}", "{prefix-#1}"), plotted],
])("does not offer the fields of %s", (_name, preamble, body) => {
  const { blocks } = projectLatexVisualDocument(
    "\\documentclass{article}\n" + preamble + "\n\\begin{document}\n" + body + "\n\\end{document}",
  );
  expect(blocks.map(({ node }) => node.type)).toEqual(["latexRawBlock"]);
});
