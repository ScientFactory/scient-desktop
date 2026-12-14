import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** Sent from a menu's trigger after its command ran, so the editor can take focus nobody took. */
export const WRITING_COMMAND_RAN = "scient-writing-command-ran";

/**
 * Runs a menu's command in the task that accepted it, after the menu's own click handling
 * (which focuses the item), from the editor's restored selection and focus. The command
 * places focus; keys typed next reach that place natively.
 */
export function runMenuCommand(owner: HTMLElement | null, close: () => void, command: () => void) {
  flushSync(close);
  queueMicrotask(() => {
    // Outside the click's handler React would render the command's state a task later;
    // flushed here, what it opens commits, and takes focus, before the next key.
    flushSync(() => {
      owner?.dispatchEvent(
        new CustomEvent("scient-writing-restore-selection", { bubbles: true, detail: "focus" }),
      );
      command();
    });
    owner?.dispatchEvent(new CustomEvent(WRITING_COMMAND_RAN, { bubbles: true }));
  });
}

/**
 * Commits `open` now and focuses the field it mounts, in the same task, so keys typed next
 * reach the field natively. Returns whether the field has focus.
 */
export function openFieldNow(
  open: () => void,
  find: () => HTMLElement | null | undefined,
  options?: FocusOptions,
): boolean {
  flushSync(open);
  const field = find();
  field?.focus(options);
  return !!field && field.ownerDocument.activeElement === field;
}

/** Whether `element` takes typed text itself. */
export function isTextTarget(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable ||
      element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement &&
        /^(?:text|search|url|email|number|)$/u.test(element.type)))
  );
}

/**
 * Focuses a popup's field in the commit that opens or mounts it, not a frame later; one
 * remounted while focused (a popup moving into a portal) keeps focus. Returns the field's
 * ref object and the ref callback to give the field.
 */
export function useFocusOnOpen<T extends HTMLElement>(open: boolean) {
  const field = useRef<T | null>(null);
  const waiting = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the field DOM node in the commit that opens its popup
  useLayoutEffect(() => {
    waiting.current = open && !field.current;
    if (open) field.current?.focus({ preventScroll: true });
  }, [open]);
  const attach = (node: T | null) => {
    const previous = field.current;
    if (!node && previous && previous.ownerDocument.activeElement === previous)
      waiting.current = true;
    field.current = node;
    if (!node || !waiting.current) return;
    waiting.current = false;
    node.focus({ preventScroll: true });
  };
  return [field, attach] as const;
}
