import type { JSONContent } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { AttrStep, ReplaceAroundStep, type Mapping } from "@tiptap/pm/transform";
import type { LatexVisualDocument } from "./latexVisualDocument";

import { latexExamItemCommand } from "./latexExamLists";

interface ListSource {
  readonly environment: string;
  readonly items: readonly {
    readonly from: number;
    readonly to: number;
    readonly bodyFrom: number;
    readonly blocks: LatexVisualDocument["blocks"];
  }[];
}

/** Every item the projection drew, in document order, from the item ranges its lists record. */
export function projectedItems(
  blocks: LatexVisualDocument["blocks"],
  base: number,
): (Range & { opener: string; range: Range })[] {
  return blocks.flatMap((block) => {
    const list = ((block.sourceNode ?? block.node).attrs?.sourceMeta ?? null) as ListSource | null;
    if (!list?.items) return [];
    const at = base + block.from;
    const opener = latexExamItemCommand(list.environment) ?? "\\item";
    return list.items.flatMap((item) => [
      { from: at + item.from, to: at + item.to, opener, range: item },
      ...projectedItems(item.blocks, at + item.bodyFrom),
    ]);
  });
}

interface Range {
  readonly from: number;
  readonly to: number;
}

interface Carry {
  readonly before: readonly Range[];
  readonly after: readonly Range[];
  readonly removed: Range | null;
  readonly place: number | null;
  readonly bytes: string;
}

/** A source operation owns exactly the whole ranges it removes and inserts. */
function carried({ before, after, removed, place, bytes }: Carry): boolean {
  if (
    removed &&
    (!before.some((item) => item.from === removed.from) ||
      !before.some((item) => item.to === removed.to))
  )
    return false;
  const taken = removed ? removed.to - removed.from : 0;
  const shift = (offset: number, end: boolean) =>
    offset -
    (removed && offset >= removed.to ? taken : 0) +
    (place !== null && (end ? offset > place : offset >= place) ? bytes.length : 0);
  const kept = new Set(
    before
      .filter((item) => !removed || item.from < removed.from || item.to > removed.to)
      .map((item) => `${shift(item.from, false)}:${shift(item.to, true)}`),
  );
  const put = after.filter((item) => !kept.delete(`${item.from}:${item.to}`));
  if (kept.size || place === null) return !kept.size && !put.length;
  const start = place - (removed && place > removed.from ? taken : 0);
  return (
    put.every((item) => item.from >= start && item.to <= start + bytes.length) &&
    put.some((item) => item.from === start) &&
    put.some((item) => item.to === start + bytes.length)
  );
}

type Item = { readonly attrs?: JSONContent["attrs"] };
export function latexItemOpener(item: Item): string | null {
  const label: unknown = item.attrs?.sourceMeta?.itemSource;
  const opening: unknown = item.attrs?.latexExamItem?.opening;
  return label === undefined && opening === undefined ? null : JSON.stringify([label, opening]);
}

/** Each interval still containing original tokens, including atoms and container boundaries.
 * A ReplaceAroundStep has two changed intervals. Its gap travels with the lifted content. */
function surviving(range: Range, mapping: Mapping): Range[] {
  let ranges = [range];
  for (const map of mapping.maps) {
    ranges = ranges.flatMap(({ from, to }) => {
      const kept: Range[] = [];
      const keep = (end: number) => {
        if (from < end) kept.push({ from: map.map(from, 1), to: map.map(end, -1) });
      };
      map.forEach((start, end) => {
        if (end <= from || start >= to) return;
        keep(start);
        from = Math.max(from, end);
      });
      keep(to);
      return kept;
    });
  }
  return ranges;
}

/** A lift moves a nested item's tokens with that item's opener. Its parent
 * still owns the surrounding prose and boundaries, including both list edges. */
function ownIntervals(item: Position, mapping: Mapping) {
  const result: Range[] = [];
  let from = item.from;
  item.node.descendants((node, offset) => {
    if (node.type.name !== "listItem") return;
    const to = item.from + 1 + offset;
    result.push(...surviving({ from, to }, mapping));
    from = to + node.nodeSize;
    return false;
  });
  result.push(...surviving({ from, to: item.to }, mapping));
  return result;
}

interface Position extends Range {
  readonly node: DocumentNode;
  readonly list: number;
}

/** A list path in this version is identified by the position of its opening token.
 * Index and offsets alone repeat in sibling and nested lists. */
function positions(doc: DocumentNode) {
  const items = new Map<number, Position>();
  doc.descendants((node, from) => {
    if (node.type.name === "listItem")
      items.set(from, { node, from, to: from + node.nodeSize, list: doc.resolve(from).before() });
  });
  return items;
}

function owner(doc: DocumentNode, items: Map<number, Position>, pos: number) {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const item = items.get($pos.before(depth));
    if (item) return item;
  }
  return undefined;
}

