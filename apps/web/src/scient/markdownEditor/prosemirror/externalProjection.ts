import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import { Fragment, type Node as ProseMirrorNode } from "prosemirror-model";
import { closeHistory } from "prosemirror-history";
import type { EditorState, Transaction } from "prosemirror-state";

import {
  createScientMarkdownProjection,
  projectScientMarkdownSource,
  type ScientMarkdownProjection,
} from "./projection";
import { withMarkdownSourceId } from "./schema";

function sameContent(a: ProseMirrorNode, b: ProseMirrorNode): boolean {
  const attrs = (node: ProseMirrorNode) =>
    Object.fromEntries(
      Object.entries(node.attrs).filter(([key]) => key !== "sourceId" && key !== "sourceCopyId"),
    );
  if (
    a.type !== b.type ||
    a.text !== b.text ||
    a.childCount !== b.childCount ||
    JSON.stringify(attrs(a)) !== JSON.stringify(attrs(b)) ||
    JSON.stringify(a.marks) !== JSON.stringify(b.marks)
  )
    return false;
  for (let i = 0; i < a.childCount; i++) if (!sameContent(a.child(i), b.child(i))) return false;
  return true;
}

const IDENTITY_ATTRS = ["sourceId", "sourceCopyId"] as const;

/**
 * Replaces `from`..`to` with `nodes` by the smallest step that gives the same document, found
 * with ProseMirror's own diff. A block that takes another's place is compared under that
 * block's identity, so only its changed text is replaced; the identity is set after.
 */
function replaceNarrowly(
  tr: Transaction,
  from: number,
  to: number,
  nodes: readonly ProseMirrorNode[],
): void {
  const before = tr.doc.slice(from, to).content;
  const after = Fragment.from(
    nodes.map((node, index) => {
      const old = index < before.childCount ? before.child(index) : null;
      if (!old || old.type !== node.type) return node;
      const attrs: Record<string, unknown> = { ...node.attrs };
      for (const name of IDENTITY_ATTRS) if (name in attrs) attrs[name] = old.attrs[name];
      return node.type.create(attrs, node.content, node.marks);
    }),
  );
  const start = before.findDiffStart(after);
  if (start === null) return;
  const end = before.findDiffEnd(after)!;
  let endA = end.a;
  let endB = end.b;
  if (endA < start) {
    endB += start - endA;
    endA = start;
  }
  if (endB < start) {
    endA += start - endB;
    endB = start;
  }
  tr.replace(from + start, from + endA, tr.doc.copy(after).slice(start, endB));
}

/**
 * Pairs the unchanged blocks a patch rewrote with their old places: the blocks at its start and
 * end that match, then blocks whose source appears once on each side, kept in order.
 */
function unchangedPairs(
  oldKeys: readonly string[],
  newKeys: readonly string[],
): [oldIndex: number, newIndex: number][] {
  const pairs: [number, number][] = [];
  let head = 0;
  while (head < oldKeys.length && head < newKeys.length && oldKeys[head] === newKeys[head]) {
    pairs.push([head, head]);
    head += 1;
  }
  let tail = 0;
  while (
    tail < oldKeys.length - head &&
    tail < newKeys.length - head &&
    oldKeys[oldKeys.length - 1 - tail] === newKeys[newKeys.length - 1 - tail]
  )
    tail += 1;
  const count = (keys: readonly string[], key: string) =>
    keys.slice(head, keys.length - tail).filter((other) => other === key).length;
  const anchors: [number, number][] = [];
  for (let oldIndex = head; oldIndex < oldKeys.length - tail; oldIndex += 1) {
    const key = oldKeys[oldIndex]!;
    if (count(oldKeys, key) !== 1 || count(newKeys, key) !== 1) continue;
    const newIndex = newKeys.indexOf(key, head);
    if (newIndex < newKeys.length - tail) anchors.push([oldIndex, newIndex]);
  }
  // The longest run of anchors in the same order on both sides.
  const runs = anchors.map(() => 1);
  const previous = anchors.map(() => -1);
  for (let index = 0; index < anchors.length; index += 1)
    for (let before = 0; before < index; before += 1)
      if (anchors[before]![1] < anchors[index]![1] && runs[before]! + 1 > runs[index]!) {
        runs[index] = runs[before]! + 1;
        previous[index] = before;
      }
  const ordered: [number, number][] = [];
  for (let index = runs.indexOf(Math.max(0, ...runs)); index >= 0; index = previous[index]!)
    ordered.unshift(anchors[index]!);
  pairs.push(...ordered);
  for (let index = tail; index > 0; index -= 1)
    pairs.push([oldKeys.length - index, newKeys.length - index]);
  return pairs;
}

