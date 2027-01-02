import { randomUUID } from "~/lib/utils";
import {
  isRecoveryStored,
  isRecoveryUnstored,
  parkUnappliedInput,
  removeRecovery,
  type LatexVisualRecovery,
} from "./visualRecovery";

// A drawer is a proposal, never a replacement for the whole file. Keep
// it in the copy-only recovery queue until Apply, Cancel or exact reversion.
export function createInkDrawerDraft(onPending: (pending: boolean) => void) {
  let edit: {
    key: string;
    storedKey: string;
    id: string;
    text: string;
    stored: LatexVisualRecovery | null;
  } | null = null;
  let timer: number | undefined;
  function stop() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  }
  function flush() {
    stop();
    if (!edit) return true;
    // A second window can dismiss an earlier copy while this editor is still open.
    if (
      edit.storedKey === edit.key &&
      edit.stored?.text === edit.text &&
      isRecoveryStored(edit.key, edit.stored)
    )
      return true;
    const moved = edit.storedKey !== edit.key;
    const saved = parkUnappliedInput(edit.key, edit.text, edit.id, moved ? null : edit.stored);
    // On quota failure keep the last good identity for retry or cancellation.
    if (isRecoveryUnstored(saved)) return false;
    if (moved && edit.stored) removeRecovery(edit.storedKey, edit.stored);
    edit.storedKey = edit.key;
    edit.stored = saved;
    return true;
  }
  function finish(discard: boolean) {
    if (!edit) return;
    stop();
    if (discard && edit.stored && !removeRecovery(edit.storedKey, edit.stored))
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: edit.key }));
    edit = null;
    onPending(false);
  }
  return {
    pending: () => edit !== null,
    flush,
    rename(key: string) {
      if (edit && edit.key !== key) {
        edit.key = key;
        flush();
      }
    },
    update(key: string, initial: string, text: string) {
      if (initial === text) {
        finish(true);
        return;
      }
      if (!edit) {
        edit = { key, storedKey: key, id: randomUUID(), text, stored: null };
        onPending(true);
        flush();
      } else {
        edit.text = text;
        // Write periodically during continuous typing, never per keystroke.
        timer ??= window.setTimeout(flush, 200);
      }
    },
    clear: () => finish(true),
    leave() {
      if (!flush()) return false;
      finish(false);
      return true;
    },
  };
}
