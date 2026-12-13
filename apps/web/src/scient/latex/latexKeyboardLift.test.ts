import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { latexKeyboardLiftChange } from "./latexKeyboardLift";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** The document's blocks after `change`, through the keyboard lift. */
function lift(body: string, change: (blocks: JSONContent[]) => JSONContent[]) {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  const content = change(projection.content.content ?? []);
  return latexKeyboardLiftChange({ projection, setup: source }, { type: "doc", content });
}
/** Backspace at the start of a one-paragraph quote: the quote becomes its paragraph. */
const backspace = (body: string) =>
  lift(body, (blocks) =>
    blocks.flatMap((node) => (node.type === "blockquote" ? (node.content ?? []) : [node])),
  )?.source;
const kinds = (source: string | undefined) =>
  projectLatexVisualDocument(source ?? "").blocks.map((block) => block.node.type);

describe("Backspace lifting a quote", () => {
  it("lifts quoted prose as Paragraph does, keeping its bytes", () => {
    // The review's probe and its neighbours: italic, indent, a wrapped line, two spaces, a comment.
    for (const quoted of [
      "Alpha \\textit{B}",
      "  Alpha \\textit{B}",
      "Alpha\n\\textit{B}",
      "Alpha  \\textit{B}",
      "% keep\nAlpha \\textit{B}",
    ]) {
      const lifted = backspace(`Before.\n\\begin{quote}\n${quoted}\n\\end{quote}\nAfter.`);
      expect(lifted, quoted).toBe(document(`Before.\n\n${quoted}\n\nAfter.`));
      expect(kinds(lifted)).toEqual(["paragraph", "paragraph", "paragraph"]);
    }
  });

  it("stays apart from the paragraphs next to it", () => {
    // Without a blank line Alpha would join After, and Before too.
    expect(backspace("\\begin{quote}\nAlpha\n\\end{quote}\nAfter.")).toBe(
      document("Alpha\n\nAfter."),
    );
    expect(backspace("\\begin{quote}\nAlpha\n\\end{quote}\n\nAfter.")).toBe(
      document("Alpha\n\nAfter."),
    );
  });

  it("lifts the first paragraph of a longer quote and keeps the rest quoted", () => {
    const changed = lift("\\begin{quote}\nAlpha\n\nBeta\n\\end{quote}", ([quote]) => [
      quote!.content![0]!,
      { ...quote!, content: quote!.content!.slice(1) },
    ]);
    expect(changed?.source).toBe(document("Alpha\n\n\\begin{quote}\nBeta\n\\end{quote}"));
  });

  it("leaves other changes to the writer", () => {
    expect(lift("Alpha.\n\nBeta.", (blocks) => blocks.slice(1))).toBeUndefined();
    expect(
      lift("\\begin{quote}\nAlpha\n\\end{quote}", () => [
        { type: "paragraph", content: [{ type: "text", text: "Other" }] },
      ]),
    ).toBeUndefined();
  });
});
