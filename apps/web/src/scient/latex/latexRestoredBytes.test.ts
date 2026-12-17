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

/** Writes `sources` in turn through `restored`; the last write's result. */
function write(restored: ReturnType<typeof createLatexRestoredBytes>, ...sources: string[]) {
  let result: string | undefined;
  let base = sources[0]!;
  for (const next of sources.slice(1)) {
    result = restored.restore(project(base), change(base, next), project)?.source;
    base = result!;
  }
  return result;
}

describe("an edit that takes out exactly what a write wrote writes back what it replaced", () => {
  const original = doc("First.\n\n  Second.");
  const typed = doc("First.\n\nHi\n\nSecond.");
  const erased = doc("First.\n\nSecond.");

  it("restores the bytes the write replaced", () => {
    expect(write(createLatexRestoredBytes(), original, typed, erased)).toBe(original);
  });

  it("taking out only part of what a write wrote restores nothing", () => {
    const source = doc("A    B.");
    const typed = doc("A B!.");
    expect(write(createLatexRestoredBytes(), source, typed, doc("A B."))).toBe(doc("A B."));
  });

  it("erasing a replacement cannot restore deleted words", () => {
    const erased = doc("A .");
    expect(write(createLatexRestoredBytes(), doc("A    B."), doc("A B!."), erased)).toBe(erased);
  });

  it("an exact join undoes only the wrappers the split introduced", () => {
    const original = doc("A \\textbf{bright} day.");
    const split = doc("A \\textbf{bri}\r\n\r\n\\textbf{ght} day.");
    const joined = doc("A \\textbf{bri}\\textbf{ght} day.");
    expect(write(createLatexRestoredBytes(), original, split, joined)).toBe(original);
    expect(write(createLatexRestoredBytes(), joined, split, joined)).toBe(joined);
  });

  it("a removal must cover every patch of a write", () => {
    const source = doc("A    B and C    D.");
    const typed = doc("A X B and C Y D.");
    const first = source.indexOf("    ");
    const last = source.lastIndexOf("    ");
    const restored = createLatexRestoredBytes();
    const written = change(source, typed);
    restored.restore(
      project(source),
      {
        ...written,
        edit: {
          source,
          patches: [
            { start: first, end: first + 4, replacement: " X " },
            { start: last, end: last + 4, replacement: " Y " },
          ],
        },
      },
      project,
    );
    const partial = doc("A  B and C Y D.");
    expect(restored.restore(project(typed), change(typed, partial), project)?.source).toBe(partial);
  });

  it("typing more text is never a restoration", () => {
    const source = doc("First.\n\nOld % note\ntext.");
    const partial = doc("First.\n\nOld tex\n\nOld % note\ntext.");
    const whole = doc("First.\n\nOld text.\n\nOld % note\ntext.");
    expect(write(createLatexRestoredBytes(), source, partial, whole)).toBe(whole);
    const respelled = doc("First.\n\nOld text!\n\nOld % note\ntext.");
    expect(write(createLatexRestoredBytes(), source, partial, respelled)).toBe(respelled);
  });

  it("equal text elsewhere proves nothing", () => {
    const source = doc("First.\n\nOld % note\ntext.");
    const pasted = doc("First.\n\nOld text.\n\nOld % note\ntext.");
    const other = doc("First.\n\nOld text.");
    expect(write(createLatexRestoredBytes(), source, pasted, other)).toBe(other);
  });

  it("forgets every write after an outside change, also one changed back, and on request", () => {
    const restored = createLatexRestoredBytes();
    write(restored, original, typed);
    const outside = doc("First.\n\nHi\n\nSecond!");
    write(restored, outside, doc("First.\n\nSecond!"));
    expect(write(restored, typed, erased)).toBe(erased);
    const forgotten = createLatexRestoredBytes();
    write(forgotten, original, typed);
    forgotten.forget();
    expect(write(forgotten, typed, erased)).toBe(erased);
  });

  it("forgets a write once a later one changes its bytes", () => {
    const changed = doc("First.\n\nHo\n\nSecond.");
    expect(write(createLatexRestoredBytes(), original, typed, changed, erased)).toBe(erased);
  });

  it("reads no document while typing, and keeps a fixed number of writes", () => {
    const restored = createLatexRestoredBytes();
    let reads = 0;
    const counted = (source: string) => {
      reads++;
      return project(source);
    };
    const paragraphs = Array.from({ length: 300 }, (_, index) => `Paragraph ${index}.`);
    const start = doc(`First.\n\n  ${paragraphs.join("\n\n")}`);
    let source = write(restored, start, doc(`First.\n\nHi\n\n${paragraphs.join("\n\n")}`))!;
    for (let index = 0; index < 40; index++) {
      const next = source.replace(`Paragraph ${index}.`, `Paragraph ${index}.x`);
      source = restored.restore(project(source), change(source, next), counted)!.source;
    }
    expect(reads).toBe(0);
    const cleared = source.replace("Hi\n\n", "");
    expect(restored.restore(project(source), change(source, cleared), counted)?.source).toBe(
      cleared,
    );
  });
});
