import type { InkBlock, InkPoint } from "@scientfactory/scientex/display";
import { proseField } from "./nativeProse";
import { paragraphRange } from "./paragraphRange";

// One native selection spans the active paragraph. The browser handles
// navigation, shaping and composition. Source writes use the same checked
// commands as other Ink objects, never a serialization of editable HTML.
export function richProse(
  input: HTMLTextAreaElement,
  events: {
    start: () => void;
    end: (cancelled?: boolean) => void;
    blur: () => void;
    change: () => void;
    commit: (event: Event) => void;
    select: (anchor: InkPoint, head: InkPoint) => boolean;
  },
) {
  const doc = input.ownerDocument;
  let live: ReturnType<typeof paragraphRange> | undefined;
  let lifetime: AbortController | undefined;
  let rendered: InkBlock | undefined;
  let index = 0;
  let transferring = false;
  let composing = false;
  let across = false;
  let compositionRange: { anchor: InkPoint; head: InkPoint } | undefined;

  function read() {
    if (!live || !rendered) return false;
    if (composing) return true;
    const sel = doc.getSelection();
    if (!sel) return false;
    const a = live.point(sel.anchorNode, sel.anchorOffset),
      b = live.point(sel.focusNode, sel.focusOffset);
    if (!a || !b) return false;
    return mirror(a, b);
  }
  function mirror(a: InkPoint, b: InkPoint) {
    if (!rendered || !events.select(a, b)) return false;
    across = a.field !== b.field;
    index = b.field;
    if (across) return true;
    const text = rendered.fields[index]!.text;
    if (input.value !== text) input.value = text;
    const lo = Math.min(a.caret, b.caret),
      hi = Math.max(a.caret, b.caret);
    const direction = a.caret > b.caret ? "backward" : "forward";
    if (
      input.selectionStart !== lo ||
      input.selectionEnd !== hi ||
      (lo !== hi && input.selectionDirection !== direction)
    )
      input.setSelectionRange(lo, hi, direction);
    return true;
  }
  function release(restoreFocus = true) {
    if (!live) return;
    const { row, fields, unlock } = live;
    const field = fields.get(index);
    const original = rendered?.fields[index]?.text || "\u200b";
    if (composing) live.isolate();
    lifetime?.abort();
    live = undefined;
    rendered = undefined;
    composing = false;
    compositionRange = undefined;
    input.removeAttribute("aria-hidden");
    input.removeAttribute("tabindex");
    if (doc.activeElement === row && restoreFocus) {
      transferring = true;
      input.focus({ preventScroll: true });
      transferring = false;
    }
    unlock();
    for (const attr of ["contenteditable", "aria-label", "role", "aria-multiline", "spellcheck"])
      row.removeAttribute(attr);
    row.style.outline = "";
    row.style.userSelect = "";
    if (field && field.textContent !== original) field.textContent = original;
  }
  function replace(text: string, e: Event) {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    events.commit(e);
  }
  function before(e: InputEvent) {
    if (composing || e.isComposing) return;
    // Native deletion supplies the browser's grapheme/word range. Apply
    // it to source before the browser can merge or remove styled elements.
    if (!read()) {
      e.preventDefault();
      return;
    }
    input.onbeforeinput?.(e);
    if (e.defaultPrevented || !e.cancelable || !live) return;
    e.preventDefault();
    if (e.inputType === "insertText" && e.data !== null) {
      replace(e.data, e);
    } else if (e.inputType.startsWith("delete") && e.inputType !== "deleteByDrag") {
      if (!across && input.selectionStart === input.selectionEnd) {
        const r = e.getTargetRanges()[0];
        if (!r) return;
        const a = live.point(r.startContainer, r.startOffset),
          b = live.point(r.endContainer, r.endOffset);
        if (!a || !b || !mirror(a, b)) return;
      }
      if (across || input.selectionStart !== input.selectionEnd) replace("", e);
    } else if (e.inputType === "insertReplacementText") {
      const r = e.getTargetRanges()[0];
      const text = e.dataTransfer?.getData("text/plain") ?? e.data;
      if (!r || text === null) return;
      const a = live.point(r.startContainer, r.startOffset),
        b = live.point(r.endContainer, r.endOffset);
      if (a && b && mirror(a, b)) replace(text, e);
    }
  }
  function draft() {
    const field = live?.fields.get(index);
    if (!field) return;
    if (compositionRange) return;
    input.value = field.textContent;
    const sel = doc.getSelection();
    if (sel?.focusNode === field.firstChild)
      input.setSelectionRange(sel.focusOffset, sel.focusOffset);
  }
  function attach(range: ReturnType<typeof paragraphRange>) {
    live = range;
    const { row } = range;
    range.lock();
    lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    row.contentEditable = "true";
    row.spellcheck = false;
    row.setAttribute("role", "textbox");
    row.setAttribute("aria-multiline", "true");
    row.setAttribute("aria-label", input.getAttribute("aria-label")!);
    row.style.outline = "none";
    row.style.userSelect = "text";
    row.addEventListener(
      "keydown",
      (e) => {
        if (read()) input.onkeydown?.(e);
      },
      options,
    );
    row.addEventListener("beforeinput", before, options);
    row.addEventListener("drop", (e) => e.preventDefault(), options);
    for (const name of ["copy", "cut", "paste"] as const) {
      row.addEventListener(
        name,
        (e) => {
          if (!read() || composing) {
            e.preventDefault();
            return;
          }
          if (name === "copy") input.oncopy?.(e);
          else if (name === "cut") input.oncut?.(e);
          else {
            input.onpaste?.(e);
            const plain = e.clipboardData?.getData("text/plain");
            if (!e.defaultPrevented && plain) replace(plain.replace(/\r\n?/gu, "\n"), e);
          }
          if (name !== "copy") e.preventDefault();
        },
        options,
      );
    }
    row.addEventListener(
      "input",
      (e) => {
        if (compositionRange) input.value = e.data ?? "";
        else draft();
        events.commit(e);
      },
      options,
    );
    row.addEventListener(
      "compositionstart",
      () => {
        if (!read()) return;
        // Keep native IME drafts within one text node. Expanding composition
        // over protected markup would let the browser delete those objects
        // before Scientex can validate the replacement.
        const sel = doc.getSelection();
        if (sel && (across || !sel.isCollapsed || !rendered?.fields[index]?.text)) {
          const anchor = range.point(sel.anchorNode, sel.anchorOffset);
          const head = range.point(sel.focusNode, sel.focusOffset);
          if (!anchor || !head) return;
          compositionRange = { anchor, head };
          const start =
            anchor.field < head.field || (anchor.field === head.field && anchor.caret < head.caret)
              ? anchor
              : head;
          index = start.field;
          range.show(start, start);
          input.value = "";
        }
        range.isolate(index);
        composing = true;
        events.start();
      },
      options,
    );
    row.addEventListener(
      "compositionend",
      (e) => {
        if (!composing) return;
        range.isolate();
        composing = false;
        if (compositionRange) {
          const { anchor, head } = compositionRange;
          compositionRange = undefined;
          const field = range.fields.get(index)!;
          field.textContent = rendered!.fields[index]!.text || "\u200b";
          input.value = "";
          if (!e.data) {
            range.show(anchor, head);
            events.end(true);
            read();
            return;
          }
          if (anchor.field === head.field) {
            input.value = rendered!.fields[index]!.text;
            input.setRangeText(
              e.data,
              Math.min(anchor.caret, head.caret),
              Math.max(anchor.caret, head.caret),
              "end",
            );
          } else input.value = e.data;
        } else draft();
        events.end();
      },
      options,
    );
    // The hidden input reports its own selection changes late. Capture them, so
    // the live selection is read before its handler restores an older caret.
    doc.addEventListener(
      "selectionchange",
      () => {
        if (!composing && read()) events.change();
      },
      { ...options, capture: true },
    );
    row.addEventListener(
      "blur",
      () => {
        if (doc.activeElement === row) return;
        if (compositionRange && !input.value) events.end(true);
        else if (composing) draft();
        release(false);
        events.blur();
      },
      options,
    );
    transferring = true;
    row.focus({ preventScroll: true });
    if (doc.activeElement === row) {
      input.setAttribute("aria-hidden", "true");
      input.tabIndex = -1;
    }
    transferring = false;
  }
  function place(row: HTMLElement, block: InkBlock, field: number) {
    if (live?.row !== row) {
      release();
      if (!proseField(block, field)) return false;
      const range = paragraphRange(row, block);
      if (!range.fields.has(field)) return false;
      attach(range);
    }
    if (
      !live ||
      doc.activeElement !== row ||
      !live.fields.has(field) ||
      block.fields[field]?.text !== input.value
    )
      return false;
    rendered = block;
    index = field;
    across = false;
    const point = { block: Number(row.dataset.block), field };
    const a = { ...point, caret: input.selectionStart },
      b = { ...point, caret: input.selectionEnd };
    return input.selectionDirection === "backward" ? live.show(b, a) : live.show(a, b);
  }
  function caret() {
    const selection = doc.getSelection();
    if (!live || !selection?.focusNode || !live.row.contains(selection.focusNode)) return;
    const range = doc.createRange();
    range.setStart(selection.focusNode, selection.focusOffset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return rect.height ? rect : undefined;
  }
  function retain(row: HTMLElement, block: InkBlock) {
    if (!live || row !== live.row || !rendered || across) return false;
    const prior = rendered.fields[index],
      field = block.fields[index],
      node = live.fields.get(index)?.firstChild;
    if (
      !(node instanceof Text) ||
      node.nextSibling ||
      !prior?.text ||
      !field ||
      !field.text ||
      !sameProseLayout(rendered, block, prior.from, prior.text, field.text)
    )
      return false;
    if (node.data !== field.text) node.data = field.text;
    rendered = block;
    return true;
  }
  return {
    read,
    caret,
    release,
    place,
    retain,
    select(a: InkPoint, b: InkPoint) {
      if (!live?.show(a, b)) return false;
      across = a.field !== b.field;
      index = b.field;
      return true;
    },
    get rtl() {
      return live?.row.matches(":dir(rtl)") ?? false;
    },
    get active() {
      return !!live;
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
