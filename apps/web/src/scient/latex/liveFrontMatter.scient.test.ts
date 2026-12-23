import { expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const source = String.raw`\documentclass{article}
\begin{document}
\begin{center}
Ada$^{1}$, Jo$^{2}$\\[6pt]
\end{center}
\begin{small}
$^{1}$North Campus

$^{2}$West Campus
\end{small}
\end{document}`;

it("keeps superscripts, line spacing and small paragraphs live through a name edit", () => {
  const projected = projectLatexVisualDocument(source);
  const next = structuredClone(projected.content);
  const [names, addresses] = next.content!;
  expect(names!.content![0]!.content!.map((n) => n.attrs?.name ?? n.type)).toEqual([
    "text",
    "latexInlineMath",
    "text",
    "latexInlineMath",
    "spacedBreak",
  ]);
  expect(addresses!.attrs?.layout.kind).toBe("small");
  expect(addresses!.content!.map((n) => n.type)).toEqual(["paragraph", "paragraph"]);
  names!.content![0]!.content![0]!.text = "Anne";
  expect(applyLatexVisualDocumentChange(source, projected, next)?.source).toBe(
    source.replace("Ada", "Anne"),
  );
  const updated = structuredClone(projected.content);
  updated.content![1]!.content![0]!.content!.at(-1)!.text = "Central Campus";
  expect(applyLatexVisualDocumentChange(source, projected, updated)?.source).toBe(
    source.replace("North Campus", "Central Campus"),
  );
});

it.each(["-2pt", "200pt", "\\unknown"])("keeps unsupported spacing %s in source", (length) => {
  const input = source.replace("6pt", length);
  const projection = projectLatexVisualDocument(input);
  expect(JSON.stringify(projection.content)).not.toContain("spacedBreak");
  expect(applyLatexVisualDocumentChange(input, projection, projection.content)?.source).toBe(input);
});
