import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { LATEX_BEAMER_MARK, latexEmptyWrapperNode } from "./latexBeamer";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const deck = (body: string) =>
  `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n${body}\n\\end{frame}\n\\end{document}\n`;
const article = (body: string) =>
  `\\documentclass{article}\n\\usepackage{xcolor}\n\\begin{document}\n${body}\n\\end{document}\n`;

function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}

/**
 * Saves `source` after the paragraph text `selected` was replaced by unmarked `typed`, or by
 * the piece of the overlay its first letter is in, as the editor leaves an emptied one.
 */
function replaced(source: string, selected: string, typed: string | "piece") {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content);
  const shown = (node: JSONContent) =>
    (node.content ?? []).map((child) => child.text ?? "\uFFFC").join("");
  const paragraph = walk(content).find(
    (node) => node.type === "paragraph" && shown(node).includes(selected),
  )!;
  const letters = (paragraph.content ?? []).flatMap((node) =>
    node.type === "text" ? [...node.text!].map((text) => ({ ...node, text })) : [node],
  );
  const at = shown(paragraph).indexOf(selected);
  const overlay = letters[at]!.marks?.find((mark) => mark.type === LATEX_BEAMER_MARK);
  paragraph.content = [
    ...letters.slice(0, at),
    ...(typed === "piece"
      ? [latexEmptyWrapperNode(overlay!, [])]
      : [...typed].map((text) => ({ type: "text", text }))),
    ...letters.slice(at + selected.length),
  ];
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}

describe("an edit across wrappers' edges", () => {
  it("deletes each wrapper's selected letters where they stand", () => {
    for (const [make, body, selected, typed, saved] of [
      [
        deck,
        "\\only<+->{A   aX}\\only<+->{YB   b}",
        "XY",
        "W",
        "\\only<+->{A   a}W\\only<+->{B   b}",
      ],
      [
        deck,
        "\\only<+->{A\n  aX}\\only<+->{YB\n b}",
        "XY",
        "",
        "\\only<+->{A\n  a}\\only<+->{B\n b}",
      ],
      [
        deck,
        "\\colorbox {red}  {AX}\\colorbox {red}  {YB}",
        "XY",
        "W",
        "\\colorbox {red}  {A}W\\colorbox {red}  {B}",
      ],
      [deck, "\\only<+->{A% keep\naX} after", "X ", "W", "\\only<+->{A% keep\na}Wafter"],
      [
        deck,
        "\\only<+->{AX}\n% keep\n\\only<+->{YB}",
        "X Y",
        "",
        "\\only<+->{A}% keep\n\\only<+->{B}",
      ],
      [deck, "\\only{AX}<+->\\only{YB}<+->", "XY", "", "\\only{A}<+->\\only{B}<+->"],
      [deck, "Before \\only<+->{High} after", "h ", "W", "Before \\only<+->{Hig}Wafter"],
      [
        article,
        "Before \\colorbox{red}{High} after",
        "h ",
        "W",
        "Before \\colorbox{red}{Hig}Wafter",
      ],
    ] as const)
      expect(replaced(make(body), selected, typed), body).toBe(make(saved));
  });

  it("removes a wrapper whose letters were all deleted with text outside it", () => {
    expect(replaced(deck("A \\only<2>{\\colorbox{red}{AX} two} end"), "AX two", "piece")).toBe(
      deck("A \\only<2>{} end"),
    );
    expect(replaced(article("A \\colorbox{red}{AX} tail"), "AX t", "")).toBe(article("A ail"));
  });
});