/** Prepare before mutating any live state. Unchanged blocks keep their node views and identities. */
export function prepareScientExternalProjection(
  state: EditorState,
  ranges: readonly { readonly from: number; readonly to: number }[],
  update: MarkdownExternalUpdate,
): { state: EditorState; projection: ScientMarkdownProjection } | null {
  if (ranges.length !== state.doc.childCount) return null;
  const next = createScientMarkdownProjection(update.source);
  const patches = [...update.patches].sort((a, b) => a.start - b.start);
  const positions = [0];
  state.doc.forEach((node) => positions.push(positions[positions.length - 1]! + node.nodeSize));
  const indexAt = (offset: number) =>
    offset === update.previousSource.length
      ? ranges.length
      : ranges.findIndex((range) => range.from === offset);
  const nodes = Array.from({ length: next.document.childCount }, (_, index) =>
    next.document.child(index),
  );
  const ledgerBlocks = [...next.ledger.blocks];
  if (nodes.length !== ledgerBlocks.length) return null;
  const reused = new Map<number, number>();
  for (let oldIndex = 0; oldIndex < ranges.length; oldIndex++) {
    const range = ranges[oldIndex]!;
    if (patches.some((patch) => patch.start < range.to && patch.end > range.from)) continue;
    let shift = 0;
    for (const patch of patches)
      if (patch.end <= range.from) shift += patch.replacement.length - (patch.end - patch.start);
    const newIndex = ledgerBlocks.findIndex((block) => block.start === range.from + shift);
    if (newIndex < 0) return null;
    const block = ledgerBlocks[newIndex]!;
    const oldEnd = ranges[oldIndex + 1]?.from ?? update.previousSource.length;
    if (
      update.previousSource.slice(range.from, oldEnd) !==
      update.source.slice(block.start, block.end)
    )
      return null;
    // Exact unchanged source and unchanged document context establish ownership.
    // A fresh parse need not equal the live node: trailing spaces and incomplete
    // Markdown delimiters are legitimate in-progress typing, not external edits.
    reused.set(newIndex, oldIndex);
  }
  const oldSource = (index: number) =>
    update.previousSource.slice(
      ranges[index]!.from,
      ranges[index + 1]?.from ?? update.previousSource.length,
    );
  const newSource = (index: number) =>
    update.source.slice(ledgerBlocks[index]!.start, ledgerBlocks[index]!.end);
  const mapped: {
    start: number;
    end: number;
    added: number[];
    pairs: [number, number][];
  }[] = [];
  for (const [index, patch] of patches.entries()) {
    const start = indexAt(patch.start);
    const end = indexAt(patch.end);
    if (start < 0 || end < start) return null;
    const shift = patches
      .slice(0, index)
      .reduce((sum, prior) => sum + prior.replacement.length - (prior.end - prior.start), 0);
    const from = patch.start + shift;
    const to = from + patch.replacement.length;
    const added = ledgerBlocks.flatMap((block, i) =>
      block.start >= from && block.end <= to ? [i] : [],
    );
    const removed = Array.from({ length: end - start }, (_, i) => start + i);
    // Blocks a patch rewrote unchanged are left in place; only their identity is set.
    const pairs = unchangedPairs(removed.map(oldSource), added.map(newSource)).map(
      ([oldIndex, newIndex]): [number, number] => [removed[oldIndex]!, added[newIndex]!],
    );
    mapped.push({ start, end, added, pairs });
  }
  for (let index = 0; index < ledgerBlocks.length; index++) {
    const oldIndex = reused.get(index);
    const previous = oldIndex === undefined ? undefined : state.doc.child(oldIndex);
    const id =
      typeof previous?.attrs.sourceId === "string" && previous.attrs.sourceId.length > 0
        ? previous.attrs.sourceId
        : `external-${update.editVersion}-${index}`;
    nodes[index] = withMarkdownSourceId(previous ?? nodes[index]!, id);
    ledgerBlocks[index] = { ...ledgerBlocks[index]!, id };
  }
  /** The update as one transaction: each rewritten span replaced whole, or only what changed. */
  const build = (narrow: boolean): Transaction | null => {
    const tr = closeHistory(state.tr).setMeta("addToHistory", false);
    for (const patch of mapped.toReversed()) {
      const added = patch.added.map((index) => nodes[index]!);
      if (!narrow) {
        tr.replaceWith(positions[patch.start]!, positions[patch.end]!, added);
        continue;
      }
      // Each stretch between unchanged blocks, last first so earlier positions hold.
      const bounds = [
        [patch.start - 1, (patch.added[0] ?? 0) - 1],
        ...patch.pairs,
        [patch.end, (patch.added.at(-1) ?? -1) + 1],
      ];
      for (let index = bounds.length - 1; index > 0; index -= 1) {
        const [oldStart, newStart] = bounds[index - 1]!;
        const [oldEnd, newEnd] = bounds[index]!;
        const inserted = patch.added
          .filter((block) => block > newStart! && block < newEnd!)
          .map((block) => nodes[block]!);
        replaceNarrowly(tr, positions[oldStart! + 1]!, positions[oldEnd!]!, inserted);
      }
    }
    if (tr.doc.childCount !== nodes.length) return null;
    let position = 0;
    for (let index = 0; index < nodes.length; index++) {
      const actual = tr.doc.child(index);
      if (!sameContent(actual, nodes[index]!)) return null;
      for (const name of IDENTITY_ATTRS)
        if (name in actual.attrs && actual.attrs[name] !== nodes[index]!.attrs[name])
          tr.setNodeAttribute(position, name, nodes[index]!.attrs[name]);
      position += actual.nodeSize;
    }
    return tr;
  };
  const wide = build(false);
  if (!wide) return null;
  const narrow = build(true);
  // The smaller steps keep popups on text the update left alone; they must give the same document.
  const tr = narrow?.doc.eq(wide.doc) ? narrow : wide;
  const applied = state.applyTransaction(tr).state;
  if (!applied.doc.eq(tr.doc)) return null;
  const projection = {
    ...next,
    ledger: { ...next.ledger, blocks: ledgerBlocks },
    baselineDocument: applied.doc,
    document: applied.doc,
  };
  if (projectScientMarkdownSource(projection, applied.doc).source !== update.source) return null;
  return { state: applied, projection };
}
