import { Mark, type Fragment, type Node } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { Mapping, StepMap } from "@tiptap/pm/transform";
import type { LatexShownBlocks } from "./latexPendingParagraphs";
import { latexVisualNodeSignature } from "./latexVisualDocument";

function blocks(doc: Node) {
  const result: { node: Node; from: number; signature: string }[] = [];
  doc.forEach((node, from) =>
    result.push({ node, from, signature: latexVisualNodeSignature(node.toJSON()) }),
  );
  return result;
}

const differ = (a: Node, b: Node) =>
  a.type !== b.type || !Mark.sameSet(a.marks, b.marks) || (a.isLeaf && !a.sameMarkup(b));

/** Where two fragments first differ in text or structure: new source ranges alone do not count. */
function shapeDiffStart(a: Fragment, b: Fragment, at = 0): number | null {
  let position = at;
  for (let index = 0; ; index++) {
    if (index === a.childCount || index === b.childCount)
      return a.childCount === b.childCount ? null : position;
    const x = a.child(index);
    const y = b.child(index);
    if (x !== y) {
      if (differ(x, y)) return position;
      if (x.isText && x.text !== y.text) {
        let same = 0;
        while (x.text![same] === y.text![same]) same++;
        return position + same;
      }
      const inner = x.isText ? null : shapeDiffStart(x.content, y.content, position + 1);
      if (inner !== null) return inner;
    }
    position += x.nodeSize;
  }
}

/** Where two fragments last differ, counted from their ends, as `shapeDiffStart` reads them. */
function shapeDiffEnd(
  a: Fragment,
  b: Fragment,
  endA = a.size,
  endB = b.size,
): { a: number; b: number } | null {
  let [positionA, positionB] = [endA, endB];
  for (let indexA = a.childCount, indexB = b.childCount; ;) {
    if (indexA === 0 || indexB === 0)
      return indexA === indexB ? null : { a: positionA, b: positionB };
    const x = a.child(--indexA);
    const y = b.child(--indexB);
    if (x !== y) {
      if (differ(x, y)) return { a: positionA, b: positionB };
      if (x.isText && x.text !== y.text) {
        const [left, right] = [x.text!, y.text!];
        let same = 0;
        while (
          same < Math.min(left.length, right.length) &&
          left[left.length - same - 1] === right[right.length - same - 1]
        )
          same++;
        return { a: positionA - same, b: positionB - same };
      }
      const inner = x.isText
        ? null
        : shapeDiffEnd(x.content, y.content, positionA - 1, positionB - 1);
      if (inner) return inner;
    }
    positionA -= x.nodeSize;
    positionB -= y.nodeSize;
  }
}

/**
 * Reprojection changes source IDs too; anchor selection to actual content. With `shown`, each
 * block of `before` is the block of `after` at that index (or gone, at -1), as the reprojection
 * placed it; a caret in a pending paragraph that left goes to the end of the block above.
 */
export function latexProjectionSelection(
  before: Node,
  after: Node,
  selection: Selection,
  shown?: LatexShownBlocks,
): Selection {
  const oldBlocks = blocks(before);
  const newBlocks = blocks(after);
  const mapping = new Mapping();
  let oldIndex = 0;
  let newIndex = 0;
  let shift = 0;
  const patch = (from: number, oldSize: number, newSize: number) => {
    if (!oldSize && !newSize) return;
    mapping.appendMap(new StepMap([from + shift, oldSize, newSize]));
    shift += newSize - oldSize;
  };
  const replaceUntil = (oldEnd: number, newEnd: number) => {
    const from = oldBlocks[oldIndex]?.from ?? before.content.size;
    const to = oldBlocks[oldEnd]?.from ?? before.content.size;
    const newFrom = newBlocks[newIndex]?.from ?? after.content.size;
    const newTo = newBlocks[newEnd]?.from ?? after.content.size;
    if (oldEnd - oldIndex === 1 && newEnd - newIndex === 1) {
      const oldNode = oldBlocks[oldIndex]!.node;
      const newNode = newBlocks[newIndex]!.node;
      if (oldNode.type === newNode.type && oldNode.isLeaf && oldNode.nodeSize === newNode.nodeSize)
        return;
      // Only its formatting changed: every place in it stays.
      if (
        oldNode.type === newNode.type &&
        oldNode.content.size === newNode.content.size &&
        oldNode.textContent === newNode.textContent
      )
        return;
      if (oldNode.type === newNode.type && !oldNode.isLeaf) {
        const start = shapeDiffStart(oldNode.content, newNode.content);
        const end = shapeDiffEnd(oldNode.content, newNode.content);
        if (start !== null && end) {
          const overlap = start - Math.min(end.a, end.b);
          patch(
            from + 1 + start,
            end.a + Math.max(0, overlap) - start,
            end.b + Math.max(0, overlap) - start,
          );
        }
        return;
      }
    }
    patch(from, to - from, newTo - newFrom);
  };
  if (shown?.blocks.length === oldBlocks.length)
    return shownSelection(before, after, selection, shown);
  // Ordered content anchors retain unchanged blocks even when several other
  // blocks changed. Duplicate paragraphs are matched in document order.
  const locations = new Map<string, number[]>();
  newBlocks.forEach((block, index) => {
    const positions = locations.get(block.signature) ?? [];
    positions.push(index);
    locations.set(block.signature, positions);
  });
  // Reserve equal ends first: editing the first of two identical paragraphs
  // must not make it take the second paragraph's selection anchor.
  while (
    oldIndex < oldBlocks.length &&
    newIndex < newBlocks.length &&
    oldBlocks[oldIndex]!.signature === newBlocks[newIndex]!.signature
  ) {
    oldIndex++;
    newIndex++;
  }
  let oldEnd = oldBlocks.length;
  let newEnd = newBlocks.length;
  while (
    oldEnd > oldIndex &&
    newEnd > newIndex &&
    oldBlocks[oldEnd - 1]!.signature === newBlocks[newEnd - 1]!.signature
  ) {
    oldEnd--;
    newEnd--;
  }
  for (let index = oldIndex; index < oldEnd; index++) {
    const match = locations
      .get(oldBlocks[index]!.signature)
      ?.find((at) => at >= newIndex && at < newEnd);
    if (match === undefined) continue;
    replaceUntil(index, match);
    oldIndex = index + 1;
    newIndex = match + 1;
  }
  replaceUntil(oldEnd, newEnd);
  return mapped(selection, after, mapping);
}

