import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import {
  projectSelectionRange as select,
  mapVisualProjectRange as map,
  insertionSpan,
} from "./latexProjectRanges";
import { planVisualProjectEdit as plan } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";

const main = "root.tex";
const twin = "Twin $\\frac{1}{2}$ here.";
const text = "% keep \u{1f331} e\u0301\r\n\r\n" + twin + "\r\n\r\n" + twin + "\r\n";
function fixture(n = 1, repeat = false, prefix = "Lead") {
  const file = (contents: string, documentId: string) => ({
    contents,
    revision: "a",
    truncated: false,
    owner: { documentId, editVersion: 3 },
  });
  const names = Array.from({ length: n }, (_, i) => "part" + i);
  const body = [...names, ...(repeat ? ["part0"] : [])]
    .map((k) => "\\input{" + k + "}\r\n\r\nBetween.\r\n\r\n")
    .join("");
  const root =
    "\\documentclass{article}\r\n\\begin{document}\r\n" +
    prefix +
    ".\r\n\r\n" +
    body +
    "End.\r\n\\end{document}\r\n";
  const files = new Map([[main, file(root, main)]]);
  for (const name of names) files.set(name + ".tex", file(text, name));
  const { document, context } = assembleLatexProject(main, files, {
    absent: { has: (path) => !files.has(path) },
  });
  const editorSnapshot = snapshot(document.source, root, context.setupSource);
  return { document, files, editorSnapshot };
}
const insert = (source: string, start: number) => ({
  source,
  patches: [{ start, end: start, expected: "", replacement: "7" }],
});
it("maps UTF-16 offsets against independent input positions", () => {
  const p = fixture(40, true),
    {
      document,
      files,
      editorSnapshot: { id: snapshotId },
    } = p;
  const locations = [...document.source.matchAll(/% keep /gu)].map((m) => m.index);
  expect(locations.length).toBe(41);
  for (const [i, at] of locations.entries()) {
    const path = "part" + (i % 40) + ".tex",
      file = files.get(path)!;
    for (const [from, to] of [
      [0, text.length],
      [7, 9],
      [10, 12],
      [text.lastIndexOf("2}"), text.lastIndexOf("2}") + 1],
    ] as const) {
      const assembled = { from: at + from, to: at + to };
      const physical = { path, from, to, owner: file.owner, occurrence: i + 2, revision: "a" };
      const selected = select(p, snapshotId, assembled);
      expect(selected?.physical).toEqual(physical);
      const expected = i % 40 === 0 ? null : selected;
      for (const req of [
        { snapshotId, assembled },
        { snapshotId, physical },
      ]) {
        expect(map(p, req)).toEqual(expected);
      }
    }
  }
  const shifted = fixture(40, true, "Longer");
  expect(select(shifted, snapshotId, { from: 1, to: 3 })).toBeNull();
  expect(shifted.document.spans).not.toBe(document.spans);
});
const denominator = text.lastIndexOf("2}") + 1;
const changed = (name: string, contents: string) => (p: ReturnType<typeof fixture>) => {
  p.files.set(name, { ...p.files.get(name)!, contents });
};
it.each<{
  name: string;
  args?: Parameters<typeof fixture>;
  /** The edited file, or null for an edit that must reach no file. */
  file: string | null;
  at: number;
  prepare?: (p: ReturnType<typeof fixture>) => void;
}>([
  { name: "the root of a paper without inputs", args: [0], file: main, at: 3 },
  { name: "the root of a large paper", args: [40], file: main, at: 3 },
  { name: "the second equal formula of an input", file: "part0.tex", at: denominator },
  {
    name: "that formula after the text before it grew",
    args: [1, false, "Leadx"],
    file: "part0.tex",
    at: denominator,
  },
  {
    name: "an input whose bytes changed",
    file: null,
    at: denominator,
    prepare: changed("part0.tex", "X" + text.slice(1)),
  },
  {
    name: "an input two paths share",
    args: [2],
    file: null,
    at: denominator,
    prepare: (p) => p.files.set("part1.tex", p.files.get("part0.tex")!),
  },
])("routes an edit of $name to its own file or nowhere", ({ args = [], file, at, prepare }) => {
  const p = fixture(...args);
  const { source } = p.document;
  prepare?.(p);
  const start = file === main ? at : source.indexOf(text) + at;
  const routed = plan(p.document, insert(source, start), p.files, main);
  expect([...routed.edits.keys()]).toEqual(file ? [file] : []);
  expect(routed.error === null).toBe(file !== null);
  if (!file) return;
  const { contents } = p.files.get(file)!;
  expect(applyDocumentSourcePatches(contents, routed.edits.get(file)!.patches)).toBe(
    contents.slice(0, at) + "7" + contents.slice(at),
  );
});

it("rejects ambiguous interiors, gaps, synthetic positions and multiple empty seam owners", () => {
  const p = fixture(),
    doc = p.document;
  const span = doc.spans.find((s) => s.path === "part0.tex")!,
    at = span.from + 3;
  for (const path of [null, span.path]) {
    const duplicate = { ...span, path, occurrence: 10 };
    const overlap = { ...doc, spans: [...doc.spans, duplicate] };
    expect(plan(overlap, insert(doc.source, at), p.files, main).edits.size).toBe(0);
  }
  const empty = { ...span, from: at, to: at };
  expect(
    insertionSpan({ ...doc, spans: [empty, { ...empty, occurrence: 4 }] }, at, "before"),
  ).toBeUndefined();
  expect(insertionSpan({ ...doc, spans: [{ ...span, path: null }] }, at, "after")).toBeUndefined();
  expect(insertionSpan({ ...doc, spans: [] }, at, "after")).toBeUndefined();
  const left = { ...span, to: at },
    right = { ...span, from: at, sourceFrom: 3, occurrence: 5 };
  const seam = { ...doc, spans: [left, right] };
  expect(insertionSpan(seam, at, "before")).toBe(left);
  expect(insertionSpan(seam, at, "after")).toBe(right);
  expect(insertionSpan(seam, at, undefined)).toBeUndefined();
});
