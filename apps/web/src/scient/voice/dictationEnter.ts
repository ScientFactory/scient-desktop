// Enter ends a dictation only where it would otherwise do nothing or send this draft. Anywhere
// else it keeps its meaning: a focused button, an open menu, another editor, a terminal or a dialog.
import { isElementOfAnyWindow } from "../../lib/ownerWindow";

const EDITABLE =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="application"]';
const ACTIVATED =
  'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="treeitem"]';
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** `field` holds the editor being dictated into and its controls. */
export function dictationTakesEnter(target: EventTarget | null, field: Element | null): boolean {
  if (!isElementOfAnyWindow(target)) return true;
  if (target.closest(ACTIVATED)) return false;
  if (field?.contains(target)) return true;
  if (target.closest(EDITABLE)) return false;
  // Focus rests on the page while a dialog or menu that is not this field's own is open.
  return ![...target.ownerDocument.querySelectorAll(LAYER)].some(
    (layer) => !layer.contains(field) && layer.getClientRects().length > 0,
  );
}

/** Whether the keyboard is in another editor, which must not lose it. */
export function isEditingElsewhere(field: HTMLElement): boolean {
  const active = field.ownerDocument.activeElement;
  return active !== null && active !== field && active.matches(EDITABLE);
}
