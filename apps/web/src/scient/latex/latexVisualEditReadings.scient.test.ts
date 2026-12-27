import { expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange as apply,
  projectLatexVisualDocument as parse,
  latexVisualNodeSignature,
  type LatexVisualDocument,
} from "./latexVisualDocument";
import { createVisualProcessingState, visualChangeDelta } from "./visualProcessingState";
import { latexWithoutEmptiedParagraphs } from "./latexEmptiedParagraphs";
import type { JSONContent } from "@tiptap/core";
import type { VisualChangeInput } from "./visualProcessingProtocol";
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
const replaceText = (doc: LatexVisualDocument, i: number, text: string) =>
  mutate(doc, i, (n) => {
    n.content![0]!.text = text;
  });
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
    const untouched = doc.blocks[1]!.source;
    doc = check(doc, submitted ? structuredClone(content) : content, expected);
    expect(doc.blocks[1]!.source).toBe(untouched);
  }
});
it("checks a real retained worker base again after cloning or eviction", () => {
  const state = createVisualProcessingState(1),
    projection = parse(source);
  const first = check(
    projection,
    replaceText(projection, 0, "Leadx paragraph."),
    source.replace("Lead", "Leadx"),
  );
  const input: VisualChangeInput = {
    kind: "change",
    snapshotId: "two",
    projection: first,
    source: first.source,
    content: replaceText(first, 0, "Leady paragraph."),
    setupSource: first.source,
    rootSource: first.source,
    allowRootUpdates: false,
  };
  state.retain(3, first);
  const wire = structuredClone(visualChangeDelta(input, 3)!);
  const full = state.expand(wire)!;
  check(full.projection, full.content, source.replace("Lead", "Leady"));
  state.retain(4, projection);
  expect(state.expand(wire)).toBeNull();
  check(structuredClone(first), input.content, source.replace("Lead", "Leady"));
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
it("keeps the first duplicate id on fallback even with nested empty children", () => {
  const nodes = Array.from({ length: 70 }, (_, i) => ({
    type: "paragraph",
    attrs: { sourceId: String(i % 35) },
    content: i === 0 ? [] : [{ type: "text", text: "a" }],
  }));
  const next = structuredClone(nodes);
  next[35]!.content = [];
  next[36]!.content = [];
  const result = latexWithoutEmptiedParagraphs(
    { type: "doc", content: next },
    { type: "doc", content: nodes },
    false,
    null,
  );
  // The first owner of "0" was empty already. Only the second "1" was emptied.
  expect(result.content.content).toEqual([...next.slice(0, 36), ...next.slice(37)]);
});
