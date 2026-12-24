import { rebaseFieldText, replaceFieldText } from "../prosemirror/nestedFieldCarets";
import type { TextField } from "./nestedField";

/**
 * Keeps a node view's text field and its node's text in step, in both directions. While an input
 * method composes in the field, its text is not ours to replace: an outside change waits, and the
 * composed text is then put onto it.
 */
export class ScientNestedTextField {
  /** The node's text the field's text was last taken from or written to. */
  private base = "";
  private composing = false;

  constructor(
    private readonly element: TextField,
    /** The writer changed the field; composed text comes once, when its composition ends. */
    private readonly onEdit: () => void,
  ) {
    element.addEventListener("input", this.handleInput);
    element.addEventListener("compositionstart", this.handleCompositionStart);
    element.addEventListener("compositionend", this.handleCompositionEnd);
  }

  /** Shows the node's text, also to a writer in the field: the next key would write a stale one. */
  show(text: string): void {
    const field = this.element;
    if (this.composing && field === field.ownerDocument.activeElement) return;
    replaceFieldText(field, text);
    this.base = text;
  }

  /** The writer's edit, made to the node's text as it is now; the field shows the result. */
  takeEdit(current: string): string {
    rebaseFieldText(this.element, this.base, current);
    this.base = this.element.value;
    return this.base;
  }

  destroy(): void {
    this.element.removeEventListener("input", this.handleInput);
    this.element.removeEventListener("compositionstart", this.handleCompositionStart);
    this.element.removeEventListener("compositionend", this.handleCompositionEnd);
  }

  private readonly handleInput = (event: Event) => {
    if (!(event as InputEvent).isComposing) this.onEdit();
  };

  private readonly handleCompositionStart = () => {
    this.composing = true;
  };

  private readonly handleCompositionEnd = () => {
    this.composing = false;
    this.onEdit();
  };
}
