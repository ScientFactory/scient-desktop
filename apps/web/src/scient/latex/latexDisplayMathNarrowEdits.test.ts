/**
 * An edit inside a display changes only the edited bytes of its body: the wrapper, its spacing,
 * line endings and the text around it stay as written, at paragraph level and inside lists.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { mathPlacementAttributes } from "./latexMathLayout";

const r = String.raw;
const document = (body: string) =>
  `\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n${body}\n\\end{document}\n`;

function edited(source: string, action: (content: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content) as JSONContent;
  action(content);
  const changed = applyLatexVisualDocumentChange(source, projection, content, {});
  if (changed)
    expect(applyDocumentSourcePatches(source, changed.edit.patches)).toBe(changed.source);
  return changed?.source ?? null;
}

function displays(content: JSONContent): JSONContent[] {
  const found: JSONContent[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "latexDisplayMath") found.push(node);
    node.content?.forEach(visit);
  };
  visit(content);
  return found;
}

describe("a body that matches its wrapper's name", () => {
  it.each([
    [r`\begin{displaymath}a\end{displaymath}`, r`\begin{displaymath}Z\end{displaymath}`],
    [r`\begin{multline}m\end{multline}`, r`\begin{multline}Z\end{multline}`],
  ])("edits %s", (body, expected) => {
    const source = document(body);
    expect(
      edited(source, (content) => {
        displays(content)[0]!.attrs!.tex = "Z";
      }),
    ).toBe(document(expected));
  });
});

describe("displays inside a list item", () => {
  it("keeps a multline's wrapper and the punctuation after it", () => {
    const source = document(
      r`\begin{itemize}\item A \begin{multline}x\\y\end{multline}.\end{itemize}`,
    );
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expect(
      edited(source, (content) => {
        displays(content)[0]!.attrs!.tex = r`Z\\y`;
      }),
    ).toBe(document(r`\begin{itemize}\item A \begin{multline}Z\\y\end{multline}.\end{itemize}`));
  });

  it("edits the second of two identical $$ displays and keeps both wrappers' spacing", () => {
    const source = document(r`\begin{itemize}
\item A $$  x $$ B $$ x   $$ C
\end{itemize}`);
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expect(
      edited(source, (content) => {
        displays(content)[1]!.attrs!.tex = "z";
      }),
    ).toBe(
      document(r`\begin{itemize}
\item A $$  x $$ B $$ z   $$ C
\end{itemize}`),
    );
  });

  it("keeps CRLF and tabs of an indented display in an item", () => {
    const source = document(
      "\\begin{itemize}\r\n\\item A\r\n\t\\begin{multline}\r\n\ta + b \\\\\r\n\t+ c\r\n\t\\end{multline}\r\n\\end{itemize}",
    );
    expect(
      edited(source, (content) => {
        const node = displays(content)[0]!;
        node.attrs!.tex = String(node.attrs!.tex).replace("+ c", "+ d");
      }),
    ).toBe(source.replace("+ c", "+ d"));
  });
});

// Re-check B6: the numbering toggle sets `environment` to the starred name (or back).
describe("toggling a display's numbering by its star", () => {
  const toggle = (content: JSONContent) => {
    const node = displays(content)[0]!;
    const environment = String(node.attrs!.environment);
    const next = environment.endsWith("*") ? environment.slice(0, -1) : `${environment}*`;
    Object.assign(
      node.attrs!,
      mathPlacementAttributes(String(node.attrs!.tex), environment, `environment:${next}`),
    );
  };

  it.each([
    [r`\begin{multline}x+y\\=z\end{multline}`],
    ["\\begin{multline}\r\n\t x+y \\\\\r\n\t=z  \r\n\\end{multline}"],
    [r`\begin{itemize}\item A \begin{multline}x+y\\=z\end{multline}.\end{itemize}`],
    [r`\begin{align*}  a&=b  \end{align*}`],
  ])("changes only the two stars of %s", (body) => {
    const source = document(body);
    const starred = (text: string) =>
      text.replace(/\{(multline|align)(\*?)\}/gu, (_, name: string, star: string) =>
        star ? `{${name}}` : `{${name}*}`,
      );
    expect(edited(source, toggle)).toBe(starred(source));
  });
});
