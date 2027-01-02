const MARKDOWN_EDITOR = ".scient-markdown-document[contenteditable='true']";
const EDITOR_SELECTOR = `.scient-latex-visual-paper textarea[data-ink-writing], ${MARKDOWN_EDITOR}`;

function visible(element: Element | null | undefined): element is HTMLElement {
  return (
    element instanceof HTMLElement && element.isConnected && element.getClientRects().length > 0
  );
}

/** The caret as a character offset into an editor's text, to restore after it remounts. */
export function caretOffsetInEditor(): number | null {
  const selection = window.getSelection();
  const anchor = selection?.anchorNode;
  if (!selection || !anchor) return null;
  const element = anchor instanceof Element ? anchor : anchor.parentElement;
  const editor = element?.closest<HTMLElement>(MARKDOWN_EDITOR);
  if (!editor) return null;
  const range = document.createRange();
  range.setStart(editor, 0);
  range.setEnd(anchor, selection.anchorOffset);
  return range.toString().length;
}

function caretAtOffset(editor: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) {
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    remaining -= length;
  }
  caretAtEnd(editor);
}

function caretAtEnd(container: Node) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(container);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Focus a new name field or Markdown heading. Restore a Markdown offset
 * after rename and let Ink restore its own structured selection.
 * Gives up quietly if no editor appears, or if the person has started typing
 * elsewhere meanwhile.
 */
export function focusNewDocumentWhenOpen(
  target: "title" | { readonly offset: number },
  timeoutMs = 10_000,
): void {
  const startedWith = document.activeElement;
  const deadline = performance.now() + timeoutMs;
  const attempt = () => {
    // Typing somewhere else meanwhile wins; a menu handing focus back, or the
    // document's own editor focusing itself as it mounts, does not.
    const active = document.activeElement;
    const typingElsewhere =
      active !== startedWith &&
      active instanceof HTMLElement &&
      !active.closest(EDITOR_SELECTOR) &&
      (active.isContentEditable || active.matches("input, textarea, select"));
    if (typingElsewhere || performance.now() > deadline) return;
    const editors = document.querySelectorAll<HTMLElement>(EDITOR_SELECTOR);
    const editor = editors[editors.length - 1];
    if (!visible(editor)) {
      requestAnimationFrame(attempt);
      return;
    }
    if (editor instanceof HTMLTextAreaElement) {
      // Ink owns the document caret. Its textarea represents just the active
      // field, so a DOM text offset cannot restore a position in the paper.
      const name = editor
        .closest(".scient-latex-visual-paper")
        ?.querySelector<HTMLInputElement>("input[data-document-name]");
      if (target !== "title") editor.focus({ preventScroll: true });
      else if (visible(name)) name.focus({ preventScroll: true });
      else if (
        !editor.closest(".scient-latex-visual-paper")?.querySelector("[data-ink-title-line]")
      )
        requestAnimationFrame(attempt);
      return;
    }
    if (target === "title") {
      const heading = editor.querySelector("h1");
      if (visible(heading)) {
        editor.focus({ preventScroll: true });
        caretAtEnd(heading);
        return;
      }
      // The title is not drawn yet.
      requestAnimationFrame(attempt);
      return;
    }
    // A remounted editor draws its text after it appears; wait for it.
    if ((editor.textContent?.length ?? 0) < target.offset) {
      requestAnimationFrame(attempt);
      return;
    }
    editor.focus({ preventScroll: true });
    caretAtOffset(editor, target.offset);
  };
  requestAnimationFrame(attempt);
}
