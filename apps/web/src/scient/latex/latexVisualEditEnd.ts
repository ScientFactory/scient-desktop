import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { LatexVisualEditEnd } from "./latexVisualDocument";

/**
 * The furthest end of the edits since the accepted source, in `doc`: -1 before any, null once a
 * transaction was missed. Nothing after it changed, which tells the writer where an edit among
 * repeated text happened.
 */
export interface LatexEditEndState {
  readonly doc: ProseMirrorNode;
  readonly end: number | null;
}

/** `previous` (null: no edit yet) carried through one dispatch and its appended transactions. */
export function latexEditEndAfter(
  previous: LatexEditEndState | null,
  transactions: readonly Transaction[],
): LatexEditEndState | null {
  let state = previous;
  for (const transaction of transactions) {
    if (!transaction.docChanged) continue;
    const known = state === null || (state.doc === transaction.before && state.end !== null);
    let end = state?.end ?? -1;
    if (known && end >= 0) end = transaction.mapping.map(end);
    if (known)
      transaction.mapping.maps.forEach((map, index) =>
        map.forEach((_from, _to, _start, stepEnd) => {
          end = Math.max(end, transaction.mapping.slice(index + 1).map(stepEnd));
        }),
      );
    state = { doc: transaction.doc, end: known ? end : null };
  }
  return state;
}

/** The text block holding `state`'s end in `doc`, with its content after the end. */
export function latexEditEndHint(
  state: LatexEditEndState | null,
  doc: ProseMirrorNode,
): LatexVisualEditEnd | undefined {
  if (state?.doc !== doc || state.end === null || state.end < 0) return undefined;
  const $end = doc.resolve(state.end);
  if (!$end.parent.isTextblock) return undefined;
  return {
    block: $end.parent.toJSON() as JSONContent,
    after: ($end.parent.slice($end.parentOffset).content.toJSON() ?? []) as JSONContent[],
  };
}
