import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const list = (items: string) =>
  `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n${items}\n\\end{itemize}\n\\end{document}\n`;
const text = (value: string): JSONContent =>
  value ? { type: "paragraph", content: [{ type: "text", text: value }] } : { type: "paragraph" };

/** Writes `source` after `edit` changes its first list's items. */
const edited = (source: string, edit: (items: JSONContent[]) => JSONContent[]) => {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content);
  const at = content.content!.findIndex((node) => node.type === "bulletList");
  content.content![at] = {
    ...content.content![at]!,
    content: edit(content.content![at]!.content!),
  };
  return applyLatexVisualDocumentChange(source, projection, content)?.source;
};
const children = (source: string) =>
  projectLatexVisualDocument(source)
    .content.content!.find((node) => node.type === "bulletList")!
    .content!.map((item) => item.content!.map((child) => child.content?.[0]?.text ?? ""));

describe("a list item always has its first slot", () => {
  it("keeps the slot a cleared first paragraph leaves, and typing fills it", () => {
    const cleared = edited(list("\\item Mid\n\n  Last."), ([item]) => [
      { ...item!, content: [text(""), item!.content![1]!] },
    ]);
    expect(cleared).toBe(list("\\item \n\n  Last."));
    expect(children(cleared!)).toEqual([["", "Last."]]);
    const typed = edited(cleared!, ([item]) => [
      { ...item!, content: [text("New"), item!.content![1]!] },
    ]);
    expect(typed).toBe(list("\\item New\n\n  Last."));
  });
});

describe("Enter in an item of several paragraphs moves each one with its gap", () => {
  const split = (source: string) =>
    edited(source, ([item]) => [
      { ...item!, content: [item!.content![0]!] },
      { ...item!, content: [text("New"), ...item!.content!.slice(1)] },
    ]);
  it.each([
    ["\\item First.\n\n  Last.", "\\item First.\n\\item New\n\n  Last."],
    ["\\item First.\n\n% keep\n  Last.", "\\item First.\n\\item New\n\n% keep\n  Last."],
    ["\\item First.\n\n  Mid\n\n  Last.", "\\item First.\n\\item New\n\n  Mid\n\n  Last."],
  ])("%j", (original, written) => {
    expect(split(list(original))).toBe(list(written));
  });

  it("writes the new item's own empty paragraph as its first slot until it has text", () => {
    const source = list("\\item First.\n\n% keep\n  Last.");
    const pending = edited(source, ([item]) => [
      { ...item!, content: [item!.content![0]!] },
      { ...item!, content: item!.content!.slice(1) },
    ]);
    expect(pending).toBe(list("\\item First.\n\\item % keep\n  Last."));
    expect(
      edited(pending!, (items) => [
        items[0]!,
        { ...items[1]!, content: [text("New"), ...items[1]!.content!] },
      ]),
    ).toBe(list("\\item First.\n\\item New\n\n% keep\n  Last."));
  });
});

describe("clearing a paragraph of an item keeps the other bytes", () => {
  it.each([
    ["\\item First.\n\n% keep\n  Mid\n\n  Last.", "\\item First.\n\n% keep\n  Last."],
    ["\\item First.\n\n  Mid%\n\n  Last.", "\\item First.\n\n  Last."],
  ])("%j", (original, written) => {
    expect(
      edited(list(original), ([item]) => [
        { ...item!, content: [item!.content![0]!, item!.content![2]!] },
      ]),
    ).toBe(list(written));
  });
});
