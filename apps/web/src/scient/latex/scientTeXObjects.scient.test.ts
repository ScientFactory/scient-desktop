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
it("keeps a subreference and drawing verbatim when editing the second panel", () => {
  const projection = projectLatexVisualDocument(source);
  const edited = structuredClone(projection.content);
  const figure = edited.content!.find((n) => n.attrs?.kind === "figureLayout");
  expect(figure?.attrs?.sourceMeta?.captionLocked).toBe(true);
  expect(figure?.attrs?.items).toHaveLength(2);
  figure!.attrs!.items[1].caption = "Other.";
  const changed = applyLatexVisualDocumentChange(source, projection, edited);
  expect(changed?.projection.source).toBe(source.replace("{Two.}", "{Other.}"));
  figure!.attrs!.caption = "Wrong";
  expect(applyLatexVisualDocumentChange(source, projection, edited)).toBeNull();
});

it("edits only the caption lead and keeps the original panel target", () => {
  const original = projectLatexVisualDocument(source);
  const changed = structuredClone(original.content);
  const figure = changed.content!.find((n) => n.attrs?.kind === "figureLayout")!;
  const caption = String(figure.attrs!.caption);
  figure.attrs!.caption = "Also " + caption;
  expect(applyLatexVisualDocumentChange(source, original, changed)?.projection.source).toBe(
    source.replace("See panel", "Also See panel"),
  );
  for (const invalid of [
    caption.replace("one", "two"),
    caption.replace("~", " "),
    "\\input{bad}" + caption,
  ]) {
    figure.attrs!.caption = invalid;
    expect(applyLatexVisualDocumentChange(source, original, changed)).toBeNull();
  }
});
