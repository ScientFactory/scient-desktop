import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";

/**
 * The text a popup opened at the caret works on (Cmd+K's link editor, the maths palette), followed
 * through every edit to the document, so an edit elsewhere moves it rather than losing it.
 * "deleted" once the edits removed it.
 */
type PopupTarget = { readonly from: number; readonly to: number } | "deleted" | null;

const popupTargetKey = new PluginKey<PopupTarget>("scientMarkdownPopupTarget");

export function popupTargetPlugin(): Plugin<PopupTarget> {
  return new Plugin<PopupTarget>({
    key: popupTargetKey,
    state: {
      init: () => null,
      apply(transaction, target) {
        const requested = transaction.getMeta(popupTargetKey) as PopupTarget | undefined;
        if (requested !== undefined) return requested;
        if (target === null || target === "deleted" || !transaction.docChanged) return target;
        const start = transaction.mapping.mapResult(target.from, 1);
        const end = transaction.mapping.mapResult(target.to, -1);
        const deleted = target.from === target.to ? start.deletedAcross : start.pos >= end.pos;
        return deleted ? "deleted" : { from: start.pos, to: end.pos };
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
