import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { latexBlockAlignment } from "./latexBlockAlignment";
import { LATEX_PENDING_AT, latexPendingPositions } from "./latexPendingMarks";
import { latexVisualNodeSignature } from "./latexVisualDocument";

/**
 * The pending paragraphs of `doc` as paths of child indices, outermost first: an empty
 * paragraph Enter made, at any depth, kept in the live editor only and written once it has
 * content. Only Enter's mark counts.
 */
function latexPendingPaths(doc: ProseMirrorNode): number[][] {
  const positions = [...latexPendingPositions(doc)];
  const paths: number[][] = [];
  const walk = (node: ProseMirrorNode, start: number, path: number[]) =>
    node.forEach((child, offset, index) => {
      const at = start + offset;
      if (positions.includes(at)) paths.push([...path, index]);
      else if (positions.some((pos) => pos > at && pos < at + child.nodeSize))
        walk(child, at + 1, [...path, index]);
    });
  if (positions.length) walk(doc, 0, []);
  return paths;
}

/** `content` without the children at `indices`, and those at deeper `paths` removed inside. */
function withoutPaths(content: JSONContent, paths: readonly number[][]): JSONContent {
  const children = content.content ?? [];
  const dropped = new Set(paths.filter((path) => path.length === 1).map((path) => path[0]!));
  const deeper = new Map<number, number[][]>();
  for (const path of paths)
    if (path.length > 1) deeper.set(path[0]!, [...(deeper.get(path[0]!) ?? []), path.slice(1)]);
  return {
    ...content,
    content: children.flatMap((child, index) => {
      if (dropped.has(index)) return [];
      const inner = deeper.get(index);
      return [inner ? withoutPaths(child, inner) : child];
    }),
  };
}

/** The content of `doc` to write (`content`, its JSON), without its pending paragraphs. */
export function withoutLatexPendingParagraphs(
  content: JSONContent,
  doc: ProseMirrorNode,
): JSONContent {
  const paths = latexPendingPaths(doc);
  return paths.length && (content.content ?? []).length === doc.childCount
    ? withoutPaths(content, paths)
    : content;
}

interface ProjectionLike {
  readonly source: string;
  readonly content: JSONContent;
  readonly blocks: readonly { readonly id: string; readonly from: number; readonly to: number }[];
}

const shownPending = new WeakMap<JSONContent, readonly number[][]>();
/** For each live child, its index in what is shown, or -1; and the same inside containers. */
export interface LatexShownBlocks {
  readonly blocks: readonly number[];
  readonly inner: ReadonlyMap<number, LatexShownBlocks>;
}

const shownBlocks = new WeakMap<
  JSONContent,
  { readonly live: ProseMirrorNode; readonly shown: LatexShownBlocks }
>();

const signature = (node: JSONContent) => latexVisualNodeSignature(node);

interface Level {
  /** The live container's children; pending ones among them are at `paths` of length 1. */
  readonly live: ProseMirrorNode;
  /** For each live child, the previous child it stands for, or -1. */
  readonly previous: readonly number[];
  readonly previousChildren: readonly JSONContent[];
  readonly nextChildren: readonly JSONContent[];
  readonly previousKeys: readonly string[];
  readonly nextKeys: readonly string[];
  readonly paths: readonly number[][];
}

/**
 * The next children with the live pending paragraphs put back: after the block above while it
 * survives, else before the block below, else not at all. A pending paragraph deeper down goes
 * into the next form of its container, by the same rule. `blocks` maps each live child to its
 * index in `content`, or -1.
 */
