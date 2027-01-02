// Offline Playwright helper. Inject once before mounting the page, never in the editor bundle.
// Offsets are DOM UTF-16 indices into block.textContent, including hidden text.
window.captureInkLines = function captureInkLines(block, originY) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const fragments = [];
  let base = 0;

  function append(from, to, top, bottom) {
    const last = fragments.at(-1);
    if (last && last[2] === top && last[3] === bottom) {
      last[1] = base + to;
    } else {
      fragments.push([base + from, base + to, top, bottom]);
    }
  }

  function measure(node, from, to) {
    range.setStart(node, from);
    range.setEnd(node, to);
    let top = Infinity;
    let bottom = -Infinity;
    let sharedTop = -Infinity;
    let sharedBottom = Infinity;
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
      sharedTop = Math.max(sharedTop, rect.top);
      sharedBottom = Math.min(sharedBottom, rect.bottom);
    }
    if (top === Infinity) {
      append(from, to, null, null);
      return;
    }
    // Most text nodes fit a single line. Only bisect ranges that cross a
    // line boundary. Bidi runs on one line can have separate horizontal boxes.
    if (sharedTop - top > 0.5 || bottom - sharedBottom > 0.5) {
      let mid = Math.floor((from + to) / 2);
      const unit = node.data.charCodeAt(mid);
      if (unit >= 0xdc00 && unit <= 0xdfff) mid++;
      if (mid > from && mid < to) {
        measure(node, from, mid);
        measure(node, mid, to);
        return;
      }
    }
    append(from, to, top - originY, bottom - originY);
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.length) measure(node, 0, node.length);
    base += node.length;
  }
  return fragments;
};

// Canvas fallback DOM is only for accessibility. Record the text Ink actually
// paints and its alphabetic baseline, resetting on each full row repaint.
// These hooks are confined to the throwaway Playwright capture document.
{
  const painted = new WeakMap();
  const context = CanvasRenderingContext2D.prototype;
  const { clearRect, fillText } = context;
  context.clearRect = function (...args) {
    const result = clearRect.apply(this, args);
    painted.delete(this.canvas);
    return result;
  };
  context.fillText = function (value, x, y, ...rest) {
    const result = fillText.call(this, value, x, y, ...rest);
    // A newly created row can be painted before its first DOM insertion.
    if (!value) return result;
    const row = painted.get(this.canvas) ?? { text: "", lines: [] };
    const metrics = this.measureText(value);
    const start = row.text.length;
    row.text += value;
    row.lines.push([
      start,
      row.text.length,
      y - metrics.actualBoundingBoxAscent,
      y + metrics.actualBoundingBoxDescent,
    ]);
    painted.set(this.canvas, row);
    return result;
  };
  window.captureInkRow = function (block, originY) {
    if (!(block instanceof HTMLCanvasElement)) {
      return { text: block.textContent, lines: window.captureInkLines(block, originY) };
    }
    const row = painted.get(block);
    if (!row) {
      if (block.textContent.trim() || block.getAttribute("aria-label")?.trim()) {
        throw new Error("Missing canvas paint. Inject the helper before mounting Ink.");
      }
      return { text: "", lines: [] };
    }
    const origin = block.getBoundingClientRect().top - originY;
    return {
      text: row.text,
      lines: row.lines.map(([a, b, top, bottom]) => [a, b, origin + top, origin + bottom]),
    };
  };
}
