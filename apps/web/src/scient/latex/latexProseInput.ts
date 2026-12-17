import { latexTypedProse } from "./latexApostropheText";

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Puts `text`, as prose takes it, in place of `field`'s selection, as one native edit. */
function enterProse(field: Field, text: string) {
  field.ownerDocument.execCommand("insertText", false, latexTypedProse(text));
}

/** Text with a straight `'` that `event` would enter enters as prose instead; true when it did. */
export function latexProseBeforeInput(field: Field, event: InputEvent): boolean {
  const typed = /^insert(?:Text|FromPaste|FromDrop|ReplacementText)$/u.test(event.inputType)
    ? (event.data ?? event.dataTransfer?.getData("text/plain") ?? "")
    : "";
  if (event.isComposing || !typed.includes("'")) return false;
  event.preventDefault();
  enterProse(field, typed);
  return true;
}

/** Text a composition just put before the caret becomes prose once the composition ends. */
export function latexProseCompositionEnd(field: Field, data: string) {
  const end = field.selectionEnd ?? 0;
  if (!data.includes("'") || field.selectionStart !== end) return;
  field.setSelectionRange(end - data.length, end);
  enterProse(field, data);
}

/** A ref that makes a plain text field take what is typed into it as prose. */
export function latexProseField(field: Field | null): (() => void) | undefined {
  if (!field) return undefined;
  const before = (event: Event) => {
    latexProseBeforeInput(field, event as InputEvent);
  };
  const ended = (event: Event) => latexProseCompositionEnd(field, (event as CompositionEvent).data);
  field.addEventListener("beforeinput", before);
  field.addEventListener("compositionend", ended);
  return () => {
    field.removeEventListener("beforeinput", before);
    field.removeEventListener("compositionend", ended);
  };
}
