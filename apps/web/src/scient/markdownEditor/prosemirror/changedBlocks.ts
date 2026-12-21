import type { Node as ProseMirrorNode } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";

// prosemirror-transform is not a direct dependency; its types come through the transaction.
type Step = Transaction["steps"][number];
type StepMap = Transaction["mapping"]["maps"][number];

/** A changed span of the final document, between top-level positions. */
export interface ChangedRange {
  readonly from: number;
  readonly to: number;
}

export interface ChangedTopLevelBlock {
  readonly index: number;
  readonly node: ProseMirrorNode;
  readonly position: number;
}

/**
 * Past this many separate spans a transaction touched most of the document (a document-wide
 * renumbering), and a caller's full rebuild is cheaper than following each span.
 */
const MAX_CHANGED_RANGES = 256;

function addRange(ranges: ChangedRange[], from: number, to: number): void {
  let index = ranges.length;
  while (index > 0 && ranges[index - 1]!.from > from) index -= 1;
  ranges.splice(index, 0, { from, to });
  // Merge touching neighbours so a contiguous paste of many blocks stays one span.
  let start = Math.max(0, index - 1);
  while (start < ranges.length - 1) {
    const left = ranges[start]!;
    const right = ranges[start + 1]!;
    if (right.from <= left.to) {
      ranges.splice(start, 2, { from: left.from, to: Math.max(left.to, right.to) });
      continue;
    }
    if (start > index) break;
    start += 1;
  }
}

/**
 * The span a step changed, in the document after it. Mark and attribute steps leave positions
 * alone, so their step map is empty and the span comes from the step itself. Null for a step
 * this cannot place (a document attribute, an unknown step type): everything counts as changed.
 */
function stepSpans(step: Step, map: StepMap): ReadonlyArray<ChangedRange> | null {
  // Classes are told apart by their fields: only replace steps carry a slice, mark steps a mark
  // and a range, attribute and node-mark steps a node position.
  const fields = step as Partial<{
    slice: unknown;
    mark: unknown;
    from: number;
    to: number;
    pos: number;
  }>;
  if (fields.slice !== undefined && typeof fields.from === "number") {
    const spans: ChangedRange[] = [];
    map.forEach((_oldStart: number, _oldEnd: number, newStart: number, newEnd: number) =>
      spans.push({ from: newStart, to: newEnd }),
    );
    // A replace that changed nothing at all still names where it ran.
    if (spans.length === 0) spans.push({ from: fields.from, to: fields.from });
    return spans;
  }
  if (fields.mark !== undefined && typeof fields.from === "number" && typeof fields.to === "number")
    return [{ from: fields.from, to: fields.to }];
  // Node attributes and node marks: the node starts at `pos`; touching its first token reaches
  // the top-level block that holds it.
  if (typeof fields.pos === "number") return [{ from: fields.pos, to: fields.pos + 1 }];
  return null;
}

/**
 * Where, in the document after the steps, they changed content, marks or attributes. Each step's
 * span is mapped through every later step, so a span a later step deletes shrinks to its edges.
 * Returns null when a step cannot be placed or the changes are too scattered to follow; the caller
 * then treats the whole document as changed.
 */
export function changedRangesOf(
  steps: ReadonlyArray<Step>,
  maps: ReadonlyArray<StepMap>,
): ReadonlyArray<ChangedRange> | null {
  if (steps.length !== maps.length) return null;
  let ranges: ChangedRange[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const map = maps[index]!;
    if (ranges.length > 0) {
      const mapped: ChangedRange[] = [];
      for (const range of ranges) {
        const from = map.map(range.from, -1);
        addRange(mapped, from, Math.max(from, map.map(range.to, 1)));
      }
      ranges = mapped;
    }
    const spans = stepSpans(steps[index]!, map);
    if (spans === null) return null;
    for (const span of spans) addRange(ranges, span.from, span.to);
    if (ranges.length > MAX_CHANGED_RANGES) return null;
  }
  return ranges;
}

/**
 * The top-level blocks of `doc` that touch a changed span, in document order, once each. A span
 * on the boundary between two blocks touches both, so a block whose neighbour was inserted,
 * deleted or retyped is revisited. Null means "everything".
 */
export function changedTopLevelBlocks(
  doc: ProseMirrorNode,
  ranges: ReadonlyArray<ChangedRange> | null,
): ReadonlyArray<ChangedTopLevelBlock> | null {
  if (ranges === null) return null;
  const blocks: ChangedTopLevelBlock[] = [];
  if (ranges.length === 0 || doc.childCount === 0) return blocks;
  let rangeIndex = 0;
  let position = 0;
  for (let index = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    const end = position + node.nodeSize;
    while (rangeIndex < ranges.length && ranges[rangeIndex]!.to < position) rangeIndex += 1;
    if (rangeIndex === ranges.length) break;
    const range = ranges[rangeIndex]!;
    if (range.from <= end && range.to >= position) blocks.push({ index, node, position });
    position = end;
  }
  return blocks;
}

/** Changed top-level blocks of one transaction's result. */
export function changedTopLevelBlocksOf(
  transaction: Transaction,
): ReadonlyArray<ChangedTopLevelBlock> | null {
  return changedTopLevelBlocks(
    transaction.doc,
    changedRangesOf(transaction.steps, transaction.mapping.maps),
  );
}

/** Changed top-level blocks after several transactions (an `appendTransaction` batch). */
export function changedTopLevelBlocksOfAll(
  transactions: ReadonlyArray<Transaction>,
  doc: ProseMirrorNode,
): ReadonlyArray<ChangedTopLevelBlock> | null {
  const steps: Step[] = [];
  const maps: StepMap[] = [];
  for (const transaction of transactions) {
    steps.push(...transaction.steps);
    maps.push(...transaction.mapping.maps);
  }
  return changedTopLevelBlocks(doc, changedRangesOf(steps, maps));
}

/** The top-level children two documents do not share, by node identity: `[start, end)` in each. */
export interface TopLevelWindow {
  readonly start: number;
  readonly endBefore: number;
  readonly endAfter: number;
}

/**
 * Unchanged top-level blocks keep their node objects, so comparing references from both ends
 * finds the replaced window in O(blocks) pointer comparisons without reading any content.
 */
export function topLevelWindow(before: ProseMirrorNode, after: ProseMirrorNode): TopLevelWindow {
  const shared = Math.min(before.childCount, after.childCount);
  let start = 0;
  while (start < shared && before.child(start) === after.child(start)) start += 1;
  let endBefore = before.childCount;
  let endAfter = after.childCount;
  while (
    endBefore > start &&
    endAfter > start &&
    before.child(endBefore - 1) === after.child(endAfter - 1)
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return { start, endBefore, endAfter };
}
