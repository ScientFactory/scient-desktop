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
import { LiveIndex } from "./scientTeXLive";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";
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
function project(s: string, part?: string) {
  const files = new Map([
    [
      "a.tex",
      {
        contents: s,
        revision: "one",
        truncated: false,
        owner: { documentId: "o", editVersion: 1 },
      },
    ],
  ]);
  if (part)
    files.set("p.tex", {
      contents: part,
      revision: "child",
      truncated: false,
      owner: { documentId: "p", editVersion: 1 },
    });
  const { document, context } = assembleLatexProject("a.tex", files, {
    absent: { has: (path) => !files.has(path) },
  });
  return { document, files, editorSnapshot: snapshot(document.source, s, context.setupSource) };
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
function check(doc: LatexVisualDocument, content: JSONContent, expected: string, localRoot = true) {
  const work: (number | string | boolean)[] = [];
  const context = { rootSource: doc.source + "\n", setupSource: doc.source };
  const old = apply(doc.source, structuredClone(doc), structuredClone(content), {
    ...context,
    liveDefinitions: false,
  });
  const result = apply(doc.source, doc, content, {
    ...context,
    localRoot,
    liveDefinitions: true,
    onCompile: (...marks) => work.push(...marks),
  });
  expect(result?.source).toBe(expected);
  expect(result?.edit).toEqual(old?.edit);
  expect(reading(result!.projection)).toEqual(reading(parse(expected)));
  expect(reading(result!.projection)).toEqual(reading(old!.projection));
  return { doc: result!.projection, work };
}
it("checks the first projection, reuses untouched blocks and compares every accepted source with a fresh reader", () => {
  let doc = parse(source);
  for (const [i, lead] of [
    "Leadx",
    "Leadxy",
    "Leadxy café",
    "Leadxy café β",
    "Leadxy café",
    "Leadxy café β",
  ].entries()) {
    const result = check(
      doc,
      replaceText(doc, 0, lead + " paragraph."),
      source.replace("Lead", lead),
    );
    expect(result.work.slice(0, 5)).toEqual([
      "validation",
      4,
      i ? 0 : 4,
      1,
      i ? "retained" : "checked",
    ]);
    doc = result.doc;
  }
  const original = doc.source;
  for (const value of ["27", "2", "27", "2"]) {
    const result = check(
      doc,
      mutate(doc, 2, (n) => {
        n.content![1]!.attrs!.tex = "\\frac{1}{" + value + "}";
      }),
      original.replace(twin + "\n\nLast", twin.replace("2", value) + "\n\nLast"),
    );
    expect(result.work).toContain("retained");
    expect(result.doc.blocks[1]!.source).toBe(twin);
    doc = result.doc;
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
  ).doc;
  const input: VisualChangeInput = {
    kind: "change",
    snapshotId: "two",
    localBase: "two",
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
  expect(full.localBase).toBe("two");
  expect(check(full.projection, full.content, source.replace("Lead", "Leady")).work).toContain(
    "retained",
  );
  state.retain(4, projection);
  expect(state.expand(wire)).toBeNull();
  expect(
    check(structuredClone(first), input.content, source.replace("Lead", "Leady")).work,
  ).toContain("checked");
});
it("widens splits, joins and empty paragraphs and preserves the original writer", () => {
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
  expect(result.work).toContain("structure or transaction");
  const joined = { type: "doc", content: [a, ...result.doc.content.content!.slice(2)] };
  expect(check(result.doc, joined, source).work).toContain("structure or transaction");
  const emptied = mutate(original, 0, (n) => {
    n.content = [];
  });
  const control = apply(source, original, emptied, { liveDefinitions: false });
  expect(control).toBeTruthy();
  expect(check(original, emptied, control!.source).work).toContain("empty or structured paragraph");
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
it("refuses obsolete ownership and repeated includes, preserving both occurrences", () => {
  for (const p of [project(source), project(wrap("Lead.\n\n\\input{p}\n\n\\input{p}"), twin)]) {
    const l = new LiveIndex(),
      doc = parse(p.document.source);
    l.install(doc, p);
    expect(l.compilationBase(p, "older")).toBeUndefined();
    const base = l.compilationBase(p, l.revision);
    if (p.files.size === 1) expect(base).toBe(l.revision);
    else {
      expect(base).toBeUndefined();
      const result = check(
        doc,
        replaceText(doc, 0, "Leadx."),
        doc.source.replace("Lead", "Leadx"),
        false,
      );
      expect(result.work).toContain("unverified owner, setup or assembly");
      expect(p.files.get("p.tex")!.contents).toBe(twin);
    }
    const file = p.files.get("a.tex")!;
    p.files.set("a.tex", { ...file, owner: { ...file.owner, editVersion: 2 } });
    expect(l.compilationBase(p, l.revision)).toBeUndefined();
  }
});
it("rechecks the outer binding and the shadow on source replacement and undo", () => {
  const s = wrap(
    "Lead.\n\n$\\relay$.\n\n{\\def\\animal{fox}Local $\\relay$.}\n\nAfter $\\relay$.",
    "\\newcommand{\\animal}{cat}\n\\newcommand{\\relay}{\\animal+1}\n",
  );
  const live = new LiveIndex();
  for (const val of ["cat", "dog", "cat"]) {
    const input = s.replace("{cat}", "{" + val + "}"),
      p = project(input),
      before = parse(input);
    expect(live.install(before, p)?.impact.kind).toBe("wide");
    const result = check(before, replaceText(before, 0, "Leadx."), input.replace("Lead", "Leadx"));
    expect(result.work).toContain("scope, binding, counter or reference");
    const uses = [...result.doc.source.matchAll(/\\relay\$/gu)];
    expect(
      uses.map((m) => {
        const r = visualDefinitionAt(result.doc, m.index, "animal");
        return r?.kind === "defined" ? r.definition?.body : null;
      }),
    ).toEqual([val, "fox", val]);
  }
});
it("widens on counter effects without losing a command", () => {
  const s = wrap("Lead.\n\n\\stepcounter{page}\n\nAfter."),
    doc = parse(s);
  expect(check(doc, replaceText(doc, 0, "Leadx."), s.replace("Lead", "Leadx")).work).toContain(
    "scope, binding, counter or reference",
  );
});
it("normalizes neither internal repeated spaces nor the original mixed line endings", () => {
  const doc = parse(source);
  const result = check(
    doc,
    replaceText(doc, 0, "Lead  paragraph."),
    source.replace("Lead ", "Lead  "),
  );
  expect(result.doc.blocks[0]?.source).toBe("Lead  paragraph.");
  check(result.doc, replaceText(result.doc, 0, "Lead paragraph."), source);
});
it("checks adopted input identities and falls back when a stored sibling is emptied", () => {
  const doc = parse(source);
  const submitted = structuredClone(replaceText(doc, 0, "Leadx paragraph."));
  const result = check(doc, submitted, source.replace("Lead", "Leadx"));
  const math = mutate(result.doc, 2, (n) => {
    n.content![1]!.attrs!.tex = "\\frac{1}{27}";
  });
  const withMath = result.doc.source.replace(
    twin + "\n\nLast",
    twin.replace("2", "27") + "\n\nLast",
  );
  const control = check(result.doc, math, withMath);
  expect(control.work.slice(0, 5)).toEqual(["validation", 4, 0, 1, "retained"]);
  const marks: (number | string | boolean)[] = [];
  const empty = mutate(control.doc, 1, (n) => {
    n.content = [];
  });
  const actual = apply(withMath, control.doc, empty, {
    rootSource: withMath,
    setupSource: withMath,
    liveDefinitions: true,
    localRoot: true,
    onCompile: (...m) => marks.push(...m),
  });
  expect(marks).toContain("empty or structured paragraph");
  expect(actual?.edit).toEqual(
    apply(withMath, control.doc, empty, { liveDefinitions: false })?.edit,
  );
});
it("reuses a proven stable reading without changing structural deletion or protected edits", () => {
  const original = parse(source);
  const stable = {
    rootSource: source,
    setupSource: source,
    localRoot: true,
    liveDefinitions: false,
  };
  for (const [content, reason] of [
    [replaceText(original, 0, "Leadx paragraph."), "checked"],
    [
      mutate(original, 1, (n) => {
        n.content = [];
      }),
      "empty or structured paragraph",
    ],
  ] as const) {
    const marks: (number | string | boolean)[] = [];
    const expected = apply(source, original, content, stable);
    const changed = apply(source, original, content, {
      ...stable,
      stableLocalBase: true,
      onCompile: (...m) => marks.push(...m),
    });
    expect(marks).toContain(reason);
    expect(changed?.edit).toEqual(expected?.edit);
    expect(changed?.source).toEqual(expected?.source);
  }
});

it("declines concealed or stale evidence and honors opt-out", () => {
  const p = project(source),
    index = new LiveIndex(),
    doc = parse(source);
  index.install(doc, p);
  for (const changed of [
    { ...p, document: { ...p.document, incomplete: true } },
    { ...p, document: { ...p.document, spans: [] } },
    { ...p, editorSnapshot: { ...p.editorSnapshot, setupSource: "changed" } },
  ])
    expect(index.compilationBase(changed, index.revision)).toBeUndefined();
  const marks: (number | string | boolean)[] = [];
  const result = apply(source, doc, replaceText(doc, 0, "Leadx paragraph."), {
    liveDefinitions: false,
    localRoot: true,
    rootSource: source,
    setupSource: source,
    onCompile: (...m) => marks.push(...m),
  });
  expect(result?.source).toBe(source.replace("Lead", "Leadx"));
  expect(marks).not.toContain("validation");
});
