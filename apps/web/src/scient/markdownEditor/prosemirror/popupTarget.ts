import type { Fragment, Mark, Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";

/**
 * The text a popup opened at the caret works on (Cmd+K's link editor, the maths palette), known
 * only by its position: an edit elsewhere moves it, and an edit that changes it ends it
 * ("deleted"). It is never found again by its text.
 */
type PopupTarget = { readonly from: number; readonly to: number } | "deleted" | null;
type Range = { readonly from: number; readonly to: number };
/**
 * What the target is besides its place: its text with marks, and the links just outside it, so
 * a change of marks alone, or a link growing onto it, also loses it.
 */
type Fingerprint = {
  readonly content: Fragment;
  readonly before: Mark | null;
  readonly after: Mark | null;
};
type Followed = Range & { readonly fingerprint: Fingerprint };
type StepMap = Transaction["mapping"]["maps"][number];

const popupTargetKey = new PluginKey<Followed | "deleted" | null>("scientMarkdownPopupTarget");

function fingerprint(doc: ProseMirrorNode, { from, to }: Range): Fingerprint {
  const link = (node: ProseMirrorNode | null | undefined) =>
    node?.marks.find((mark) => mark.type.name === "link") ?? null;
  return {
    content: doc.slice(from, to).content,
    before: link(doc.resolve(from).nodeBefore),
    after: link(doc.resolve(to).nodeAfter),
  };
}

function sameFingerprint(a: Fingerprint, b: Fingerprint): boolean {
  const sameMark = (x: Mark | null, y: Mark | null) => (x === null ? y === null : !!y && x.eq(y));
  return a.content.eq(b.content) && sameMark(a.before, b.before) && sameMark(a.after, b.after);
}

/**
 * Whether one step changes the target: for a selection, a change overlapping it or inserted
 * inside it; for a caret, a deletion across it or an insertion exactly at it.
 */
function touches(map: StepMap, target: Range): boolean {
  let touched = false;
  map.forEach((oldStart, oldEnd) => {
    const changed =
      target.from === target.to
        ? (oldStart < target.from && target.from < oldEnd) ||
          (oldStart === target.from && oldEnd === target.from)
        : oldStart < target.to && oldEnd > target.from;
    if (changed) touched = true;
  });
  return touched;
}

/** The target after one step that leaves it unchanged; text added at an edge stays outside. */
function moved(map: StepMap, target: Range): Range {
  if (target.from === target.to) {
    const at = map.map(target.from);
    return { from: at, to: at };
  }
  return { from: map.map(target.from, 1), to: map.map(target.to, -1) };
}

export function popupTargetPlugin(): Plugin<Followed | "deleted" | null> {
  return new Plugin<Followed | "deleted" | null>({
    key: popupTargetKey,
    state: {
      init: () => null,
      apply(transaction, target) {
        const requested = transaction.getMeta(popupTargetKey) as Range | null | undefined;
        if (requested !== undefined)
          return (
            requested && { ...requested, fingerprint: fingerprint(transaction.doc, requested) }
          );
        if (target === null || target === "deleted" || !transaction.docChanged) return target;
        let current: Range = target;
        for (const map of transaction.mapping.maps) {
          if (touches(map, current)) return "deleted";
          current = moved(map, current);
        }
        const followed = { ...current, fingerprint: target.fingerprint };
        return sameFingerprint(fingerprint(transaction.doc, current), target.fingerprint)
          ? followed
          : "deleted";
      },
    },
  });
}

/** The followed target, checked again against the document as it is now. */
export function popupTarget(state: EditorState): PopupTarget {
  const target = popupTargetKey.getState(state) ?? null;
  if (target === null || target === "deleted") return target;
  return sameFingerprint(fingerprint(state.doc, target), target.fingerprint)
    ? { from: target.from, to: target.to }
    : "deleted";
}

export function setPopupTarget(transaction: Transaction, target: Range | null): Transaction {
  return transaction.setMeta(popupTargetKey, target);
}
