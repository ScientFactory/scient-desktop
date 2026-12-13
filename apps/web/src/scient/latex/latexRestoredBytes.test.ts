import { describe, expect, it } from "vite-plus/test";
import { createLatexRestoredBytes } from "./latexRestoredBytes";
import { projectLatexVisualDocument, type LatexVisualDocumentChange } from "./latexVisualDocument";

const doc = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const project = (source: string) => projectLatexVisualDocument(source);

/** A change from `before` to `after` as one patch over the span they differ in. */
function change(before: string, after: string): LatexVisualDocumentChange {
  let start = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  let tail = 0;
  while (
    tail < Math.min(before.length, after.length) - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  return {
    source: after,
    structural: true,
    projection: project(after),
    edit: {
      source: before,
      patches: [
        { start, end: before.length - tail, replacement: after.slice(start, after.length - tail) },
      ],
    },
  };
}

describe("an edit undone by hand writes back the bytes this editor's writes had", () => {
  const original = doc("First.\n\n  Second.");
  const typed = doc("First.\n\nHi\n\n  Second.");
  const respelled = doc("First.\n\nSecond.");

  it("restores the gap a removed paragraph's neighbours had", () => {
    const restored = createLatexRestoredBytes();
    restored.restore(project(original), change(original, typed), project);
    expect(restored.restore(project(typed), change(typed, respelled), project)?.source).toBe(
      original,
    );
  });

  it("forgets every remembered byte after an outside change", () => {
    const restored = createLatexRestoredBytes();
    restored.restore(project(original), change(original, typed), project);
    const outside = doc("First.\n\nHi\n\nSecond.");
    expect(restored.restore(project(outside), change(outside, respelled), project)?.source).toBe(
      respelled,
    );
  });

  it("restores nothing where a neighbour's content changed", () => {
    const restored = createLatexRestoredBytes();
    restored.restore(project(original), change(original, typed), project);
    const changed = doc("First.\n\nSecond!");
    expect(restored.restore(project(typed), change(typed, changed), project)?.source).toBe(changed);
  });
});
