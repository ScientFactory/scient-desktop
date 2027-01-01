// Match Visual's corners around the active argument. Layout boxes include
// the padding of an entire column or the ascent of another cell in its row.
export function editingBounds(field: Element, scale: number) {
  const slot = field.closest(
    "[data-ink-argument],mfrac > *,[data-ink-limits] > :not(:first-child),msub > :not(:first-child),msup > :not(:first-child),msubsup > :not(:first-child),msqrt > *,mroot > *,mtd,math,td,th",
  );
  if (!slot) return null;
  // The empty slot already includes its corners. Focus changes the
  // contrast, never the extent, of that same rectangle.
  if (field.classList.contains("ink-empty-slot"))
    return { rect: field.getBoundingClientRect(), padding: { x: 0, y: 0 } };
  // MathML has already positioned the argument, including rules, radicals
  // and scripts. A text Range instead includes full font line heights on
  // both sides of a fraction, and misses the rule itself.
  const cell = slot.localName === "mtd";
  const content = cell ? slot.firstElementChild : slot;
  if (content && (cell || slot.hasAttribute("data-ink-argument"))) {
    const rect = content.getBoundingClientRect();
    const em = parseFloat(getComputedStyle(content).fontSize);
    const margin = em * 0.15;
    const row = slot.closest("mtd")?.getBoundingClientRect();
    const previous = content.previousElementSibling?.getBoundingClientRect();
    const next = content.nextElementSibling?.getBoundingClientRect();
    // Leave room for adjacent punctuation and keep a cell's corners
    // within its own row. The overlay is drawn in unscaled coordinates.
    const x = Math.max(
      1 / scale,
      Math.min(
        margin,
        previous?.width ? (rect.left - previous.right) / scale : margin,
        next?.width ? (next.left - rect.right) / scale : margin,
      ),
    );
    const y = row
      ? Math.max(
          1 / scale,
          Math.min(margin, (rect.top - row.top) / scale, (row.bottom - rect.bottom) / scale),
        )
      : margin;
    return { rect, padding: { x, y } };
  }
  const walker = document.createTreeWalker(slot, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent?.trim() || text.textContent === "\u200b") continue;
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) {
      if (!rect.height || !rect.width) continue;
      left = Math.min(left, rect.left);
      top = Math.min(top, rect.top);
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
  }
  return {
    rect:
      left === Infinity
        ? field.getBoundingClientRect()
        : new DOMRect(left, top, right - left, bottom - top),
  };
}

export function guideMargin(height: number) {
  return Math.min(7, Math.max(3.5, height * 0.2625));
}

// A control word can end with a non-printing separator. Chromium returns
// an empty range at (0,0) for that stop. Keep the caret by its symbol.
export function caretBounds(range: Range, field: Element, scale: number) {
  if (field.classList.contains("ink-empty-slot")) {
    const box = field.getBoundingClientRect();
    return new DOMRect(box.left + box.width / 2, box.top, 0, box.height);
  }
  if (field.hasAttribute("data-ink-boundary")) {
    const anchor = field.getBoundingClientRect();
    const em = parseFloat(getComputedStyle(field).fontSize) * scale;
    // The insertion point is on the baseline of the containing row.
    // Center its caret on the math axis (one quarter em above it).
    // At the leading edge the caret ends where the rule starts.
    const left = field.previousElementSibling ? anchor.left : anchor.left - scale;
    return new DOMRect(left, anchor.top - em * 0.75, 0, em);
  }
  const rect = range.getBoundingClientRect();
  if (rect.height) return rect;
  const box = field.getBoundingClientRect();
  if (box.height)
    return new DOMRect(range.startOffset ? box.right : box.left, box.top, 0, box.height);
  const previous = field.previousElementSibling?.getBoundingClientRect();
  const next = field.nextElementSibling?.getBoundingClientRect();
  const nearby = previous ?? next ?? field.parentElement?.getBoundingClientRect();
  return nearby
    ? new DOMRect(previous ? nearby.right : nearby.left, nearby.top, 0, nearby.height)
    : rect;
}
