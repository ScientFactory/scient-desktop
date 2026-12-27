import { expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange as apply,
  projectLatexVisualDocument as parse,
  latexVisualNodeSignature,
  visualDefinitionAt,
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
it("compares every accepted source with a fresh reader", () => {
  let doc = parse(source);
  for (const lead of [
    "Leadx",
    "Leadxy",
    "Leadxy café",
    "Leadxy café β",
    "Leadxy café",
    "Leadxy café β",
  ])
    doc = check(doc, replaceText(doc, 0, lead + " paragraph."), source.replace("Lead", lead));
  const original = doc.source;
  for (const value of ["27", "2", "27", "2"]) {
    const result = check(
      doc,
      mutate(doc, 2, (n) => {
        n.content![1]!.attrs!.tex = "\\frac{1}{" + value + "}";
      }),
      original.replace(twin + "\n\nLast", twin.replace("2", value) + "\n\nLast"),
    );
    expect(result.blocks[1]!.source).toBe(twin);
    doc = result;
  }
  expect(doc.source).toBe(original);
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
  const control = apply(source, original, emptied);
  expect(control).toBeTruthy();
  check(original, emptied, control!.source);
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
it("rechecks the outer binding and the shadow on source replacement and undo", () => {
  const s = wrap(
    "Lead.\n\n$\\relay$.\n\n{\\def\\animal{fox}Local $\\relay$.}\n\nAfter $\\relay$.",
    "\\newcommand{\\animal}{cat}\n\\newcommand{\\relay}{\\animal+1}\n",
  );
  for (const val of ["cat", "dog", "cat"]) {
    const input = s.replace("{cat}", "{" + val + "}"),
      before = parse(input);
    const result = check(before, replaceText(before, 0, "Leadx."), input.replace("Lead", "Leadx"));
    const uses = [...result.source.matchAll(/\\relay\$/gu)];
    expect(
      uses.map((m) => {
        const r = visualDefinitionAt(result, m.index, "animal");
        return r?.kind === "defined" ? r.definition?.body : null;
      }),
    ).toEqual([val, "fox", val]);
  }
});
it("keeps a counter command beside an edit", () => {
  const s = wrap("Lead.\n\n\\stepcounter{page}\n\nAfter."),
    doc = parse(s);
  check(doc, replaceText(doc, 0, "Leadx."), s.replace("Lead", "Leadx"));
});
it("normalizes neither internal repeated spaces nor the original mixed line endings", () => {
  const doc = parse(source);
  const result = check(
    doc,
    replaceText(doc, 0, "Lead  paragraph."),
    source.replace("Lead ", "Lead  "),
  );
  expect(result.blocks[0]?.source).toBe("Lead  paragraph.");
  check(result, replaceText(result, 0, "Lead paragraph."), source);
});
it("edits again after adopting a submitted copy", () => {
  const doc = parse(source);
  const submitted = structuredClone(replaceText(doc, 0, "Leadx paragraph."));
  const result = check(doc, submitted, source.replace("Lead", "Leadx"));
  const math = mutate(result, 2, (n) => {
    n.content![1]!.attrs!.tex = "\\frac{1}{27}";
  });
  const withMath = result.source.replace(twin + "\n\nLast", twin.replace("2", "27") + "\n\nLast");
  check(result, math, withMath);
});
