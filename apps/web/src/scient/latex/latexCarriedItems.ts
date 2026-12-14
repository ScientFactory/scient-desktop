import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { Fragment, Slice, type Node as ProseMirrorNode, type ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, type Selection } from "@tiptap/pm/state";
import { latexExamItemCommand } from "./latexExamLists";
import { latexRepeatsLabel } from "./latexLabelAuthoring";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import type { LatexOwnedSourcePatch, LatexSourceEdit } from "./latexSourceEditPlan";
import { projectLatexVisualDocument, type LatexVisualDocument } from "./latexVisualDocument";

/** Clipboard type naming the opener whole copied items take: a paste puts them between items. */
export const LATEX_ITEMS_CLIPBOARD = "application/x-scient-latex-items";

/** Items' source range (opener, text, nested lists) and the opener their list gives items. */
export interface LatexCarriedItems {
  readonly from: number;
  readonly to: number;
  readonly opener: string;
}

interface ListSource {
  readonly environment: string;
  readonly items: readonly {
    readonly from: number;
    readonly to: number;
    readonly bodyFrom: number;
    readonly blocks: LatexVisualDocument["blocks"];
  }[];
}

/** Whole items to put in: where the caret or drop is, their bytes and the opener they take. */
export interface LatexItemsPut {
  readonly position: number;
  readonly bytes: string;
  readonly opener: string;
}

/** Every item the projection drew, in document order, from the item ranges its lists record. */
function projectedItems(blocks: LatexVisualDocument["blocks"], base: number): LatexCarriedItems[] {
  return blocks.flatMap((block) => {
    const list = ((block.sourceNode ?? block.node).attrs?.sourceMeta ?? null) as ListSource | null;
    if (!list?.items) return [];
    const at = base + block.from;
    const opener = latexExamItemCommand(list.environment) ?? "\\item";
    return list.items.flatMap((item) => [
      { from: at + item.from, to: at + item.to, opener },
      ...projectedItems(item.blocks, at + item.bodyFrom),
    ]);
  });
}

/** Each list item of `doc` by position, with its source range; empty when the two disagree. */
function itemRanges(doc: ProseMirrorNode, projection: LatexVisualDocument, source: string) {
  const items = projection.source === source ? projectedItems(projection.blocks, 0) : [];
  const nodes: { node: ProseMirrorNode; position: number }[] = [];
  doc.descendants((node, position) => {
    if (node.type.name === "listItem") nodes.push({ node, position });
  });
  const ranges = new Map<number, LatexCarriedItems>();
  if (nodes.length !== items.length) return ranges;
  for (const [index, { node, position }] of nodes.entries()) {
    const item = items[index]!;
    if (source.slice(item.from, item.to) !== node.attrs.sourceMeta?.source) return new Map();
    ranges.set(position, item);
  }
  return ranges;
}

/** Whether nothing a reader sees lies between `from` and `to`. */
const blank = (doc: ProseMirrorNode, from: number, to: number) =>
  from <= to && doc.textBetween(from, to, "", "x") === "";

/**
 * The whole items a selection covers: one item selected as a node, or a selection from the
 * start of one item to the start or the end of a later item of the same list.
 */
export function latexSelectedItems(
  doc: ProseMirrorNode,
  selection: Selection,
  projection: LatexVisualDocument,
  source: string,
): LatexCarriedItems | null {
  const ranges = itemRanges(doc, projection, source);
  if (selection instanceof NodeSelection) {
    const item = selection.node.type.name === "listItem" ? ranges.get(selection.from) : null;
    return item ?? null;
  }
  const { $from, $to } = selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name !== "listItem") continue;
    const start = $from.before(depth);
    if (!blank(doc, start, $from.pos)) return null;
    if ($to.depth < depth || $to.before(depth - 1) !== $from.before(depth - 1)) return null;
    const last = $to.index(depth - 1);
    const end = $to.before(depth);
    // To the end of a later item, or to the start of the item after the last; one item's own
    // text is text.
    const starts = blank(doc, end, $to.pos);
    const ends = $to.node(depth).type.name === "listItem" && blank(doc, $to.pos, $to.end(depth));
    if (last <= $from.index(depth - 1) || !(starts || ends)) return null;
    const first = ranges.get(start);
    const next = ranges.get(end);
    if (!first || !next) return null;
    return { from: first.from, to: starts ? next.from : next.to, opener: first.opener };
  }
  return null;
}

