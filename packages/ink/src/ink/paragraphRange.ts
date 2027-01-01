import type { InkBlock, InkPoint } from "@scientfactory/scientex/display";
import { proseField } from "./nativeProse";

// Browser offsets are UTF-16 positions within a text node or child indexes
// within an element. Never count rendered math, reference labels or CSS gaps
// as characters of an adjacent source field.
export function paragraphRange(row: HTMLElement, block: InkBlock) {
  const doc = row.ownerDocument;
  const fields = new Map<number, HTMLSpanElement>();
  const parents = new Set<Element>();
  const locks: Element[] = [];
  for (const el of row.querySelectorAll<HTMLSpanElement>("span[data-ink-field]")) {
    const index = Number(el.dataset.inkField);
    const text = el.firstChild;
    if (
      !proseField(block, index) ||
      el.closest("math,a,button,[data-ink-destination],[data-ink-notes]") ||
      !(text instanceof Text) ||
      text.nextSibling ||
      text.data !== block.fields[index]!.text
    )
      continue;
    fields.set(index, el);
    for (let node = el.parentElement; node && !parents.has(node); node = node.parentElement) {
      parents.add(node);
      if (node === row) break;
    }
  }
  function lock() {
    for (const parent of parents)
      for (const child of parent.children) {
        if (
          parents.has(child) ||
          fields.get(Number(child.getAttribute("data-ink-field") ?? -1)) === child ||
          child.hasAttribute("contenteditable")
        )
          continue;
        child.setAttribute("contenteditable", "false");
        locks.push(child);
      }
  }
  function unlock() {
    for (const el of locks) el.removeAttribute("contenteditable");
  }
  function point(node: Node | null, offset: number): InkPoint | undefined {
    if (!node || !row.contains(node)) return;
    const block = Number(row.dataset.block);
    const el = node instanceof Text ? node.parentElement : node;
    if (el instanceof HTMLSpanElement) {
      const field = Number(el.dataset.inkField);
      if (fields.get(field) === el)
        return { block, field, caret: node === el && offset ? el.textContent.length : offset };
    }
    // Chromium sometimes places a caret in the wrapper, e.g. after moving
    // past a non-editable citation. Resolve only the adjacent text boundary.
    if (!(node instanceof Element) || !parents.has(node)) return;
    function edge(child: Node | undefined, end: boolean): InkPoint | undefined {
      while (child instanceof Element && parents.has(child))
        child = (end ? child.lastChild : child.firstChild) ?? undefined;
      if (!(child instanceof HTMLSpanElement)) return;
      const field = Number(child.dataset.inkField);
      if (fields.get(field) === child)
        return { block, field, caret: end ? child.textContent.length : 0 };
    }
    return edge(node.childNodes[offset], false) ?? edge(node.childNodes[offset - 1], true);
  }
  function show(a: InkPoint, b: InkPoint) {
    if (a.block !== b.block || a.block !== Number(row.dataset.block)) return false;
    const first = fields.get(a.field)?.firstChild,
      last = fields.get(b.field)?.firstChild;
    const sel = doc.getSelection();
    if (
      !sel ||
      !(first instanceof Text) ||
      !(last instanceof Text) ||
      a.caret > first.length ||
      b.caret > last.length
    )
      return false;
    if (
      sel.anchorNode !== first ||
      sel.anchorOffset !== a.caret ||
      sel.focusNode !== last ||
      sel.focusOffset !== b.caret
    )
      sel.setBaseAndExtent(first, a.caret, last, b.caret);
    return true;
  }
  return { row, fields, lock, unlock, point, show };
}