/** Validate the projected source range at every list path, including lists inside frames. */
function projectedOwners(
  projection: LatexVisualDocument,
  old: Map<number, Position>,
  pending: boolean,
  ranges: Map<Position, Range>,
) {
  const entries = old.values();
  function visit(node: JSONContent): boolean {
    const list = node.attrs?.sourceMeta;
    return (node.content ?? []).every((child, index) => {
      if (child.type === "listItem") {
        const item = entries.next().value;
        const meta = child.attrs?.sourceMeta;
        const range: Range | undefined = list?.items?.[index];
        if (
          !item ||
          !range ||
          range.from !== meta?.from ||
          list.raw.slice(range.from, range.to) !== meta.source ||
          latexItemOpener(child) !== latexItemOpener(item.node)
        )
          return false;
        ranges.set(item, range);
        // A flush just before a structural key may have a scheduled metadata repair.
        const live = item.node.attrs.sourceMeta;
        if (!pending && (live?.from !== meta.from || live.source !== meta.source)) return false;
      }
      return visit(child);
    });
  }
  return visit(projection.content) && entries.next().done;
}

interface LiveEdit {
  readonly projection: LatexVisualDocument;
  readonly transaction: Transaction;
  readonly pendingRepair?: boolean;
}

/** Prove ownership before publishing a structural transaction. Ordinary typing cannot
 * cross a paragraph boundary. A source carry has its own exact removal/insertion map. */
export interface LatexItemProof {
  readonly removed: readonly Range[];
  readonly edited: ReadonlySet<Range>;
}

export function latexItemOpenersKept(edit: Carry): boolean;
export function latexItemOpenersKept(edit: LiveEdit): LatexItemProof | false;
export function latexItemOpenersKept(edit: LiveEdit | Carry): boolean | LatexItemProof {
  if ("removed" in edit) return carried(edit);
  const { transaction: tr, projection } = edit;
  const old = positions(tr.before);
  const next = positions(tr.doc);
  const edited = new Set<Range>();
  if (!old.size && !next.size) return { removed: [], edited };
  const ranges = new Map<Position, Range>();
  const deleted = new Set<Range>();
  if (!projectedOwners(projection, old, edit.pendingRepair === true, ranges)) return false;
  const claimed = new Map<number, Position>();
  const lifted = tr.steps.some((step) => step instanceof ReplaceAroundStep);
  for (const item of old.values()) {
    const opening = tr.mapping.mapResult(item.from, 1);
    if (opening.deleted) continue;
    const successor = next.get(opening.pos);
    if (!successor) return false;
    const expected = latexItemOpener(item.node);
    if (expected !== latexItemOpener(successor.node)) {
      // Only a step explicitly addressing this item's opening can edit it.
      const targeted = tr.steps.some(
        (step, index) =>
          step instanceof AttrStep &&
          (step.attr === "latexExamItem" || step.attr === "sourceMeta") &&
          step.pos === tr.mapping.slice(0, index).map(item.from, 1),
      );
      if (!targeted) return false;
      edited.add(ranges.get(item)!);
    }
    if (claimed.has(opening.pos)) return false;
    claimed.set(opening.pos, item);
  }
  for (const item of next.values()) {
    if (!claimed.has(item.from) && latexItemOpener(item.node) !== null) return false;
  }
  for (const item of old.values()) {
    const remaining = surviving(item, tr.mapping);
    if (!remaining.length) {
      deleted.add(ranges.get(item)!);
      continue;
    }
    const start = tr.mapping.mapResult(item.from, 1);
    const successor = start.deleted ? undefined : next.get(start.pos);
    const marked = latexItemOpener(item.node) !== null;
    if (!successor && marked) return false;
    const intervals = lifted && successor ? ownIntervals(item, tr.mapping) : remaining;
    for (const part of intervals) {
      if (successor && part.from >= successor.from && part.to <= successor.to) continue;
      // The right part of an Enter split belongs to a new plain sibling.
      const other = owner(tr.doc, next, part.from) ?? next.get(part.from);
      if (
        successor &&
        other &&
        !claimed.has(other.from) &&
        other.list === successor.list &&
        other.from >= successor.to &&
        part.to <= other.to
      )
        continue;
      // A plain item can be lifted, or joined to another plain sibling.
      if (!successor && lifted && !other) continue;
      const previous = other && claimed.get(other.from);
      if (
        !successor &&
        other &&
        previous &&
        previous.list === item.list &&
        latexItemOpener(other.node) === null &&
        part.to <= other.to
      )
        continue;
      return false;
    }
  }
  // Only a wholly deleted item takes its comments. Skip descendants already
  // included in a removed parent's source range.
  const removed: Range[] = [];
  if (deleted.size)
    for (const { range, from, to } of projectedItems(projection.blocks, 0)) {
      if (deleted.has(range) && from >= (removed.at(-1)?.to ?? 0)) removed.push({ from, to });
    }
  return { removed, edited };
}
