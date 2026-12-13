import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

function change(body: string, edit: (blocks: JSONContent[]) => JSONContent[]) {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  const content = edit(structuredClone(projection.content.content ?? []));
  return applyLatexVisualDocumentChange(source, projection, { type: "doc", content })?.source;
}
/** Shift-Tab or Backspace on the only item: its paragraph replaces the list. */
const lift = (body: string) =>
  change(body, ([list, ...rest]) => [...list!.content![0]!.content!, ...rest]);
const toBullets = (body: string) =>
  change(body, ([list, ...rest]) => [{ type: "bulletList", content: list!.content! }, ...rest]);

describe("a label numbered by a heading or item", () => {
  const listed = "\\begin{enumerate}\n\\item Alpha\\label{s}\n\\end{enumerate}";

  it("keeps its number while a reference prints it, on every route", () => {
    // The review's probes: Shift-Tab, Backspace and bullets all wrote the label without a number.
    expect(lift(`${listed}\n\nSee \\ref{s}.`)).toBeUndefined();
    expect(toBullets(`${listed}\n\nSee \\ref{s}.`)).toBeUndefined();
    expect(lift(`${listed}\n\nSee \\eqref{s} and \\pageref{s}.`)).toBeUndefined();
    // Typing beside it is not a change of its number.
    expect(
      change(`${listed}\n\nSee \\ref{s}.`, ([list, see]) => {
        list!.content![0]!.content![0]!.content![0]!.text = "Alphas";
        return [list!, see!];
      }),
    ).toBe(document(`${listed.replace("Alpha", "Alphas")}\n\nSee \\ref{s}.`));
  });

  it("goes with its text when nothing refers to it", () => {
    expect(lift(`${listed}\n\nNext.`)).toBe(document("Alpha\\label{s}\n\nNext."));
  });
});
