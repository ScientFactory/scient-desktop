import type { JSONContent } from "@tiptap/core";

/** Runs of units an edit kept: [old index, new index, length], in order. */
export type LatexKeptRuns = readonly (readonly [number, number, number])[];

/**
 * What the editor changed in a text block since its source was accepted: `base` is the
 * signature of the block's content then, `same` the runs of units it did not change.
 * Everything else in the block changed.
 */
export interface LatexProseEdit {
  readonly kind: "prose";
  readonly base: string;
  readonly same: LatexKeptRuns;
}

/**
 * What a code field changed since its source was accepted: `same` are the runs of characters
 * of the body `base` (line breaks as LF) that the new body keeps.
 */
export interface LatexCodeEdit {
  readonly kind: "code";
  readonly base: string;
  readonly same: LatexKeptRuns;
}

type LatexEdit = LatexProseEdit | LatexCodeEdit;

/** All of a text of `length` units kept. */
export const latexKeptAll = (length: number): LatexKeptRuns => (length ? [[0, 0, length]] : []);

/** The runs `first` then `second` both kept: of the first's old units, in the second's new. */
export function latexKeptThrough(first: LatexKeptRuns, second: LatexKeptRuns): LatexKeptRuns {
  const runs: [number, number, number][] = [];
  for (const [old, middle, length] of first)
    for (const [from, next, count] of second) {
      const start = Math.max(middle, from);
      const end = Math.min(middle + length, from + count);
      if (end > start) runs.push([old + start - middle, next + start - from, end - start]);
    }
  return runs;
}

/** The runs of one edit that kept the first `prefix` and last `suffix` units. */
export const latexKeptEnds = (
  prefix: number,
  suffix: number,
  oldLength: number,
  newLength: number,
): LatexKeptRuns =>
  [
    [0, 0, prefix],
    [oldLength - suffix, newLength - suffix, suffix],
  ].filter(([, , length]) => length! > 0) as [number, number, number][];

/** Whether `same` are ordered runs of `before` that `after` keeps, character for character. */
export function latexKeptRunsHold(same: LatexKeptRuns, before: string, after: string): boolean {
  let old = 0;
  let next = 0;
  for (const [from, to, length] of same) {
    if (from < old || to < next || from + length > before.length || to + length > after.length)
      return false;
    if (before.slice(from, from + length) !== after.slice(to, to + length)) return false;
    old = from + length;
    next = to + length;
  }
  return true;
}

/** The [old, new] unit pairs `same` keeps, if in order and each keeps an equal unit. */
export function latexKeptPairs(
  same: LatexKeptRuns,
  oldKeys: readonly string[],
  newKeys: readonly string[],
): [number, number][] | null {
  const pairs = same.flatMap(([old, next, length]) =>
    Array.from({ length }, (_, offset): [number, number] => [old + offset, next + offset]),
  );
  return pairs.every(
    ([old, next], index) =>
      old < oldKeys.length &&
      oldKeys[old] === newKeys[next] &&
      (!index || (old > pairs[index - 1]![0] && next > pairs[index - 1]![1])),
  )
    ? pairs
    : null;
}

/** When `pairs` keep only a start and an end, how many units each holds. */
export function latexKeptStretch(
  pairs: readonly (readonly [number, number])[],
  oldLength: number,
  newLength: number,
): { prefix: number; suffix: number } | null {
  const start = pairs.findIndex(([old, next], index) => old !== index || next !== index);
  const prefix = start < 0 ? pairs.length : start;
  const suffix = pairs.length - prefix;
  return pairs
    .slice(prefix)
    .every(
      ([old, next], index) =>
        old === oldLength - suffix + index && next === newLength - suffix + index,
    )
    ? { prefix, suffix }
    : null;
}

/** `node` carrying the editor's edit, which a copy of it keeps; its own fields are unchanged. */
export function withLatexEdit(node: JSONContent, edit: LatexEdit): JSONContent {
  return { ...node, latexEdit: edit };
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

function latexEdit(node: JSONContent, kind: LatexEdit["kind"]): LatexEdit | null {
  const edit = (node as { latexEdit?: Partial<LatexEdit> }).latexEdit;
  return edit?.kind === kind &&
    typeof edit.base === "string" &&
    Array.isArray(edit.same) &&
    edit.same.every((run) => Array.isArray(run) && run.length === 3 && run.every(count))
    ? (edit as LatexEdit)
    : null;
}

/** What an inline field showed after its edit, and where in it the edit changed it. */
export interface LatexFieldChange {
  readonly edit: LatexProseEdit;
  readonly content: readonly JSONContent[];
}

/** `node` carrying the changes its inline fields published, each by its attribute path. */
export function withLatexFieldEdits(
  node: JSONContent,
  changes: readonly (readonly [readonly (string | number)[], LatexFieldChange])[],
): JSONContent {
  return {
    ...node,
    latexFieldEdits: Object.fromEntries(
      changes.map(([field, change]) => [JSON.stringify(field), change]),
    ),
  };
}

/** The change the inline field of `node` at the attribute path `field` published, if any. */
export function latexFieldChange(
  node: JSONContent,
  field: readonly (string | number)[],
): LatexFieldChange | null {
  const changes = (node as { latexFieldEdits?: Record<string, Partial<LatexFieldChange>> })
    .latexFieldEdits;
  const change = changes?.[JSON.stringify(field)];
  const edit = change?.edit ? latexProseEdit({ latexEdit: change.edit } as JSONContent) : null;
  return edit && Array.isArray(change?.content) ? { edit, content: change.content } : null;
}

/** The prose edit `node` carries, if it is well formed. */
export const latexProseEdit = (node: JSONContent) =>
  latexEdit(node, "prose") as LatexProseEdit | null;

/** The code edit `node` carries, if it is well formed. */
export const latexCodeEdit = (node: JSONContent) => latexEdit(node, "code") as LatexCodeEdit | null;