function placed(level: Level): { content: JSONContent[]; shown: number[][] } & LatexShownBlocks {
  const { live, previous, previousKeys, nextKeys, nextChildren, paths } = level;
  const alignment = latexBlockAlignment(previousKeys, nextKeys);
  const pending = new Set(paths.filter((path) => path.length === 1).map((path) => path[0]!));
  const nextOf = (index: number) => {
    const at = previous[index] ?? -1;
    return at < 0 ? -1 : (alignment[at] ?? -1);
  };
  const kept = [...Array(live.childCount).keys()].filter((index) => !pending.has(index));
  // An ordered alignment can keep only one side of a swap. A unique unmatched
  // block can disprove the boundary, but never supplies a new anchor for typing.
  const moved = new Map<string, number>();
  if (pending.size && alignment.includes(-1)) {
    const matched = new Set(alignment);
    nextKeys.forEach((key, index) => {
      if (!matched.has(index)) moved.set(key, moved.has(key) ? -1 : index);
    });
    const seen = new Set<string>();
    previousKeys.forEach((key, index) => {
      if (alignment[index] !== -1) return;
      if (seen.has(key)) moved.delete(key);
      seen.add(key);
    });
  }
  const location = (index: number) => {
    const target = nextOf(index);
    const key = previousKeys[previous[index] ?? -1];
    return target >= 0 || key === undefined ? target : (moved.get(key) ?? -1);
  };
  const before = new Map<number, number[]>();
  for (const index of [...pending].toSorted((a, b) => a - b)) {
    const above = kept.findLast((at) => at < index);
    const below = kept.find((at) => at > index);
    let at = above === undefined && below === undefined ? 0 : -1;
    if (above !== undefined && below !== undefined) {
      const lower = location(below);
      if (lower >= 0 && location(above) > lower) continue;
    }
    if (above !== undefined && nextOf(above) >= 0) at = nextOf(above) + 1;
    else if (below !== undefined && nextOf(below) >= 0) at = nextOf(below);
    if (at >= 0) before.set(at, [...(before.get(at) ?? []), index]);
  }
  const inner = new Map<number, { node: JSONContent; shown: number[][] }>();
  const nested = new Map<number, LatexShownBlocks>();
  for (const index of kept) {
    const deeper = paths.filter((path) => path.length > 1 && path[0] === index);
    const target = nextOf(index);
    const old = level.previousChildren[previous[index] ?? -1];
    const next = nextChildren[target];
    const child = live.child(index);
    // A container that changed in place is read child by child too, for the caret.
    if (!old || !next || child.isTextblock || child.isLeaf) continue;
    if (!deeper.length && (old === next || signature(old) === signature(next))) continue;
    if (child.type.name !== next.type || old.type !== next.type) continue;
    const childPaths = deeper.map((path) => path.slice(1));
    const childPending = new Set(
      childPaths.filter((path) => path.length === 1).map((path) => path[0]!),
    );
    const oldChildren = old.content ?? [];
    let counter = 0;
    const childPrevious = [...Array(child.childCount).keys()].map((at) =>
      childPending.has(at) ? -1 : counter++,
    );
    if (counter !== oldChildren.length) continue;
    const result = placed({
      live: child,
      previous: childPrevious,
      previousChildren: oldChildren,
      nextChildren: next.content ?? [],
      previousKeys: oldChildren.map(signature),
      nextKeys: (next.content ?? []).map(signature),
      paths: childPaths,
    });
    if (deeper.length)
      inner.set(target, { node: { ...next, content: result.content }, shown: result.shown });
    nested.set(index, result);
  }
  const content: JSONContent[] = [];
  const shown: number[][] = [];
  const at = new Map<number, number>();
  for (let index = 0; index <= nextChildren.length; index++) {
    for (const made of before.get(index) ?? []) {
      at.set(made, content.length);
      shown.push([content.length]);
      content.push(live.child(made).toJSON() as JSONContent);
    }
    const next = nextChildren[index];
    if (!next) continue;
    const changed = inner.get(index);
    for (const path of changed?.shown ?? []) shown.push([content.length, ...path]);
    content.push(changed?.node ?? next);
  }
  const blocks = [...Array(live.childCount).keys()].map((index) => {
    if (pending.has(index)) return at.get(index) ?? -1;
    const target = nextOf(index);
    if (target < 0) return -1;
    let offset = target;
    for (const [place, entries] of before) if (place <= target) offset += entries.length;
    return offset;
  });
  return { content, shown, blocks, inner: nested };
}

/**
 * `next`'s content with `live`'s pending paragraphs put back by `placed`, the change from
 * `previous` read as its separate changes (`latexBlockAlignment`). Where the live blocks
 * went is kept for the caret (`latexShownBlocks`).
 */
export function withLatexPendingParagraphs(
  next: ProjectionLike,
  live: ProseMirrorNode,
  previous: ProjectionLike,
): JSONContent {
  const paths = latexPendingPaths(live);
  const top = new Set(paths.filter((path) => path.length === 1).map((path) => path[0]!));
  const kept: number[] = [];
  live.forEach((_node, _offset, index) => {
    if (!top.has(index)) kept.push(index);
  });
  const ids = kept.map((index) => live.child(index).attrs.sourceId as unknown);
  /** The previous block a kept live node stands for: by place, or by an id no other shares. */
  const blockOf = (at: number) => {
    if (kept.length === previous.blocks.length) return at;
    const id = ids[at];
    return id && ids.indexOf(id) === ids.lastIndexOf(id)
      ? previous.blocks.findIndex((block) => block.id === id)
      : -1;
  };
  const liveToPrevious = [...Array(live.childCount).keys()].map((index) =>
    top.has(index) ? -1 : blockOf(kept.indexOf(index)),
  );
  const text = (projection: ProjectionLike) =>
    projection.blocks.map((block) => projection.source.slice(block.from, block.to));
  const result = placed({
    live,
    previous: liveToPrevious,
    previousChildren: previous.content.content ?? [],
    nextChildren: next.content.content ?? [],
    previousKeys: text(previous),
    nextKeys: text(next),
    paths,
  });
  const content = result.shown.length ? { ...next.content, content: result.content } : next.content;
  if (result.shown.length) shownPending.set(content, result.shown);
  shownBlocks.set(content, { live, shown: result });
  return content;
}

/** For `content` shown in place of `live`, where each live block is in it. */
export function latexShownBlocks(
  content: JSONContent,
  live: ProseMirrorNode,
): LatexShownBlocks | undefined {
  const entry = shownBlocks.get(content);
  return entry?.live === live ? entry.shown : undefined;
}

/** Keeps the pending mark on the paragraphs `withLatexPendingParagraphs` put into `shown`. */
export function keepLatexPendingShown(transaction: Transaction, shown: JSONContent) {
  const paths = shownPending.get(shown);
  if (!paths?.length) return transaction;
  const positions: number[] = [];
  for (const path of paths) {
    let node: ProseMirrorNode = transaction.doc;
    let pos = 0;
    for (const [depth, index] of path.entries()) {
      if (index >= node.childCount) break;
      for (let at = 0; at < index; at++) pos += node.child(at).nodeSize;
      node = node.child(index);
      if (depth === path.length - 1) positions.push(pos);
      else pos += 1;
    }
  }
  return transaction.setMeta(LATEX_PENDING_AT, positions);
}

/** A live top-level index as the projection's block index, or -1 for a pending paragraph. */
export function latexProjectionBlockIndex(doc: ProseMirrorNode, index: number): number {
  const top = latexPendingPaths(doc)
    .filter((path) => path.length === 1)
    .map((path) => path[0]!);
  if (top.includes(index)) return -1;
  return index - top.filter((at) => at < index).length;
}
