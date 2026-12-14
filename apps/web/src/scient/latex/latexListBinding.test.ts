import { expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

function items(node: JSONContent): JSONContent[] {
  return node.type === "listItem" ? [node] : (node.content ?? []).flatMap(items);
}
const source = String.raw`\documentclass{beamer}
\begin{document}
\begin{frame}
\begin{itemize}
\item<2->[Name] A \only<+->{AX} tail
\item Next
\end{itemize}
\end{frame}
\end{document}`;

it.each([
  ["one item", ["AX"]],
  ["two items", ["AX", "Next"]],
])("adopts the accepted ranges after changing %s inside a frame", (_case, words) => {
  const projection = projectLatexVisualDocument(source);
  const next = structuredClone(projection.content);
  function edit(node: JSONContent) {
    if (node.text && words.includes(node.text)) node.text += " extended";
    node.content?.forEach(edit);
  }
  edit(next);
  const saved = applyLatexVisualDocumentChange(source, projection, next)!;
  const expected = words.reduce((text, word) => text.replace(word, word + " extended"), source);
  expect(saved.source).toBe(expected);
  const ranges = (doc: JSONContent) => items(doc).map((item) => item.attrs?.sourceMeta);
  expect(ranges(saved.projection.content)).toEqual(
    ranges(projectLatexVisualDocument(expected).content),
  );
  expect(ranges(saved.projection.content)).not.toEqual(ranges(projection.content));
});
