import { isHistoryTransaction } from "@tiptap/pm/history";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { LATEX_APOSTROPHE } from "./latexApostropheText";

type Range = readonly [number, number];

/** Where `tr`'s steps inserted content, in `tr.doc`. */
function insertedRanges(tr: Transaction): Range[] {
  const ranges: Range[] = [];
  tr.mapping.maps.forEach((map, index) =>
    map.forEach((_from, _to, start, end) => {
      if (end <= start) return;
      const rest = tr.mapping.slice(index + 1);
      ranges.push([rest.map(start, 1), rest.map(end, -1)]);
    }),
  );
  return ranges;
}

/** The text a person entered: not a projection of the source, a repair or an Undo. */
function entered(tr: Transaction): boolean {
  return (
    tr.docChanged &&
    !tr.getMeta("preventUpdate") &&
    tr.getMeta("addToHistory") !== false &&
    !isHistoryTransaction(tr)
  );
}

/** Each straight `'` in prose text within `ranges` of `state`, as an apostrophe. */
function apostrophes(state: EditorState, ranges: readonly Range[]): Transaction | null {
  const tr = state.tr;
  const size = state.doc.content.size;
  for (const [from, to] of ranges)
    state.doc.nodesBetween(Math.max(0, from), Math.min(size, to), (node, pos, parent) => {
      if (!node.isText) return !node.type.spec.code;
      if (!parent || parent.type.spec.code || node.marks.some((mark) => mark.type.spec.code))
        return false;
      const text = node.text!;
      for (let at = text.indexOf("'"); at >= 0; at = text.indexOf("'", at + 1)) {
        const place = pos + at;
        if (place < from || place >= to) continue;
        const mapped = tr.mapping.map(place);
        tr.insertText(LATEX_APOSTROPHE, mapped, mapped + 1);
      }
      return false;
    });
  return tr.docChanged ? tr : null;
}

/**
 * A straight `'` typed, pasted or composed into prose enters it as the apostrophe TeX prints:
 * in the same undo step, never in code, verbatim, mathematics or a locked piece. Composed text
 * becomes so once the composition ends; text from the source or an Undo is never changed.
 */
export function latexApostrophePlugin() {
  let view: EditorView | null = null;
  // Composed text waits here, in the current document, until its composition ends.
  let composed: Range[] = [];
  const settle = () => {
    if (!view || view.composing || !composed.length) return;
    const tr = apostrophes(view.state, composed);
    composed = [];
    if (tr) view.dispatch(tr);
  };
  return new Plugin({
    view(editorView) {
      view = editorView;
      return {
        update: settle,
        destroy: () => {
          view = null;
        },
      };
    },
    appendTransaction(transactions, _before, state) {
      const ranges: Range[] = [];
      for (const [index, tr] of transactions.entries()) {
        const later = transactions.slice(index + 1);
        const toEnd = (range: Range): Range =>
          later.reduce<Range>(
            ([from, to], next) => [next.mapping.map(from, 1), next.mapping.map(to, -1)],
            range,
          );
        composed = composed.map(([from, to]) => [tr.mapping.map(from, 1), tr.mapping.map(to, -1)]);
        if (!entered(tr)) continue;
        const inserted = insertedRanges(tr);
        // Composed ranges stay in this document; the next transactions map them on.
        if (view?.composing || tr.getMeta("composition")) composed.push(...inserted);
        else ranges.push(...inserted.map(toEnd));
      }
      return ranges.length ? apostrophes(state, ranges) : null;
    },
  });
}
