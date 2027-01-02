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

it("refuses a complete shared command at a chapter boundary, but never splits a command name", () => {
  const { document, files, span } = assemble();
  const plan = (replacement: string) =>
    planVisualProjectEdit(
      document,
      {
        source: document.source,
        patches: [
          {
            start: span.to,
            end: span.to,
            expected: "",
            insertionAffinity: "before",
            replacement,
          },
        ],
      },
      files,
      "main.tex",
    );
  expect(plan("\n\n\\begin{table}X\\end{table}").error).toBeNull();
  expect(plan("\n\n\\end{table}").error).toContain("crosses included-file");
  expect(plan("\n\n\\endless").error).toContain("crosses included-file");
});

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

type Span = ReturnType<typeof assemble>["span"];
/** The included span in two parts, the second starting at its line's first letter. */
const parted =
  (shift: Partial<Span> = {}) =>
  ({ document, span }: ReturnType<typeof assemble>) => {
    const second = { ...span, from: span.from + 4, sourceFrom: 4 };
    document.spans.splice(document.spans.indexOf(span), 1, { ...span, to: second.from }, second);
    second.from += shift.from ?? 0;
    second.sourceFrom! += shift.sourceFrom ?? 0;
  };

it.each<{
  name: string;
  from: number;
  to: number;
  mapped: boolean;
  change?: ReturnType<typeof parted>;
}>([
  { name: "the exact include", from: 0, to: contents.length, mapped: true },
  // The surrogate pair and the CRLF before it are four code units.
  { name: "the second line", from: 4, to: 8, mapped: true },
  { name: "the synthetic end of file", from: 8, to: 9, mapped: false },
  { name: "the include and what follows", from: 0, to: 9, mapped: false },
  { name: "the include's start and what precedes it", from: -1, to: 1, mapped: false },
  { name: "an insertion point, whose side is unknown", from: 8, to: 8, mapped: false },
  { name: "a fraction of a code unit", from: 0.5, to: 8, mapped: false },
  { name: "a negative position", from: -1000, to: 0, mapped: false },
  { name: "adjacent fragments", from: 0, to: 8, mapped: true, change: parted() },
  {
    name: "fragments with a gap in the file",
    from: 0,
    to: 8,
    mapped: false,
    change: parted({ sourceFrom: 1 }),
  },
  {
    name: "fragments with a gap in the paper",
    from: 0,
    to: 8,
    mapped: false,
    change: parted({ from: 1 }),
  },
])("maps $name both ways or not at all", ({ from, to, mapped, change }) => {
  const project = assemble();
  const { document, span, snapshotId } = project;
  change?.(project);
  const assembled = { from: span.from + from, to: span.from + to };
  const result = mapVisualProjectRange(project, { snapshotId, assembled });
  if (!mapped) {
    expect(result).toBeNull();
    return;
  }
  const physical = { path, revision: chapter.revision, owner, from, to };
  expect(result?.physical).toEqual({ ...physical, occurrence: span.occurrence });
  expect(result?.assembled).toEqual(assembled);
  expect(document.source.slice(assembled.from, assembled.to)).toBe(contents.slice(from, to));
  for (const request of [physical, result!.physical])
    expect(mapVisualProjectRange(project, { snapshotId, physical: request })).toEqual(result);
});

it.each([
  ["a chapter read twice", "\\input{chapter}\n\\input{chapter}"],
  ["two paths bound to one live document", "\\input{chapter}\n\\input{alias}"],
])("keeps selection ownership of %s but refuses its range in either direction", (_name, body) => {
  const project = assemble(body);
  const { span, snapshotId } = project;
  const assembled = { from: span.from, to: span.to };
  const selected = projectSelectionRange(project, snapshotId, assembled)!;
  expect(selected.physical.occurrence).toBe(span.occurrence);
  expect(mapVisualProjectRange(project, { snapshotId, assembled })).toBeNull();
  expect(mapVisualProjectRange(project, { snapshotId, physical: selected.physical })).toBeNull();
});

it("locates a presentation read without granting permission to write it", () => {
  const project = assemble();
  const { document, files, snapshotId } = project;
  files.set(path, { contents, revision: chapter.revision, truncated: false });
  const line = projectVisualNavigation(project, { path, source: contents, line: 2, requestId: 1 })!;
  expect(line.snapshotId).toBe(snapshotId);
  // The line numbers of a newer Source draft say nothing about the text shown here.
  const newer = { path, source: "New.\r\n" + contents, line: 2, requestId: 2 };
  expect(projectVisualNavigation(project, newer)).toBeNull();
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
