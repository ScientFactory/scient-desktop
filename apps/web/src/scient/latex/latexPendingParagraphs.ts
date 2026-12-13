import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { LATEX_PENDING_AT, latexPendingPositions } from "./latexPendingMarks";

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

/**
 * Where an offset of `before` stands in `after`, both ends of a change being kept: none when
 * the change replaced it, and both sides, nearer first, when text was inserted exactly there.
 */
function sourceOffsets(before: string, after: string) {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix++;
  const end = before.length - suffix;
  const shift = after.length - before.length;
  return (offset: number, later: boolean): number[] => {
    if (offset < prefix || (offset === prefix && prefix < end)) return [offset];
    if (offset > end || (offset === end && prefix < end)) return [offset + shift];
    if (offset === prefix) return later ? [offset + shift, offset] : [offset, offset + shift];
    return [];
  };
}

const shownPending = new WeakMap<JSONContent, readonly number[][]>();

/**
 * `next`'s content with `live`'s pending paragraphs kept at their boundaries, held by the
 * neighbours' source mapped from `previous`: after the block before while its end survives,
 * else before the block after. Nested, the index holds while its container does.
 */
export function withLatexPendingParagraphs(
  next: ProjectionLike,
  live: ProseMirrorNode,
  previous: ProjectionLike,
): JSONContent {
  const paths = latexPendingPaths(live);
  if (!paths.length) return next.content;
  const top = new Set(paths.filter((path) => path.length === 1).map((path) => path[0]!));
  const kept: ProseMirrorNode[] = [];
  const keptAt = new Map<number, number>();
  live.forEach((node, _offset, index) => {
    if (top.has(index)) return;
    keptAt.set(index, kept.length);
    kept.push(node);
  });
  const ids = kept.map((node) => node.attrs.sourceId as unknown);
  /** The previous block a kept live node stands for: by place, or by an id no other shares. */
  const blockOf = (index: number | undefined) => {
    if (index === undefined) return undefined;
    if (kept.length === previous.blocks.length) return previous.blocks[index];
    const id = ids[index];
    return id && ids.indexOf(id) === ids.lastIndexOf(id)
      ? previous.blocks.find((block) => block.id === id)
      : undefined;
  };
  const map = sourceOffsets(previous.source, next.source);
  const blockIndex = (offsets: number[], side: "from" | "to") => {
    for (const offset of offsets) {
      const found = next.blocks.findIndex((block) => block[side] === offset);
      if (found >= 0) return found;
    }
    return -1;
  };
  const shown = (next.content.content ?? []).map((node) => ({ node, inner: [] as number[][] }));
  const before = new Map<number, { node: JSONContent; order: number }[]>();
  for (const [order, path] of paths.entries()) {
    const node = live.child(path[0]!);
    if (path.length === 1) {
      const left = blockOf(lastKept(keptAt, path[0]!));
      const right = blockOf(firstKept(keptAt, path[0]!));
      let at: number | undefined = left || right ? undefined : 0;
      const after = left ? blockIndex(map(left.to, false), "to") : -1;
      if (after >= 0) at = after + 1;
      const following = at === undefined && right ? blockIndex(map(right.from, true), "from") : -1;
      if (following >= 0) at = following;
      if (at === undefined) continue;
      before.set(at, [...(before.get(at) ?? []), { node: node.toJSON() as JSONContent, order }]);
      continue;
    }
    const block = blockOf(keptAt.get(path[0]!));
    if (!block) continue;
    const from = map(block.from, true);
    const to = map(block.to, false);
    const index = next.blocks.findIndex(
      (candidate) => from.includes(candidate.from) && to.includes(candidate.to),
    );
    const target = shown[index];
    if (!target) continue;
    const inner = insertedInside(
      target.node,
      node,
      path.slice(1),
      paths.slice(order + 1),
      path[0]!,
    );
    if (!inner) continue;
    target.node = inner.content;
    target.inner.push(inner.path);
  }
  const content: JSONContent[] = [];
  const shownPaths: number[][] = [];
  for (let index = 0; index <= shown.length; index++) {
    for (const { node } of (before.get(index) ?? []).toSorted((a, b) => a.order - b.order)) {
      shownPaths.push([content.length]);
      content.push(node);
    }
    const entry = shown[index];
    if (!entry) continue;
    for (const inner of entry.inner) shownPaths.push([content.length, ...inner]);
    content.push(entry.node);
  }
  if (!shownPaths.length) return next.content;
  const result = { ...next.content, content };
  shownPending.set(result, shownPaths);
  return result;
}

function lastKept(keptAt: ReadonlyMap<number, number>, index: number) {
  for (let at = index - 1; at >= 0; at--) if (keptAt.has(at)) return keptAt.get(at);
  return undefined;
}

function firstKept(keptAt: ReadonlyMap<number, number>, index: number) {
  for (const [at, kept] of keptAt) if (at > index) return kept;
  return undefined;
}

/**
 * `container` (a next block) with the pending paragraph at `path` of the live block `live`
 * put back, when every container on the way has the same kind and the same number of children
 * as the live one without the pending paragraphs still to come (`later`).
 */
function insertedInside(
  container: JSONContent,
  live: ProseMirrorNode,
  path: readonly number[],
  later: readonly number[][],
  top: number,
): { content: JSONContent; path: number[] } | undefined {
  let liveNode = live;
  const chain: JSONContent[] = [container];
  for (const [depth, index] of path.entries()) {
    const next = chain[depth]!;
    if (next.type !== liveNode.type.name) return undefined;
    const prefix = [top, ...path.slice(0, depth)];
    const pendingHere = later.filter(
      (other) =>
        other.length === prefix.length + 1 && prefix.every((value, at) => other[at] === value),
    ).length;
    if (
      (next.content ?? []).length !==
      liveNode.childCount - pendingHere - (depth === path.length - 1 ? 1 : 0)
    )
      return undefined;
    if (depth === path.length - 1) break;
    liveNode = liveNode.child(index);
    const child = (next.content ?? [])[index];
    if (!child) return undefined;
    chain.push(child);
  }
  const paragraph = liveNode.child(path.at(-1)!).toJSON() as JSONContent;
  let rebuilt: JSONContent = {
    ...chain.at(-1)!,
    content: (chain.at(-1)!.content ?? []).toSpliced(path.at(-1)!, 0, paragraph),
  };
  for (let depth = chain.length - 2; depth >= 0; depth--)
    rebuilt = {
      ...chain[depth]!,
      content: (chain[depth]!.content ?? []).toSpliced(path[depth]!, 1, rebuilt),
    };
  return { content: rebuilt, path: [...path] };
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
