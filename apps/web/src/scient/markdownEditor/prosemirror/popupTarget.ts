import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";

/**
 * The text a popup opened at the caret works on (Cmd+K's link editor, the maths palette), known
 * only by its position: an edit elsewhere moves it, and an edit that changes it ends it
 * ("deleted"). It is never found again by its text.
 */
type PopupTarget = { readonly from: number; readonly to: number } | "deleted" | null;
type Range = { readonly from: number; readonly to: number };
type StepMap = Transaction["mapping"]["maps"][number];

const popupTargetKey = new PluginKey<PopupTarget>("scientMarkdownPopupTarget");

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

export function popupTargetPlugin(): Plugin<PopupTarget> {
  return new Plugin<PopupTarget>({
    key: popupTargetKey,
    state: {
      init: () => null,
      apply(transaction, target) {
        const requested = transaction.getMeta(popupTargetKey) as PopupTarget | undefined;
        if (requested !== undefined) return requested;
        if (target === null || target === "deleted" || !transaction.docChanged) return target;
        let current: Range = target;
        for (const map of transaction.mapping.maps) {
          if (touches(map, current)) return "deleted";
          current = moved(map, current);
        }
        return current;
      },
    },
  });
}

export function popupTarget(state: EditorState): PopupTarget {
  return popupTargetKey.getState(state) ?? null;
}

export function setPopupTarget(transaction: Transaction, target: PopupTarget): Transaction {
  return transaction.setMeta(popupTargetKey, target);
}
