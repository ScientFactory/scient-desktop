import type { JSONContent } from "./nodes";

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