/** The depth of the innermost item holding `$position`; null outside every item. */
function itemDepth($position: ResolvedPos): number | null {
  for (let depth = $position.depth; depth > 0; depth--)
    if ($position.node(depth).type.name === "listItem") return depth;
  return null;
}

/** An item's own opener (an `\item[X]` label, points, a title, a mark); null for a plain one. */
const ownOpener = (item: ProseMirrorNode) => {
  const { latexExamItem, sourceMeta } = item.attrs;
  const opening: unknown = latexExamItem?.opening;
  const label: unknown = sourceMeta?.itemSource;
  return opening === undefined && label === undefined ? null : JSON.stringify([opening, label]);
};

/**
 * What a selection copies, cuts or drags: across an item's edge, unless it is whole items, its
 * text, with no item, opener or grading data; otherwise `slice`.
 */
export function latexItemEdgesAsText(slice: Slice, selection: Selection): Slice {
  const { from, to } = selection;
  const doc = selection.$from.doc;
  let crosses = false;
  doc.nodesBetween(from, to, (node, position) => {
    const end = position + node.nodeSize;
    if (node.type.name === "listItem" && ((position > from && position < to) || end < to))
      crosses = true;
    return !crosses;
  });
  if (!crosses || selection instanceof NodeSelection) return slice;
  const paragraph = doc.type.schema.nodes.paragraph!;
  const blocks: ProseMirrorNode[] = [];
  doc.nodesBetween(from, to, (node, position) => {
    if (node.isTextblock) {
      const start = Math.max(from - position - 1, 0);
      const end = Math.min(to - position - 1, node.content.size);
      blocks.push(paragraph.create(null, node.content.cut(start, end)));
      return false;
    }
    // A whole block between items (math, a figure) stays as it is.
    const whole = position >= from && position + node.nodeSize <= to;
    if (!whole || node.type.name === "listItem" || node.type.name.endsWith("List")) return true;
    if (node.isBlock) blocks.push(node);
    return !node.isBlock;
  });
  const open = (block: ProseMirrorNode | undefined) => (block?.isTextblock ? 1 : 0);
  return new Slice(Fragment.from(blocks), open(blocks[0]), open(blocks.at(-1)));
}

/**
 * Whether taking out a selection that is not whole items would move an opener: the item it ends
 * in joins the item it starts in, or leaves its list. Refused when that item is untouched, unless
 * both are plain items of one list, and when only its text would stay, under another opener.
 */
export function latexCutMovesOpener(selection: Selection): boolean {
  if (selection.empty || selection instanceof NodeSelection) return false;
  const { $from, $to } = selection;
  const depth = itemDepth($to);
  if (depth === null || $to.before(depth) < $from.pos) return false;
  const fromDepth = itemDepth($from);
  const joined = fromDepth === null ? null : $from.node(fromDepth);
  const opener = ownOpener($to.node(depth));
  if (!blank($to.doc, $to.start(depth), $to.pos))
    return (
      !!joined &&
      blank($from.doc, $from.start(fromDepth!), $from.pos) &&
      ownOpener(joined) !== opener
    );
  return (
    !joined ||
    fromDepth !== depth ||
    $from.before(depth - 1) !== $to.before(depth - 1) ||
    ownOpener(joined) !== null ||
    opener !== null
  );
}

/**
 * The source offset where items with `opener` go for a caret or drop at `position`: before the
 * item it starts, otherwise after the item it is in. "other" in a list of another kind; null
 * outside any list.
 */
