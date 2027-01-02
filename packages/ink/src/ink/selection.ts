import type { InkPoint, InkSelection } from "@scientfactory/scientex/display";
import { pointBefore } from "./hitTest";

/** A selection wider than one field. The head is the end that moves. */
export type InkRange = InkSelection & {
  anchor: InkPoint;
  head: InkPoint;
  /** Whether the text at the anchor reads right to left. */
  rtl: boolean;
};

export function samePoint(a: InkPoint, b: InkPoint) {
  return a.block === b.block && a.field === b.field && a.caret === b.caret;
}

// The one answer to what is selected. Within a field the native input holds
// the offsets. A wider range lives here, and the input only carries a copy of
// its text for the clipboard, input methods and assistive technology.
export function createSelection(
  input: HTMLTextAreaElement,
  read: (range: InkSelection) => string | null,
) {
  let active: InkPoint | undefined;
  let range: InkRange | undefined;
  let unsettled = false;

  function copyText(text: string) {
    input.value = text;
    const backward = range && pointBefore(range.head, range.anchor);
    input.setSelectionRange(0, text.length, backward ? "backward" : "forward");
  }
  const at = (caret: number): InkPoint => ({ ...active!, caret });
  const backward = () => input.selectionDirection === "backward";

  return {
    /** The field being edited. Its live offsets come from the methods below. */
    get active() {
      return active;
    },
    get range() {
      return range;
    },
    /** Whether the input still lacks the text of a range that is being extended. */
    get unsettled() {
      return unsettled;
    },
    from: () => range?.from ?? at(input.selectionStart),
    to: () => range?.to ?? at(input.selectionEnd),
    anchor: () => range?.anchor ?? at(backward() ? input.selectionEnd : input.selectionStart),
    head: () => range?.head ?? at(backward() ? input.selectionStart : input.selectionEnd),
    /** Edit one field, or none. */
    place(point: InkPoint | undefined) {
      active = point;
      range = undefined;
      unsettled = false;
    },
    /** Select across fields. A deferred range needs settle() before its text is used. */
    span(next: InkRange, defer = false) {
      const text = defer ? "" : read(next);
      if (text === null) return false;
      range = next;
      active = next.head;
      unsettled = defer;
      if (!defer) copyText(text);
      return true;
    },
    settle() {
      if (!range || !unsettled) return true;
      unsettled = false;
      const text = read(range);
      if (text === null) return false;
      copyText(text);
      return true;
    },
    /** Put back the text that the browser removed for a refused deletion. */
    restore() {
      if (range) copyText(read(range) ?? "");
    },
  };
}
