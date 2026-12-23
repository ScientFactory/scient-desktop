import type { Node } from "@tiptap/pm/model";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { Transaction } from "@tiptap/pm/state";
import type { MathfieldElement } from "mathlive";
import { LatexSourceStep, type LatexSourceHistory } from "./LatexSourceStep";

export type MathBookmark = {
  selection: MathfieldElement["selection"];
  lastOffset: number;
  signature: string;
};

export function mathBookmark(field: MathfieldElement, signature: string): MathBookmark {
  return { selection: structuredClone(field.selection), lastOffset: field.lastOffset, signature };
}

export type MathEditSelection = { before: MathBookmark; after: MathBookmark };
type Change = MathEditSelection & { pos: number };
type Entry = Change & { original: Node; edited: Node };

// The existing source annotation survives PM inversion and grouping. Never
// identify a field by searching for its spelling, or retain its DOM/controller.
const byEvent = new WeakMap<LatexSourceHistory, Entry>();
const pending = new WeakMap<Node, { pos: number; bookmark: MathBookmark }>();

export function markMathEdit(tr: Transaction, pos: number, selection: MathEditSelection) {
  return tr.setMeta("scientMathSelection", { pos, ...selection });
}

// Called only on the source owner's accepted path, before React sees the value.
// Undo walks grouped steps in reverse. The last bookmark in either direction
// belongs to the resulting state. A mixed or remapped group isn't a local edit.
export function trackMathHistory(tr: Transaction) {
  const change = tr.getMeta("scientMathSelection") as Change | undefined;
  let last: Entry | undefined;
  let undo = false;
  for (const step of tr.steps) {
    if (!(step instanceof LatexSourceStep)) continue;
    if (change) {
      const original = tr.before.nodeAt(change.pos);
      const edited = tr.doc.nodeAt(change.pos);
      if (original && edited && original.type === edited.type)
        byEvent.set(step.history, { ...change, original, edited });
      return;
    }
    const entry = byEvent.get(step.history);
    if (!entry || (last && (last.pos !== entry.pos || undo !== step.reversed))) return;
    if (!last && !tr.before.nodeAt(entry.pos)?.eq(step.reversed ? entry.edited : entry.original))
      return;
    last = entry;
    undo = step.reversed;
  }
  if (!last || !tr.doc.nodeAt(last.pos)?.eq(undo ? last.original : last.edited)) return;
  // A mapped step could otherwise point at a different identical sibling.
  const { pos } = last;
  if (
    tr.steps.some((step) =>
      step instanceof LatexSourceStep
        ? step.from !== step.to || step.slice.size !== 0
        : !(
            step instanceof ReplaceStep &&
            step.from === pos &&
            step.to === pos + 1 &&
            step.slice.size === 1
          ),
    )
  )
    return;
  pending.set(tr.doc, { pos: last.pos, bookmark: undo ? last.before : last.after });
}

export function hasMathSelection(doc: Node, pos: number) {
  return pending.get(doc)?.pos === pos;
}

export function takeMathSelection(
  doc: Node,
  pos: number | undefined,
  field: Pick<MathfieldElement, "lastOffset">,
  signature: string,
) {
  const saved = pending.get(doc);
  if (!saved || saved.pos !== pos) return;
  pending.delete(doc);
  const { bookmark } = saved;
  if (signature !== bookmark.signature || field.lastOffset !== bookmark.lastOffset) return;
  return bookmark.selection;
}
