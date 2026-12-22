import { expect, it } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { mapVisualProjectRange, projectSelectionRange } from "./latexProjectRanges";
import { planVisualProjectEdit, type VisualProjectFile } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { projectVisualNavigation } from "./latexSourceNavigation";

const path = "chapter.tex";
const contents = "𝛼\r\nBeta";
const owner = { documentId: "chapter", editVersion: 3 };
const chapter = { contents, revision: "r1", truncated: false, owner };

function assemble(body = "\\input{chapter}") {
  const root = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
  const files = new Map<string, VisualProjectFile>([
    ["main.tex", { contents: root, revision: "root", truncated: false }],
    [path, chapter],
    ["alias.tex", chapter],
  ]);
  const { document } = assembleLatexProject("main.tex", files, {
    absent: { has: (name) => !files.has(name) },
  });
  const editorSnapshot = createLatexEditorSourceSnapshot(document.source, root);
  const span = document.spans.find((item) => item.path === path)!;
  return { document, files, editorSnapshot, span, snapshotId: editorSnapshot.id };
}

it("round trips the exact include, counting a surrogate pair and CRLF as four code units", () => {
  const project = assemble();
  const { span, snapshotId } = project;
  const physical = { path, revision: chapter.revision, owner, from: 4, to: 8 };
  const mapped = mapVisualProjectRange(project, { snapshotId, physical })!;
  expect(mapped.physical).toEqual({ ...physical, occurrence: span.occurrence });
  expect(mapped.assembled).toEqual({ from: span.from + 4, to: span.to });
  expect(project.document.source.slice(mapped.assembled.from, mapped.assembled.to)).toBe("Beta");
  expect(mapVisualProjectRange(project, { snapshotId, assembled: mapped.assembled })).toEqual(
    mapped,
  );
  expect(mapVisualProjectRange(project, { snapshotId, physical: mapped.physical })).toEqual(mapped);
});

it("includes exact edges, excludes synthetic EOF and refuses to infer insertion affinity", () => {
  const project = assemble();
  const { span, snapshotId } = project;
  const locate = (from: number, to: number) =>
    mapVisualProjectRange(project, { snapshotId, assembled: { from, to } });
  expect(locate(span.from, span.to)?.physical).toMatchObject({ from: 0, to: contents.length });
  expect(project.document.spans.some((s) => s.from === span.to && s.path === null)).toBe(true);
  expect(locate(span.to, span.to + 1)).toBeNull();
  expect(locate(span.from, span.to + 1)).toBeNull();
  expect(locate(span.from - 1, span.from + 1)).toBeNull();
  expect(locate(span.to, span.to)).toBeNull();
  expect(locate(span.from + 0.5, span.to)).toBeNull();
  expect(locate(-1, span.from)).toBeNull();
});

it("keeps known selection ownership but refuses a repeated range in either direction", () => {
  const project = assemble("\\input{chapter}\n\\input{chapter}");
  const { span, snapshotId } = project;
  const assembled = { from: span.from, to: span.to };
  const selected = projectSelectionRange(project, snapshotId, assembled)!;
  expect(selected.physical.occurrence).toBe(span.occurrence);
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
  expect(mapVisualProjectRange(project, { snapshotId, physical: selected.physical })).toBeNull();
});

it("refuses a second included path bound to the same live document", () => {
  const project = assemble("\\input{chapter}\n\\input{alias}");
  const { span, snapshotId } = project;
  const assembled = { from: span.from, to: span.to };
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
});

it("locates a presentation read without granting permission to write it", () => {
  const project = assemble();
  const { document, files, snapshotId } = project;
  files.set(path, { contents, revision: chapter.revision, truncated: false });
  const line = projectVisualNavigation(project, { path, source: contents, line: 2, requestId: 1 })!;
  expect(line.snapshotId).toBe(snapshotId);
  const patch = { start: line.from, end: line.to, expected: "Beta", replacement: "Gamma" };
  const plan = planVisualProjectEdit(
    document,
    { source: document.source, patches: [patch] },
    files,
    "main.tex",
  );
  expect(plan.error).not.toBeNull();
  expect(plan.edits.size).toBe(0);
});

it("rejects a stale snapshot even with equal text, and checks the physical binding", () => {
  const project = assemble();
  const { span, snapshotId } = project;
  const assembled = { from: span.from, to: span.to };
  const { physical } = mapVisualProjectRange(project, { snapshotId, assembled })!;
  const replaced = createLatexEditorSourceSnapshot(project.document.source);
  expect(
    mapVisualProjectRange({ ...project, editorSnapshot: replaced }, { snapshotId, assembled }),
  ).toBeNull();
  for (const change of [
    { occurrence: span.occurrence + 1 },
    { revision: "old" },
    { owner: { ...owner, editVersion: 2 } },
    { owner: { ...owner, documentId: "reopened" } },
    { to: physical.to + 1 },
  ]) {
    expect(
      mapVisualProjectRange(project, { snapshotId, physical: { ...physical, ...change } }),
    ).toBeNull();
  }
  project.files.set(path, { ...chapter, contents: "𝛼\r\nZeta" });
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
});

it("maps adjacent fragments only when both coordinates are continuous", () => {
  const project = assemble();
  const { document, span, snapshotId } = project;
  const assembled = { from: span.from, to: span.to };
  const second = { ...span, from: span.from + 4, sourceFrom: 4 };
  document.spans.splice(document.spans.indexOf(span), 1, { ...span, to: second.from }, second);
  expect(mapVisualProjectRange(project, { snapshotId, assembled })?.physical.to).toBe(8);
  second.sourceFrom++;
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
  second.sourceFrom--;
  second.from++;
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
});

it("does not silently clip a source line around an expanded input", () => {
  const project = assemble("Before \\input{chapter} after");
  const source = project.files.get("main.tex")!.contents;
  const target = { path: "main.tex", source, requestId: 7, line: 3 };
  expect(project.document.source).toContain(contents);
  expect(projectVisualNavigation(project, target)).toBeNull();
});
