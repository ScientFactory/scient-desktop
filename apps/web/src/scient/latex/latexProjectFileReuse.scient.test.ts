import { expect, it, vi } from "vite-plus/test";
import { mapVisualProjectRange } from "./latexProjectRanges";
import { assembleVisualProject, type VisualProjectFile } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import * as syntax from "./latexSourceSyntax";

const root = "main.tex";
const path = "chapter.tex";
const include = "\\input{chapter}";
function file(contents: string, documentId: string): VisualProjectFile {
  return { contents, revision: "r1", truncated: false, owner: { documentId, editVersion: 0 } };
}

function read(body: string, chapter: VisualProjectFile) {
  const files = new Map([
    [root, file(body, root)],
    [path, chapter],
  ]);
  const document = assembleVisualProject(root, files, { absent: { has: (p) => !files.has(p) } });
  const editorSnapshot = createLatexEditorSourceSnapshot(document.source, body);
  return { document, files, editorSnapshot, snapshotId: editorSnapshot.id };
}

it("reuses lexical scans across moves and duplicates but rebinds the current occurrence", () => {
  using masks = vi.spyOn(syntax, "maskLatexSource");
  using literals = vi.spyOn(syntax, "latexUncertainLiterals");
  const chapter = file("Beta % comment\r\n", path);
  const first = read(include, chapter);
  const original = mapVisualProjectRange(first, {
    snapshotId: first.snapshotId,
    assembled: { from: 0, to: 4 },
  })!;
  expect(original.physical.path).toBe(path);
  const repeated = read(include + "\n" + include, chapter);
  const spans = repeated.document.spans.filter((span) => span.path === path);
  expect(spans.map((span) => span.occurrence)).toEqual([2, 3]);
  expect(
    mapVisualProjectRange(repeated, {
      snapshotId: repeated.snapshotId,
      assembled: original.assembled,
    }),
  ).toBeNull();

  chapter.revision = "outside";
  chapter.owner = { documentId: "reopened", editVersion: 7 };
  const moved = read("Prefix\n" + include, chapter);
  expect(
    mapVisualProjectRange(moved, {
      snapshotId: moved.snapshotId,
      physical: original.physical,
    }),
  ).toBeNull();
  const current = mapVisualProjectRange(moved, {
    snapshotId: moved.snapshotId,
    assembled: { from: 7, to: 11 },
  });
  expect(current?.physical).toMatchObject({ path, owner: chapter.owner, revision: "outside" });
  expect(masks.mock.calls.filter(([text]) => text === chapter.contents)).toHaveLength(1);
  expect(literals.mock.calls.filter(([text]) => text === chapter.contents)).toHaveLength(1);
});

it("checks exact text and completeness even when a wrapper and revision are reused", () => {
  const chapter = file("\\verb|ok|\n", path);
  const before = read(include, chapter);
  chapter.contents = "\\verb|ok!\n";
  const uncertain = read(include, chapter);
  expect(uncertain.document.incomplete).toBe(true);
  expect(uncertain.document.source).toBe(include);
  chapter.contents = "\\verb|ok|\n";
  expect(read(include, chapter).document).toEqual(before.document);
  chapter.truncated = true;
  expect(read(include, chapter).document.source).toBe(include);
});
