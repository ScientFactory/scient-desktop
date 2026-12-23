import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect, it, vi, afterEach } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import {
  projectSelectionRange as select,
  mapVisualProjectRange as map,
  insertionSpan,
} from "./latexProjectRanges";
import { planVisualProjectEdit as plan } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot as snapshot } from "./latexSourceEditPlan";
import { projectLatexVisualDocument as parse } from "./latexVisualDocument";
import { LiveIndex } from "./scientTeXLive";

const main = "root.tex";
const twin = "Twin $\\frac{1}{2}$ here.";
const text = "% keep \u{1f331} e\u0301\r\n\r\n" + twin + "\r\n\r\n" + twin + "\r\n";
function fixture(n = 1, repeat = false, prefix = "Lead") {
  vi.stubGlobal("localStorage", { getItem: () => "on" });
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
afterEach(() => {
  vi.unstubAllGlobals();
});
const insert = (source: string, start: number) => ({
  source,
  patches: [{ start, end: start, expected: "", replacement: "7" }],
});
function loaded(p: ReturnType<typeof fixture>) {
  const live = new LiveIndex();
  live.install(parse(p.document.source, 0, p.editorSnapshot.setupSource), p);
  return live;
}
it("maps indexed UTF-16 offsets against independent input positions and an uncached guard", () => {
  const p = fixture(40, true),
    {
      document,
      files,
      editorSnapshot: { id: snapshotId },
    } = p;
  const guard = { ...p, document: { ...document, spans: document.spans.map((s) => ({ ...s })) } };
  const locations = [...document.source.matchAll(/% keep /gu)].map((m) => m.index);
  expect(locations.length).toBe(41);
  expect(Object.isFrozen(guard.document.spans)).toBe(false);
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
        expect(map(guard, req)).toEqual(expected);
      }
    }
  }
  expect(Object.isFrozen(document.spans)).toBe(true);
  for (const span of document.spans) {
    for (const pos of [span.from, span.to, span.from + 1]) {
      for (const side of ["before", "after", undefined] as const) {
        expect(insertionSpan(document, pos, side)).toEqual(
          insertionSpan(guard.document, pos, side),
        );
      }
      const assembled = { from: pos, to: pos + 1 };
      expect(map(p, { snapshotId, assembled })).toEqual(map(guard, { snapshotId, assembled }));
    }
  }
  const shifted = fixture(40, true, "Longer");
  expect(select(shifted, snapshotId, { from: 1, to: 3 })).toBeNull();
  expect(shifted.document.spans).not.toBe(document.spans);
});
it("publishes only large opt-in assemblies and keeps ordinary edits valid", () => {
  for (const n of [0, 40]) {
    const p = fixture(n);
    for (let i = 0; i < (n ? 2 : 15); i++)
      expect(plan(p.document, insert(p.document.source, 3), p.files, main).error).toBeNull();
    expect(Object.isFrozen(p.document.spans)).toBe(n === 40);
  }
});
it("binds only the shifted second denominator and verifies every planner assertion", () => {
  for (const prefix of ["Lead", "Leadx", "Lead", "Leadx"]) {
    const p = fixture(1, false, prefix),
      path = "part0.tex",
      source = p.document.source;
    const live = loaded(p),
      edit = insert(source, source.lastIndexOf("2}") + 1);
    const target = live.target(p, edit)!;
    const start = text.lastIndexOf("2}") + 1;
    const expected = {
      path,
      occurrence: 2,
      revision: "a",
      documentId: "part0",
      editVersion: 3,
      start,
      end: start,
    };
    expect(target).toMatchObject({
      role: "denominator",
      start,
      end: start,
      origin: { physical: { path, occurrence: 2 } },
    });
    const routed = plan(p.document, edit, p.files, main, expected);
    expect([...routed.edits.keys()]).toEqual([path]);
    expect(applyDocumentSourcePatches(text, routed.edits.get(path)!.patches)).toBe(
      text.slice(0, start) + "7" + text.slice(start),
    );
    for (const change of [
      { occurrence: 1 },
      { documentId: "other" },
      { path: main },
      { editVersion: 4 },
      { revision: "b" },
      { start: 1 },
      { end: 1 },
    ]) {
      expect(plan(p.document, edit, p.files, main, { ...expected, ...change }).edits.size).toBe(0);
    }
  }
});
it("does not let an identical assembled slice silently change occurrence, owner, setup or bytes", () => {
  const p = fixture(),
    live = loaded(p),
    path = "part0.tex",
    source = p.document.source;
  const edit = insert(source, source.lastIndexOf("2}") + 1);
  const query = (occurrence: number) =>
    live.target(
      {
        ...p,
        document: {
          ...p.document,
          spans: p.document.spans.map((s) => (s.path === path ? { ...s, occurrence } : s)),
        },
      },
      edit,
    );
  expect(query(2)).toBeTruthy();
  expect(query(3)).toBeNull();
  expect(
    live.target({ ...p, editorSnapshot: { ...p.editorSnapshot, setupSource: "different" } }, edit),
  ).toBeNull();
  const f = p.files.get(path)!;
  p.files.set(path, { ...f, revision: "saved" });
  expect(live.target(p, edit)?.origin.physical.revision).toBe("saved");
  for (const change of [
    { contents: "X" + text.slice(1) },
    { truncated: true },
    { owner: { ...f.owner, editVersion: 4 } },
    { owner: { ...f.owner, documentId: "other" } },
  ]) {
    p.files.set(path, { ...f, ...change });
    expect(live.target(p, edit)).toBeNull();
  }
  p.files.set(path, { ...f, contents: "X" + text.slice(1) });
  expect(plan(p.document, edit, p.files, main).edits.size).toBe(0);
});
it("keeps repeated appearances selectable but routes only consistent edits once", () => {
  const p = fixture(34, true),
    source = p.document.source;
  const live = loaded(p),
    first = insert(source, source.indexOf(text) + text.lastIndexOf("2}") + 1),
    last = insert(source, source.lastIndexOf(twin) + twin.indexOf("2}") + 1);
  expect(live.target(p, last)).toBeNull();
  const different = insert(source, source.indexOf("2}") + 1);
  expect(
    plan(p.document, { source, patches: [...different.patches, ...last.patches] }, p.files, main)
      .edits.size,
  ).toBe(0);
  const edit = { source, patches: [...first.patches, ...last.patches] };
  const routed = plan(p.document, edit, p.files, main);
  expect(routed.edits.get("part0.tex")?.patches).toHaveLength(1);
  expect(
    plan(
      p.document,
      { source, patches: [...first.patches, { ...last.patches[0]!, replacement: "8" }] },
      p.files,
      main,
    ).edits.size,
  ).toBe(0);
});
it("refuses physical aliases even without a live assertion", () => {
  const p = fixture(2);
  p.files.set("part1.tex", p.files.get("part0.tex")!);
  const source = p.document.source;
  const edit = insert(source, source.indexOf("2}") + 1);
  expect(plan(p.document, edit, p.files, main).edits.size).toBe(0);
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