function mapped(selection: Selection, after: Node, mapping: Mapping): Selection {
  try {
    return selection.map(after, mapping);
  } catch {
    // A removed node/cell selection needs a nearby text caret instead.
    return TextSelection.between(
      after.resolve(Math.max(0, Math.min(mapping.map(selection.anchor), after.content.size))),
      after.resolve(Math.max(0, Math.min(mapping.map(selection.head), after.content.size))),
    );
  }
}

/** The places of a block's content that a change to `a` from `b` keeps, as one replaced range. */
function blockChange(a: Node, b: Node): [number, number, number] | null {
  if (a.type === b.type && a.isLeaf && a.nodeSize === b.nodeSize) return null;
  // Only its formatting changed: every place in it stays.
  if (a.type === b.type && a.content.size === b.content.size && a.textContent === b.textContent)
    return null;
  if (a.type !== b.type || a.isLeaf) return [0, a.nodeSize, b.nodeSize];
  const start = shapeDiffStart(a.content, b.content);
  const end = shapeDiffEnd(a.content, b.content);
  if (start === null || !end) return null;
  const overlap = start - Math.min(end.a, end.b);
  return [1 + start, end.a + Math.max(0, overlap) - start, end.b + Math.max(0, overlap) - start];
}

/**
 * `selection` mapped through a reprojection whose blocks were placed as `shown` says, inside
 * containers too. A caret in a pending paragraph that left goes to the end of the block above
 * it in the same container, or to the container's start.
 */
function shownSelection(
  before: Node,
  after: Node,
  selection: Selection,
  shown: LatexShownBlocks,
): Selection {
  const mapping = new Mapping();
  let shift = 0;
  let caret: [number, -1 | 1] | null = null;
  const patch = (from: number, oldSize: number, newSize: number) => {
    if (!oldSize && !newSize) return;
    mapping.appendMap(new StepMap([from + shift, oldSize, newSize]));
    shift += newSize - oldSize;
  };
  const starts = (node: Node, start: number) => {
    const result: number[] = [];
    node.forEach((_child, offset) => result.push(start + offset));
    result.push(start + node.content.size);
    return result;
  };
  const level = (a: Node, aStart: number, b: Node, bStart: number, places: LatexShownBlocks) => {
    const old = starts(a, aStart);
    const next = starts(b, bStart);
    let oldIndex = 0;
    let newIndex = 0;
    const gap = (oldEnd: number, newEnd: number) =>
      patch(old[oldIndex]!, old[oldEnd]! - old[oldIndex]!, next[newEnd]! - next[newIndex]!);
    for (const [index, at] of places.blocks.entries()) {
      const child = a.child(index);
      const head = selection.head;
      if (
        at < 0 &&
        selection.empty &&
        child.type.name === "paragraph" &&
        !child.content.size &&
        head > old[index]! &&
        head < old[index + 1]!
      ) {
        const above = places.blocks.slice(0, index).findLast((place) => place >= 0);
        caret = above === undefined ? [bStart, 1] : [next[above + 1]! - 1, -1];
      }
      if (at < newIndex) continue;
      gap(index, at);
      const inner = places.inner.get(index);
      if (inner && inner.blocks.length === child.childCount)
        level(child, old[index]! + 1, b.child(at), next[at]! + 1, inner);
      else {
        const change = blockChange(child, b.child(at));
        if (change) patch(old[index]! + change[0], change[1], change[2]);
      }
      oldIndex = index + 1;
      newIndex = at + 1;
    }
    gap(old.length - 1, next.length - 1);
  };
  level(before, 0, after, 0, shown);
  if (caret) return Selection.near(after.resolve(caret[0]), caret[1]);
  return mapped(selection, after, mapping);
}
