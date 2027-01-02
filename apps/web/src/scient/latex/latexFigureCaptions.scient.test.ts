import { expect, it } from "vite-plus/test";
import { projectLatexVisualDocument, applyLatexVisualDocumentChange } from "./latexVisualDocument";

const source = String.raw`\documentclass{article}
\usepackage{tikz,subcaption}
\begin{document}
\begin{figure}[htbp]
\centering
\begin{subfigure}[b]{.53\linewidth}
\centering
\begin{tikzpicture}
\draw (0,0) -- (1,1);
\end{tikzpicture}
\caption{One.}\label{fig:one}
\end{subfigure}\hfill
\begin{subfigure}[b]{.44\linewidth}
\centering
\begin{tikzpicture}
\draw (0,0) -- (2,1);
\end{tikzpicture}
\caption{Two.}\label{fig:two}
\end{subfigure}
\caption{See panel~\subref{fig:one}.}
\label{fig:both}
\end{figure}
\end{document}`;
const lead = "See panel~\\subref{fig:one}.";

it.each<[string, { panel?: string; caption?: string }, string | null]>([
  ["the second panel's caption", { panel: "Other." }, source.replace("{Two.}", "{Other.}")],
  [
    "the words before a panel reference",
    { caption: "Also " + lead },
    source.replace("See panel", "Also See panel"),
  ],
  ["a caption without its reference", { caption: "Wrong" }, null],
  ["another reference target", { caption: lead.replace("one", "two") }, null],
  ["a loosened tie", { caption: lead.replace("~", " ") }, null],
  ["a blank line in a panel's caption", { panel: "Two\n\nparts." }, null],
  ["a file read into the caption", { caption: "\\input{bad}" + lead }, null],
])("keeps the drawings verbatim while editing %s, or refuses", (_name, edit, expected) => {
  const projection = projectLatexVisualDocument(source);
  const edited = structuredClone(projection.content);
  const { attrs } = edited.content!.find((n) => n.attrs?.kind === "figureLayout")!;
  expect(attrs!.sourceMeta?.captionLocked).toBe(true);
  expect(attrs!.items).toHaveLength(2);
  expect(attrs!.caption).toBe(lead);
  if (edit.panel) attrs!.items![1]!.caption = edit.panel;
  if (edit.caption) attrs!.caption = edit.caption;
  const changed = applyLatexVisualDocumentChange(source, projection, edited);
  expect(changed?.projection.source ?? null).toBe(expected);
});
