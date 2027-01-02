import { fieldRange, fieldText } from "./fieldRange";
import { caretBounds } from "./mathGuides";

// Each paragraph is its own editing host, so the browser clamps a vertical
// move to its first or last line. Headings, list items and table cells have
// no native host at all. Measure the painted text instead, in client pixels.
// Unlike a hit test this also works for a line outside the viewport.
type Edges = Pick<DOMRect, "top" | "bottom">;
type Piece = { el: Element; rect: DOMRect };

const graphemes = new Intl.Segmenter();
const center = (rect: Edges) => (rect.top + rect.bottom) / 2;
const distance = (rect: DOMRect, x: number) => Math.max(rect.left - x, 0, x - rect.right);
const fieldOf = (el: Element) => Number(el.getAttribute("data-ink-field"));

// The browser counts an automatic hyphen as part of the letter after it, with
// a box at the end of the previous line. The letter itself comes last.
function characterRect(field: Element, from: number, to: number) {
  const rects = Array.from(fieldRange(field, from, to)?.getClientRects() ?? []);
  return rects.findLast((rect) => rect.width) ?? rects.at(-1);
}

// The first character that occupies a line. A collapsed space at a wrap has
// no box of its own, and a range rect there can describe either line.
function characterAt(field: Element, offset: number, length: number) {
  for (let at = offset; at < length; at++) {
    const rect = characterRect(field, at, at + 1);
    if (rect?.height) return rect;
  }
}

// A soft wrap without a space has one offset and two visible positions. The
// End key leaves the caret on the upper line. Every other move leaves it at
// the start of the lower one.
export function caretEdge(field: Element, caret: number, scale: number, lineEnd = false) {
  const text = fieldText(field);
  const range = fieldRange(field, caret, caret);
  const rect = range && caretBounds(range, field, scale);
  if (!rect || field.closest("math") || !caret || caret >= text.length) return rect;
  const from = graphemes.segment(text).containing(caret - 1)?.index ?? caret - 1;
  const before = characterRect(field, from, caret);
  const after = characterRect(field, caret, caret + 1);
  if (!before?.height || !after?.height || center(after) <= before.bottom) return rect;
  const line = lineEnd ? before : after;
  const rtl = field.closest("[data-block]")?.matches(":dir(rtl)") ?? false;
  return new DOMRect(rtl === lineEnd ? line.left : line.right, line.top, 0, line.height);
}

// An inline formula moves with its line as one object.
function pieces(row: HTMLElement, notes: Element | null) {
  const result: Piece[] = [];
  for (const el of row.querySelectorAll("[data-ink-field],math")) {
    const formula = el.closest("math");
    if (formula && formula !== el) continue;
    if (formula && !formula.querySelector("[data-ink-field]")) continue;
    if (el.closest("[data-ink-notes]") !== notes) continue;
    for (const rect of el.getClientRects()) if (rect.height) result.push({ el, rect });
  }
  return result;
}

/** The position nearest to `x` on the next line of `row` beyond `origin`. */
export function adjacentLine(
  row: HTMLElement,
  origin: Edges,
  up: boolean,
  x: number,
  from?: Element,
) {
  const cell = from?.closest("td,th");
  const beyond = pieces(row, from?.closest("[data-ink-notes]") ?? null).filter(({ el, rect }) => {
    if (up ? center(rect) >= origin.top : center(rect) <= origin.bottom) return false;
    // A taller neighbor in the same table row is beside this line, not below it.
    const other = el.closest("td,th");
    return !cell || other === cell || other?.parentElement !== cell.parentElement;
  });
  if (!beyond.length) return;
  const { rect: line } = beyond.reduce((a, b) =>
    (up ? center(b.rect) > center(a.rect) : center(b.rect) < center(a.rect)) ? b : a,
  );
  let on = beyond.filter(
    ({ rect }) =>
      (center(rect) > line.top && center(rect) < line.bottom) ||
      (center(line) > rect.top && center(line) < rect.bottom),
  );
  const nearest = (list: Piece[]) =>
    list.reduce((a, b) => (distance(b.rect, x) < distance(a.rect, x) ? b : a));
  const cells = new Set(on.map(({ el }) => el.closest("td,th")));
  if (cells.size > 1 && !cells.has(null)) {
    const target = Array.from(cells, (el) => ({ el: el!, rect: el!.getBoundingClientRect() }));
    const { el } = nearest(target);
    on = on.filter((piece) => piece.el.closest("td,th") === el);
  }
  // The caret lands beside a formula, as in native text, unless the line
  // holds nothing else.
  const prose = on.filter(({ el }) => el.localName !== "math");
  const { el, rect } = nearest(prose.length ? prose : on);
  return el.localName === "math"
    ? formulaCaret(el, x, up)
    : { field: fieldOf(el), caret: lineCaret(el, rect, x) };
}