export function latexItemPlace(
  doc: ProseMirrorNode,
  position: number,
  projection: LatexVisualDocument,
  source: string,
  opener: string,
): number | "other" | null {
  const ranges = itemRanges(doc, projection, source);
  const $position = doc.resolve(position);
  for (let depth = $position.depth; depth >= 0; depth--) {
    const node = $position.node(depth);
    const index = $position.index(depth);
    const isList = node.type.name === "bulletList" || node.type.name === "orderedList";
    if (node.type.name !== "listItem" && !isList) continue;
    if (isList) {
      // Between two items: before the next one, or after the last.
      const at = $position.posAtIndex(Math.min(index, node.childCount - 1), depth);
      const item = ranges.get(at);
      if (!item) return null;
      if (item.opener !== opener) return "other";
      return index < node.childCount ? item.from : item.to;
    }
    const start = $position.before(depth);
    const item = ranges.get(start);
    if (!item) return null;
    if (item.opener !== opener) return "other";
    return blank(doc, start, position) ? item.from : item.to;
  }
  return null;
}

/**
 * Whole items' bytes taken out (`removed`) and put in at `place`, for a move, a cut or a paste.
 * Null unless every other item keeps its bytes and the bytes put in read as whole items there.
 */
export function latexCarriedItemsEdit(
  source: string,
  bytes: string,
  removed: { readonly from: number; readonly to: number } | null,
  place: number | null,
  setupSource: string,
): LatexSourceEdit | null {
  if (removed && place !== null && place >= removed.from && place <= removed.to)
    return { source, patches: [] };
  const patches: LatexOwnedSourcePatch[] = [
    ...(removed
      ? [
          {
            start: removed.from,
            end: removed.to,
            expected: source.slice(removed.from, removed.to),
            replacement: "",
          },
        ]
      : []),
    ...(place === null ? [] : [{ start: place, end: place, expected: "", replacement: bytes }]),
  ].sort((left, right) => left.start - right.start);
  const result = applyDocumentSourcePatches(source, patches);
  if (latexMovesReferencedLabel(source, result, patches) || latexRepeatsLabel(source, result))
    return null;
  const setup = setupSource === source ? result : setupSource;
  const before = projectedItems(projectLatexVisualDocument(source, 0, setupSource).blocks, 0);
  const after = projectedItems(projectLatexVisualDocument(result, 0, setup).blocks, 0);
  // Offsets after the edit: removed bytes come out; put bytes go in after an item ending at
  // `place` and before one starting there.
  const taken = removed ? removed.to - removed.from : 0;
  const shift = (offset: number, end: boolean) =>
    offset -
    (removed && offset >= removed.to ? taken : 0) +
    (place !== null && (end ? offset > place : offset >= place) ? bytes.length : 0);
  const kept = before
    .filter((item) => !removed || item.from < removed.from || item.to > removed.to)
    .map((item) => `${shift(item.from, false)}:${shift(item.to, true)}`);
  const read = new Set(after.map((item) => `${item.from}:${item.to}`));
  if (kept.some((item) => !read.has(item))) return null;
  const start = place === null ? 0 : place - (removed && place > removed.from ? taken : 0);
  const put = after.filter((item) => !kept.includes(`${item.from}:${item.to}`));
  return put.every((item) => item.from >= start && item.to <= start + bytes.length) &&
    (place === null
      ? !put.length
      : put.some((item) => item.from === start) &&
        put.some((item) => item.to === start + bytes.length))
    ? { source, patches }
    : null;
}

/** Writes whole items to a clipboard: their bytes, and the opener their list gives items. */
export function latexWriteItems(data: DataTransfer, source: string, items: LatexCarriedItems) {
  const bytes = source.slice(items.from, items.to);
  data.setData("text/plain", bytes);
  data.setData("application/x-latex", bytes);
  data.setData(LATEX_ITEMS_CLIPBOARD, items.opener);
}
