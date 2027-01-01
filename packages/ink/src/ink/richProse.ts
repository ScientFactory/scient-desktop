import { proseField } from "./nativeProse";
import type { InkBlock } from "@scientfactory/scientex/display";

// The active text run is the only editable DOM in a semantic paragraph.
// The textarea mirrors its UTF-16 offsets for the existing Ink commands,
// clipboard and source transactions. Never serialize a paragraph from HTML.
export function richProse(
  input: HTMLTextAreaElement,
  events: {
    start: () => void;
    end: () => void;
    blur: () => void;
    change: () => void;
    commit: (event: Event) => void;
  },
) {
  let host: HTMLSpanElement | undefined;
  let lifetime: AbortController | undefined;
  let original: Node | undefined;
  let accepted = "";
  let transferring = false;
  const doc = input.ownerDocument;

  function read() {
    const selection = doc.getSelection();
    if (
      !host ||
      !selection ||
      !host.contains(selection.anchorNode) ||
      !host.contains(selection.focusNode)
    )
      return false;
    function offset(node: Node, at: number) {
      if (node === host?.firstChild && node.nodeType === Node.TEXT_NODE) return at;
      const range = doc.createRange();
      range.selectNodeContents(host!);
      range.setEnd(node, at);
      return range.toString().length;
    }
    const a = offset(selection.anchorNode!, selection.anchorOffset);
    const b = offset(selection.focusNode!, selection.focusOffset);
    const direction = a > b ? "backward" : "forward";
    if (
      input.selectionStart !== Math.min(a, b) ||
      input.selectionEnd !== Math.max(a, b) ||
      (a !== b && input.selectionDirection !== direction)
    )
      input.setSelectionRange(Math.min(a, b), Math.max(a, b), direction);
    return true;
  }

  function release(restoreFocus = true) {
    if (!host) return;
    const element = host;
    const focused = doc.activeElement === element;
    lifetime?.abort();
    host = undefined;
    input.removeAttribute("aria-hidden");
    input.removeAttribute("tabindex");
    if (focused && restoreFocus) {
      transferring = true;
      input.focus({ preventScroll: true });
      transferring = false;
    }
    element.removeAttribute("contenteditable");
    element.removeAttribute("aria-label");
    element.removeAttribute("role");
    element.removeAttribute("spellcheck");
    element.style.outline = "";
    element.style.userSelect = "";
    if (!element.style.length) element.removeAttribute("style");
    if (element.textContent !== accepted || element.childElementCount)
      element.textContent = accepted;
  }

  function attach(element: HTMLSpanElement) {
    host = element;
    original = element.cloneNode(false);
    lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    element.contentEditable = "plaintext-only";
    element.spellcheck = false;
    element.setAttribute("role", "textbox");
    element.setAttribute("aria-label", input.getAttribute("aria-label")!);
    element.style.outline = "none";
    element.style.userSelect = "text";
    element.addEventListener(
      "keydown",
      (e) => {
        if (read()) input.onkeydown?.(e);
      },
      options,
    );
    element.addEventListener(
      "beforeinput",
      (e) => {
        if (
          !read() ||
          ["insertParagraph", "insertLineBreak", "insertFromDrop", "deleteByDrag"].includes(
            e.inputType,
          )
        ) {
          e.preventDefault();
          return;
        }
        input.onbeforeinput?.(e);
      },
      options,
    );
    for (const name of ["copy", "cut", "paste"] as const) {
      element.addEventListener(
        name,
        (e) => {
          if (!read()) e.preventDefault();
          else if (name === "copy") input.oncopy?.(e);
          else if (name === "cut") input.oncut?.(e);
          else {
            input.onpaste?.(e);
            // Browser line wrapping can represent a newline as a <br> or a
            // separate block. Pass multiline text directly to the source editor.
            const plain = e.clipboardData?.getData("text/plain");
            if (!e.defaultPrevented && plain && /[\r\n]/u.test(plain)) {
              e.preventDefault();
              input.setRangeText(
                plain.replace(/\r\n?/gu, "\n"),
                input.selectionStart,
                input.selectionEnd,
                "end",
              );
              events.commit(e);
            }
          }
        },
        options,
      );
    }
    function draft() {
      input.value = element.textContent;
      read();
    }
    element.addEventListener(
      "input",
      (e) => {
        draft();
        events.commit(e);
      },
      options,
    );
    element.addEventListener("compositionstart", events.start, options);
    element.addEventListener(
      "compositionend",
      () => {
        draft();
        events.end();
      },
      options,
    );
    doc.addEventListener(
      "selectionchange",
      () => {
        if (read()) events.change();
      },
      options,
    );
    element.addEventListener(
      "blur",
      () => {
        release(false);
        events.blur();
      },
      options,
    );
    transferring = true;
    element.focus({ preventScroll: true });
    if (doc.activeElement === element) {
      input.setAttribute("aria-hidden", "true");
      input.tabIndex = -1;
    }
    transferring = false;
  }

  function place(row: HTMLElement, block: InkBlock, index: number) {
    if (!proseField(block, index)) return false;
    const field = row.querySelector('[data-ink-field="' + index + '"]');
    const text = field?.firstChild;
    if (
      !(field instanceof HTMLSpanElement) ||
      field.closest("a,button,math,[data-ink-destination]") ||
      !(text instanceof Text) ||
      text.nextSibling ||
      text.data !== input.value
    )
      return false;
    if (host !== field) {
      release();
      attach(field);
      if (doc.activeElement !== field) {
        release();
        return false;
      }
    }
    accepted = text.data;
    const selection = doc.getSelection();
    const backwards = input.selectionDirection === "backward";
    const a = backwards ? input.selectionEnd : input.selectionStart;
    const b = backwards ? input.selectionStart : input.selectionEnd;
    if (
      selection &&
      (selection.anchorNode !== text ||
        selection.focusNode !== text ||
        selection.anchorOffset !== a ||
        selection.focusOffset !== b)
    )
      selection.setBaseAndExtent(text, a, text, b);
    return true;
  }

  // Compare against a fresh rendering, ignoring only the temporary editor
  // attributes. Refuse reuse if any sibling, style or source mapping changed.
  function retain(row: HTMLElement, next: HTMLElement) {
    if (!host || !row.contains(host) || row.childNodes.length !== next.childNodes.length)
      return false;
    const field = next.querySelector('[data-ink-field="' + host.dataset.inkField + '"]');
    if (
      !(field instanceof HTMLSpanElement) ||
      field.textContent !== host.textContent ||
      !original?.isEqualNode(field.cloneNode(false)) ||
      host.childNodes.length !== 1 ||
      !(host.firstChild instanceof Text)
    )
      return false;
    const copy = host.cloneNode(true) as HTMLSpanElement;
    field.replaceWith(copy);
    if (!Array.from(row.childNodes).every((node, i) => node.isEqualNode(next.childNodes[i]!))) {
      copy.replaceWith(field);
      return false;
    }
    accepted = host.textContent;
    return true;
  }

  return {
    read,
    release,
    place,
    retain,
    get active() {
      return !!host;
    },
    get transferring() {
      return transferring;
    },
  };
}
