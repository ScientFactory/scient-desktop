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
  let rendered: InkBlock | undefined;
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
    rendered = undefined;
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
        // Window deactivation blurs the active element without changing
        // document focus. Preserve the live composition and resume in place.
        if (doc.activeElement === element) return;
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
    rendered = block;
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

  function caret() {
    const selection = doc.getSelection();
    if (!host || !selection?.focusNode || !host.contains(selection.focusNode)) return;
    const range = doc.createRange();
    range.setStart(selection.focusNode, selection.focusOffset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return rect.height ? rect : undefined;
  }

  // Pagination, portals and notes mutate the live DOM. Only compare the
  // compiler's immutable display values when deciding to keep a focused run.
  function retain(row: HTMLElement, block: InkBlock) {
    if (
      !host ||
      !rendered ||
      !row.contains(host) ||
      host.childNodes.length !== 1 ||
      !(host.firstChild instanceof Text)
    )
      return false;
    const index = Number(host.dataset.inkField);
    const prior = rendered.fields[index];
    const field = block.fields[index];
    if (
      !prior ||
      !field ||
      field.text !== host.textContent ||
      !proseField(block, index) ||
      !sameProseLayout(rendered, block, prior.from, prior.text, field.text)
    )
      return false;
    accepted = field.text;
    rendered = block;
    return true;
  }

  return {
    read,
    caret,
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

// A literal edit changes exactly one run, its matching field and the
// subsequent display offsets. Any other difference requires a new rendering.
function sameProseLayout(
  before: InkBlock,
  after: InkBlock,
  start: number,
  previous: string,
  next: string,
) {
  const delta = next.length - previous.length;
  function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    if (Array.isArray(a))
      return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
    if (
      Object.getPrototypeOf(a) !== Object.prototype ||
      Object.getPrototypeOf(b) !== Object.prototype
    )
      return false;
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    const atom =
      left.kind === "run" ||
      left.kind === "symbol" ||
      (left.kind === undefined && typeof left.math === "boolean");
    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;
      const value = left[key];
      if (atom && (key === "from" || key === "to") && typeof value === "number" && value > start) {
        if (right[key] !== value + delta) return false;
      } else if (
        atom &&
        left.math === false &&
        left.from === start &&
        key === "text" &&
        value === previous
      ) {
        if (right[key] !== next) return false;
      } else if (!equal(value, right[key])) return false;
    }
    return true;
  }
  return equal(before, after);
}

// A native selection cannot move beyond its editing host. Locate the
// adjacent line of prose across inline objects, retaining the preferred x.
export function verticalProse(row: HTMLElement, origin: DOMRect, up: boolean, preferred?: number) {
  const x = preferred ?? origin.left;
  const center = (origin.top + origin.bottom) / 2;
  let target: { field: number; box: DOMRect; distance: number; gap: number } | undefined;
  for (const el of row.querySelectorAll<HTMLSpanElement>("span[data-ink-field]")) {
    if (el.closest("math,button,a,[data-ink-notes]")) continue;
    for (const box of el.getClientRects()) {
      const y = (box.top + box.bottom) / 2;
      const distance = up ? center - y : y - center;
      if (distance < origin.height * 0.6 || !box.width) continue;
      const gap = Math.max(0, box.left - x, x - box.right);
      if (
        !target ||
        distance < target.distance - origin.height / 2 ||
        (Math.abs(distance - target.distance) <= origin.height / 2 && gap < target.gap)
      )
        target = { field: Number(el.dataset.inkField), box, distance, gap };
    }
  }
  if (!target) return;
  const { box, field } = target;
  return {
    field,
    x,
    clientX: Math.min(box.right - 0.5, Math.max(box.left + 0.5, x)),
    clientY: (box.top + box.bottom) / 2,
  };
}