function formulaCaret(formula: Element, x: number, up: boolean) {
  const box = formula.getBoundingClientRect();
  const y = up ? box.bottom : box.top;
  // From beside the formula, enter at its near corner. Otherwise the sideways
  // distance would outweigh the row of a fraction or matrix.
  x = Math.min(Math.max(x, box.left), box.right);
  let best: Element | undefined;
  let score = Infinity;
  for (const el of formula.querySelectorAll("[data-ink-field]")) {
    if (el.hasAttribute("data-ink-boundary")) continue;
    const rect = el.getBoundingClientRect();
    const d = Math.hypot(distance(rect, x), Math.max(rect.top - y, 0, y - rect.bottom));
    if (d >= score) continue;
    score = d;
    best = el;
  }
  if (!best) return;
  return { field: fieldOf(best), caret: lineCaret(best, best.getBoundingClientRect(), x) };
}

/** The first or last position in reading order on the line at `origin`. */
export function lineBoundary(row: HTMLElement, origin: Edges, end: boolean, from?: Element | null) {
  const cell = from?.closest("td,th");
  const on = pieces(row, from?.closest("[data-ink-notes]") ?? null).filter(
    ({ el, rect }) =>
      el.localName !== "math" &&
      el.closest("td,th") === (cell ?? null) &&
      center(rect) > origin.top &&
      center(rect) < origin.bottom,
  );
  const piece = end ? on.at(-1) : on[0];
  if (!piece) return;
  const range = lineOffsets(piece.el, piece.rect);
  return { field: fieldOf(piece.el), caret: end ? range.end : range.start };
}

const vacant = (text: string) => !text.replace(/\u200b/gu, "");

// Exclude the separator of a wrapped line. The offset after it is painted
// at the start of the next one.
function lineOffsets(field: Element, line: Edges) {
  const text = fieldText(field);
  if (vacant(text)) return { start: 0, end: 0, wrapped: 0 };
  // Lines follow logical order, even where the characters within one do not.
  function first(past: (rect: DOMRect) => boolean) {
    let low = 0,
      high = text.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const rect = characterAt(field, mid, text.length);
      if (!rect || past(rect)) high = mid;
      else low = mid + 1;
    }
    return low;
  }
  const start = first((rect) => center(rect) > line.top);
  const wrapped = first((rect) => center(rect) >= line.bottom);
  let end = wrapped;
  if (end < text.length) {
    if (text[end - 1] === "\n") end--;
    else while (end > start && /\s/u.test(text[end - 1]!)) end--;
  }
  return { start, end, wrapped };
}

/** The offset nearest to `x` among the characters of `field` on one line. */
export function lineCaret(field: Element, line: Edges, x: number) {
  const text = fieldText(field);
  if (vacant(text)) return 0;
  const { start, end, wrapped } = lineOffsets(field, line);
  let best: { from: number; to: number; rect: DOMRect } | undefined;
  for (const { index, segment } of graphemes.segment(text.slice(start, end))) {
    const from = start + index,
      to = from + segment.length;
    const rect = characterRect(field, from, to);
    if (!rect?.width) continue;
    if (!best || distance(rect, x) < distance(best.rect, x)) best = { from, to, rect };
  }
  if (!best) return start;
  // Digits and Latin words run left to right inside Hebrew. Compare the
  // measured edges of this character instead of trusting its script.
  const edge = (offset: number) => {
    const rect = fieldRange(field, offset, offset)?.getBoundingClientRect();
    return rect?.height && Math.abs(center(rect) - center(best.rect)) < best.rect.height / 2
      ? rect.left
      : undefined;
  };
  const middle = best.rect.left + best.rect.width / 2;
  const opening = edge(best.from),
    closing = edge(best.to);
  // At the edge of a number or word in the other direction, the offset after
  // the character is painted beyond that whole run. Go where the caret shows.
  const after =
    opening !== undefined && closing !== undefined && opening !== closing
      ? Math.abs(closing - x) < Math.abs(opening - x)
      : x < middle === (opening !== undefined ? opening > middle : (closing ?? middle) < middle);
  // Without a separator the offset after the last character of a wrapped
  // line is the first position of the next one.
  return after && !(best.to === wrapped && wrapped < text.length) ? best.to : best.from;
}
