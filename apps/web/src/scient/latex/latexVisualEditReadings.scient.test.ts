import { expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange as apply,
  projectLatexVisualDocument as parse,
  latexVisualNodeSignature,
  type LatexVisualDocument,
} from "./latexVisualDocument";
import type { JSONContent } from "@tiptap/core";
const wrap = (body: string, pre = "") =>
  "\\documentclass{article}\r\n" + pre + "\\begin{document}\n" + body + "\r\n\\end{document}";
const twin = "Twin $\\frac{1}{2}$ here.";
const source = wrap(["Lead paragraph.", twin, twin, "Last."].join("\n\n"));
function reading(doc: LatexVisualDocument) {
  return {
    source: doc.source,
    raw: doc.rawBlocks,
    supported: doc.supportedBlocks,
    blocks: doc.blocks.map((b) => ({
      from: b.from,
      to: b.to,
      source: b.source,
      editable: b.editable,
      signature: latexVisualNodeSignature(b.sourceNode ?? b.node),
    })),
  };
}
function mutate(doc: LatexVisualDocument, i: number, fn: (n: JSONContent) => void) {
  const list = doc.content.content!.slice();
  const node = structuredClone(list[i]!);
  fn(node);
  list[i] = node;
  return { ...doc.content, content: list };
}
function check(doc: LatexVisualDocument, content: JSONContent, expected: string) {
  const result = apply(doc.source, doc, content, {
    rootSource: doc.source + "\n",
    setupSource: doc.source,
  });
  expect(result?.source).toBe(expected);
  expect(reading(result!.projection)).toEqual(reading(parse(expected)));
  return result!.projection;
}
const counted = wrap("Lead.\n\n\\stepcounter{page}\n\nAfter.");
const lead = (text: string) => [0, text, source.replace("Lead paragraph.", text)] as const;
const secondTwin = (value: string, from = source) =>
  [
    2,
    "\\frac{1}{" + value + "}",
    from.replace(twin + "\n\nLast", twin.replace("2", value) + "\n\nLast"),
  ] as const;
it.each<{
  name: string;
  start: string;
  steps: (readonly [block: number, value: string, expected: string])[];
  submitted?: boolean;
}>([
  {
    name: "a growing and shrinking lead",
    start: source,
    steps: ["Leadx", "Leadxy", "Leadxy café", "Leadxy café β", "Leadxy café"].map((word) =>
      lead(word + " paragraph."),
    ),
  },
  {
    name: "only the second of two equal formulas",
    start: source,
    steps: [secondTwin("27"), secondTwin("2"), secondTwin("27"), secondTwin("2")],
  },
  {
    name: "a paragraph beside a counter command",
    start: counted,
    steps: [[0, "Leadx.", counted.replace("Lead", "Leadx")]],
  },
  {
    name: "a repeated space, then without it",
    start: source,
    steps: [lead("Lead  paragraph."), lead("Lead paragraph.")],
  },
  {
    name: "again after adopting a submitted copy",
    start: source,
    submitted: true,
    steps: [lead("Leadx paragraph."), secondTwin("27", source.replace("Lead", "Leadx"))],
  },
])("agrees with a fresh reader after editing $name", ({ start, steps, submitted }) => {
  let doc = parse(start);
  for (const [block, value, expected] of steps) {
    const content = mutate(doc, block, (n) => {
      if (block === 0) n.content![0]!.text = value;
      else n.content![1]!.attrs!.tex = value;
    });
    const before = doc;
    doc = check(doc, submitted ? structuredClone(content) : content, expected);
    expect(doc.blocks[1]!.source).toBe(before.blocks[1]!.source);
    if (block === 2 && !submitted) {
      // A longer denominator moves the following block without rebuilding its node.
      expect(doc.blocks[1]).toBe(before.blocks[1]);
      expect(doc.blocks[3]!.node).toBe(before.blocks[3]!.node);
      expect(doc.blocks[3]!.from).toBe(
        before.blocks[3]!.from + expected.length - before.source.length,
      );
    }
  }
});
it("reads splits, joins and empty paragraphs as a fresh reader does", () => {
  const original = parse(source),
    a = original.content.content![0]!;
  const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const split = {
    type: "doc",
    content: [
      { ...a, content: para("Lead").content },
      para("paragraph."),
      ...original.content.content!.slice(1),
    ],
  };
  const src = source.replace("Lead paragraph.", "Lead\r\n\r\nparagraph.");
  const result = check(original, split, src);
  const joined = { type: "doc", content: [a, ...result.content.content!.slice(2)] };
  check(result, joined, source);
  const emptied = mutate(original, 0, (n) => {
    n.content = [];
  });
  check(original, emptied, source.replace("Lead paragraph.\n\n", ""));
});
