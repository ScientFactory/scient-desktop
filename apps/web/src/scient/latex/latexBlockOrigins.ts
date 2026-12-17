import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { LatexEditTracker } from "./latexEditTracker";
import { latexPendingPositions } from "./latexPendingMarks";

/**
 * Which block each written block was, at every depth: `at[i]` is the old block whose whole
 * content block `i` still is (null when an edit made or changed it), `place[i]` the old block
 * that stood in its place, and `inner[i]` the same for its own blocks in that one. Pending
 * paragraphs are not written and are not counted.
 */
export interface LatexBlockOrigins {
  readonly at: readonly (number | null)[];
  readonly place: readonly (number | null)[];
  readonly inner: readonly (LatexBlockOrigins | null)[];
}

/** The written children of `node`, whose content starts at `start`, and their positions. */
function written(node: ProseMirrorNode, start: number, pending: ReadonlySet<number>) {
  const children: { node: ProseMirrorNode; pos: number }[] = [];
  node.forEach((child, offset) => {
    if (!pending.has(start + offset)) children.push({ node: child, pos: start + offset });
  });
  return children;
}

/**
 * The origins of `doc`'s blocks in the document the source was last accepted for, read from
 * the edits' own mapping, never from equal content. Null when the edits since are unknown or
 * that document did not write `blocks` blocks.
 */
export function latexBlockOrigins(
  tracker: LatexEditTracker | null,
  doc: ProseMirrorNode,
  blocks: number,
): LatexBlockOrigins | null {
  const base = tracker?.base;
  if (!tracker || !base || tracker.doc !== doc) return null;
  const pending = latexPendingPositions(doc);
  const basePending = latexPendingPositions(base);
  const baseChildren = written(base, 0, basePending);
  if (baseChildren.length !== blocks) return null;
  const inverse = tracker.mapping.invert();
  const level = (
    live: ProseMirrorNode,
    liveStart: number,
    olds: ReturnType<typeof written>,
  ): LatexBlockOrigins => {
    const byPosition = new Map(olds.map((child, index) => [child.pos, index]));
    const at: (number | null)[] = [];
    const place: (number | null)[] = [];
    const inner: (LatexBlockOrigins | null)[] = [];
    for (const { node, pos } of written(live, liveStart, pending)) {
      // A leaf is found by its start; a block by its content's, which a deletion before it moves.
      const offset = node.isLeaf ? 0 : 1;
      let index = -1;
      for (const assoc of [1, -1]) {
        const mapped = inverse.map(pos + offset, assoc) - offset;
        const found = byPosition.get(mapped);
        if (found !== undefined && olds[found]!.node.type === node.type) {
          index = found;
          break;
        }
      }
      const was = olds[index];
      const same =
        !!was && was.node.content.eq(node.content) && (!node.isLeaf || was.node.sameMarkup(node));
      at.push(same ? index : null);
      place.push(was ? index : null);
      inner.push(
        was && !node.isLeaf && !node.isTextblock
          ? level(node, pos + 1, written(was.node, was.pos + 1, basePending))
          : null,
      );
    }
    return { at, place, inner };
  };
  return level(doc, 0, baseChildren);
}

const innerOrigins = new WeakMap<JSONContent, LatexBlockOrigins>();

/** Lets `node`'s own blocks be told apart by `origins` when it is written. */
export function latexWithInnerOrigins(node: JSONContent, origins: LatexBlockOrigins | null) {
  if (origins) innerOrigins.set(node, origins);
}

/** The origins of `node`'s own blocks, when the document it was written in gave them. */
export function latexInnerOrigins(node: JSONContent): LatexBlockOrigins | null {
  return innerOrigins.get(node) ?? null;
}

/**
 * The origins of `count` blocks from `from`, for a part of a container written on its own
 * whose old blocks start at `oldFrom` and number `oldCount`.
 */
export function latexSlicedOrigins(
  origins: LatexBlockOrigins | null,
  from: number,
  count: number,
  oldFrom: number,
  oldCount: number,
): LatexBlockOrigins | null {
  if (!origins || origins.at.length < from + count) return null;
  const local = (index: number | null | undefined) =>
    index === null || index === undefined || index < oldFrom || index >= oldFrom + oldCount
      ? null
      : index - oldFrom;
  return {
    at: origins.at.slice(from, from + count).map(local),
    place: origins.place.slice(from, from + count).map(local),
    inner: origins.inner
      .slice(from, from + count)
      .map((inner, index) => (local(origins.place[from + index]) === null ? null : inner)),
  };
}
