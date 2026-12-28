/**
 * A field inside a node view that edits part of its node as plain text: an equation's TeX, a
 * code block's code, an image's caption. The rich view moves the caret between such a field and
 * the Source view through this, without knowing how each field is built.
 */

/** Offsets into the field's text (LF line ends); `anchor` after `head` is a backward selection. */
export interface ScientNestedFieldSelection {
  readonly anchor: number;
  readonly head: number;
}

export interface ScientNestedField {
  /** Holds the focusable field; focus inside it is working in the field. */
  readonly element: HTMLElement;
  /** The node's position, while the node view is in the document. */
  readonly position: () => number | undefined;
  /** The text the field shows while it is open and editable; null otherwise. */
  readonly text: () => string | null;
  readonly selection: () => ScientNestedFieldSelection | null;
  /**
   * Opens the field with this selection, without focusing it. `selectNode` selects the field's
   * node; the field calls it so that selecting does not move focus. False when the field cannot
   * open here (read-only, a card without its source shown, a caption that is not shown).
   */
  readonly place: (selection: ScientNestedFieldSelection, selectNode: () => void) => boolean;
  readonly focus: () => void;
}

/** Keyed by the node view's `dom`. */
const fields = new WeakMap<Element, ScientNestedField>();

export function registerNestedField(dom: HTMLElement, field: ScientNestedField): () => void {
  fields.set(dom, field);
  return () => {
    if (fields.get(dom) === field) fields.delete(dom);
  };
}

/** The field of the node view whose `dom` this is. */
export function nestedFieldOf(dom: Node | null | undefined): ScientNestedField | null {
  return dom instanceof Element ? (fields.get(dom) ?? null) : null;
}

/** The field `target` is inside, looking up to (not past) `root`. */
export function nestedFieldContaining(
  target: EventTarget | null,
  root: Element,
): ScientNestedField | null {
  if (!(target instanceof Node)) return null;
  for (let at: Node | null = target; at && at !== root; at = at.parentNode) {
    const field = nestedFieldOf(at);
    if (field) return field.element.contains(target) ? field : null;
  }
  return null;
}

export type TextField = HTMLTextAreaElement | HTMLInputElement;

/** Sets a text field's selection from field offsets, keeping its direction. */
export function selectTextareaRange(
  field: TextField,
  { anchor, head }: ScientNestedFieldSelection,
): void {
  field.setSelectionRange(
    Math.min(anchor, head),
    Math.max(anchor, head),
    anchor > head ? "backward" : "forward",
  );
}

/** A text field's selection as field offsets. */
export function textareaSelection(field: TextField): ScientNestedFieldSelection {
  const start = field.selectionStart ?? 0;
  const end = field.selectionEnd ?? start;
  return field.selectionDirection === "backward"
    ? { anchor: end, head: start }
    : { anchor: start, head: end };
}
