import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** Sent from a menu's trigger before its command runs, so the editor starts an undo step. */
export const WRITING_COMMAND_STARTS = "scient-writing-command-starts";
/** Sent from a menu's place after its command ran, so the editor can take focus nobody took. */
export const WRITING_COMMAND_RAN = "scient-writing-command-ran";

/**
 * Runs a menu's command in the task that accepted it, after the menu's own click handling
 * (which focuses the item), from the editor's restored selection and focus. The command
 * places focus; keys typed next reach that place natively.
 */
export function runMenuCommand(owner: HTMLElement | null, close: () => void, command: () => void) {
  // The command may remove its own menu, as when focus returning to the page puts the selected
  // object's tools away: its end is then announced from what is left around the menu.
  const around: Element[] = [];
  for (let element: Element | null = owner; element; element = element.parentElement)
    around.push(element);
  flushSync(close);
  queueMicrotask(() => {
    // Outside the click's handler React would render the command's state a task later;
    // flushed here, what it opens commits, and takes focus, before the next key.
    flushSync(() => {
      owner?.dispatchEvent(
        new CustomEvent("scient-writing-restore-selection", { bubbles: true, detail: "focus" }),
      );
      owner?.dispatchEvent(new CustomEvent(WRITING_COMMAND_STARTS, { bubbles: true }));
      command();
    });
    around
      .find((element) => element.isConnected)
      ?.dispatchEvent(new CustomEvent(WRITING_COMMAND_RAN, { bubbles: true }));
  });
}

/** What focus can move to: an element, or an editor view (focused with its selection). */
export type FocusTarget = HTMLElement | { readonly dom: Element; focus(): void };

/** A text field as a focus target that also selects `start` to `end` when focused. */
export const selectingField = (
  field: HTMLTextAreaElement | HTMLInputElement,
  start: number,
  end = start,
): FocusTarget => ({
  dom: field,
  focus() {
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, end);
  },
});

// By shape: a field in a thread pop-out is not an instance of this window's HTMLElement.
const targetElement = (target: FocusTarget) => ("dom" in target ? target.dom : target);

const isFocusedTarget = (target: FocusTarget) => {
  const element = targetElement(target);
  // A cell or note is inside the outer editor, but owns a separate selection.
  return element.ownerDocument.activeElement === element;
};

const focusTarget = (target: FocusTarget, options?: FocusOptions) => {
  if ("dom" in target) target.focus();
  else target.focus(options);
};

/** Commit the command's focus before the next input event. Tiptap renders new
 * node views in a microtask, so look up the live target again in that task.
 * Return whether the first target took focus immediately. */
export function moveFocus(
  find: () => FocusTarget | null | undefined,
  options: FocusOptions & {
    readonly afterRender?: boolean;
    /** Runs, still in this task, when `find` found nothing once the views rendered. */
    readonly orElse?: () => void;
  } = {},
): boolean {
  const { afterRender = false, orElse, ...focusOptions } = options;
  const first = afterRender ? null : find();
  if (first) focusTarget(first, focusOptions);
  const owner = first ? targetElement(first).ownerDocument : document;
  const left = owner.activeElement;
  let tries = 0;
  const settle = () => {
    flushSync(() => {});
    const target = find();
    if (!target) {
      if (++tries < 4) queueMicrotask(settle);
      else if (!first) orElse?.();
      return;
    }
    // Something else took focus in this task (the command focused its own field): keep it.
    const active = owner.activeElement;
    if (active !== left && active && active !== owner.body && !isFocusedTarget(target)) return;
    // A deferred target can also carry a new selection in an already focused field.
    if (!isFocusedTarget(target) || (afterRender && active === left && "dom" in target))
      focusTarget(target, focusOptions);
  };
  queueMicrotask(settle);
  return !!first && isFocusedTarget(first);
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
  return moveFocus(find, options);
}

/** Whether `element` takes typed text itself. */
export function isTextTarget(element: Element | null): boolean {
  if (element === null) return false;
  return (
    (element as HTMLElement).isContentEditable ||
    element.localName === "textarea" ||
    (element.localName === "input" &&
      /^(?:text|search|url|email|number|)$/u.test((element as HTMLInputElement).type))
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
    if (open && field.current) moveFocus(() => field.current, { preventScroll: true });
  }, [open]);
  const attach = (node: T | null) => {
    const previous = field.current;
    if (!node && previous && previous.ownerDocument.activeElement === previous)
      waiting.current = true;
    field.current = node;
    if (!node || !waiting.current) return;
    waiting.current = false;
    moveFocus(() => field.current, { preventScroll: true });
  };
  return [field, attach] as const;
}
