import { Fragment, type Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { Mapping, Transform } from "prosemirror-transform";
import { describe, expect, it } from "vite-plus/test";

import { ScientReplaceBlocksStep, type ScientBlockRun } from "./replaceBlocksStep";
import { scientMarkdownSchema } from "./schema";

const paragraph = (text: string) =>
  scientMarkdownSchema.nodes.paragraph!.create(null, text ? scientMarkdownSchema.text(text) : null);

function documentOf(count: number): ProseMirrorNode {
  return scientMarkdownSchema.topNodeType.create(
    null,
    Array.from({ length: count }, (_, index) => paragraph(`Block ${index}`)),
  );
}

function random(seed: number): (limit: number) => number {
  let value = seed;
  return (limit) => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value % limit;
  };
}

/** Random ordered runs on block boundaries, some empty insertions, some deletions. */
function randomRuns(doc: ProseMirrorNode, next: (limit: number) => number): ScientBlockRun[] {
  const boundaries: number[] = [0];
  doc.forEach((node, offset) => boundaries.push(offset + node.nodeSize));
  const runs: ScientBlockRun[] = [];
  let index = 0;
  while (index < boundaries.length) {
    index += 1 + next(4);
    if (index >= boundaries.length) break;
    const span = next(3);
    const from = boundaries[index]!;
    const to = boundaries[Math.min(boundaries.length - 1, index + span)]!;
    const nodes = Array.from({ length: next(3) }, (_, n) => paragraph(`New ${index}.${n}`));
    runs.push({ from, to, nodes: Fragment.from(nodes) });
    index += span;
  }
  return runs;
}

/** The same change as ordinary replace steps, last run first. */
function stepwise(doc: ProseMirrorNode, runs: ReadonlyArray<ScientBlockRun>): Transform {
  const transform = new Transform(doc);
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]!;
    transform.replaceWith(run.from, run.to, run.nodes);
  }
  return transform;
}

describe("ScientReplaceBlocksStep", () => {
  it("changes and maps the document exactly like the equivalent replace steps", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = random(seed);
      const doc = documentOf(5 + next(30));
      const runs = randomRuns(doc, next);
      const step = new ScientReplaceBlocksStep(runs);
      const result = step.apply(doc);
      expect(result.failed).toBeNull();
      const expected = stepwise(doc, runs);
      expect(result.doc!.eq(expected.doc)).toBe(true);
      // Untouched blocks are the same objects.
      const map = step.getMap();
      doc.forEach((node, offset) => {
        if (runs.some((run) => run.from <= offset && offset < run.to)) return;
        expect(result.doc!.nodeAt(map.map(offset, 1))).toBe(node);
      });
      for (let position = 0; position <= doc.content.size; position += 1) {
        for (const assoc of [-1, 1]) {
          expect(map.map(position, assoc)).toBe(expected.mapping.map(position, assoc));
        }
      }
      // Undo: the inverse restores the document.
      const inverted = step.invert(doc).apply(result.doc!);
      expect(inverted.doc!.eq(doc)).toBe(true);
      // JSON round trip.
      const restored = ScientReplaceBlocksStep.fromJSON(scientMarkdownSchema, step.toJSON());
      expect(restored.apply(doc).doc!.eq(result.doc!)).toBe(true);
    }
  });

  it("sets block attributes in place without moving positions inside them", () => {
    const doc = scientMarkdownSchema.topNodeType.create(null, [
      paragraph("one"),
      paragraph("two"),
      paragraph("three"),
    ]);
    const second = doc.child(0).nodeSize;
    const step = new ScientReplaceBlocksStep(
      [{ from: 0, to: second, nodes: Fragment.from(paragraph("ONE")) }],
      [{ pos: second, attrs: { ...doc.child(1).attrs, sourceId: "renamed" } }],
    );
    const result = step.apply(doc).doc!;
    expect(result.child(1).attrs.sourceId).toBe("renamed");
    expect(result.child(1).textContent).toBe("two");
    expect(result.child(2)).toBe(doc.child(2));
    expect(step.getMap().map(second + 2)).toBe(second + 2);
    const back = step.invert(doc).apply(result).doc!;
    expect(back.eq(doc)).toBe(true);
  });

  it("fails instead of cutting inside a block", () => {
    const doc = documentOf(3);
    expect(
      new ScientReplaceBlocksStep([{ from: 1, to: 4, nodes: Fragment.empty }]).apply(doc).failed,
    ).not.toBeNull();
    expect(
      new ScientReplaceBlocksStep([], [{ pos: 2, attrs: doc.child(0).attrs }]).apply(doc).failed,
    ).not.toBeNull();
  });

  it("maps over an earlier change, and gives up when its range was deleted", () => {
    const doc = documentOf(6);
    const boundary = (index: number) => {
      let position = 0;
      for (let n = 0; n < index; n += 1) position += doc.child(n).nodeSize;
      return position;
    };
    const step = new ScientReplaceBlocksStep([
      { from: boundary(4), to: boundary(5), nodes: Fragment.from(paragraph("X")) },
    ]);
    const earlier = new Transform(doc).delete(boundary(0), boundary(1));
    const mapped = step.map(earlier.mapping)!;
    const applied = mapped.apply(earlier.doc).doc!;
    expect(applied.child(3).textContent).toBe("X");
    const covering = new Transform(doc).delete(boundary(3), boundary(6));
    expect(step.map(new Mapping(covering.mapping.maps))).toBeNull();
  });

  it("maps a selection through an editor transaction like the replace steps", () => {
    const doc = documentOf(20);
    const inside = doc.child(0).nodeSize * 7 + 3;
    const runs = randomRuns(doc, random(9)).filter(
      (run) => run.to <= inside - 3 || run.from > inside,
    );
    const tr = EditorState.create({ doc }).tr.setSelection(TextSelection.create(doc, inside));
    tr.step(new ScientReplaceBlocksStep(runs));
    expect(tr.selection.head).toBe(stepwise(doc, runs).mapping.map(inside));
    expect(tr.doc.resolve(tr.selection.head).parent.textContent).toBe("Block 7");
  });
});
