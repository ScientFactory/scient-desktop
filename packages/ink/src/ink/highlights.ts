import { fieldRange, fieldText } from "./fieldRange";
import type { InkBlock, InkDocument, InkSelection } from "@scientfactory/scientex/display";
import type { createSearch } from "./search";
import type { Paragraph } from "./layout";

type Rows = ReadonlyMap<number, { element: HTMLElement; plan: Paragraph | null }>;
type Span = InkSelection;

/** Selection in display coordinates, shared by the canvas and MathML. */
export function printedRange(fields: InkBlock["fields"], i: number, selection: Span) {
  const { from, to, printedFrom, printedTo } = selection;
  const first = i === from.block ? from.field : 0;
  const last = i === to.block ? to.field : fields.length - 1;
  const start = fields[first],
    end = fields[last];
  if (!start || !end) return null;
  return {
    first,
    last,
    from: i === from.block ? (printedFrom ?? start.from + from.caret) : 0,
    to: i === to.block ? (printedTo ?? end.from + to.caret) : Infinity,
  };
}

// Delimiters have no editable field. Include them when a drag leaves
// their grid, keeping selections within the same grid local to its cells.
function includeCrossedFences(range: Range) {
  const { startContainer, endContainer } = range;
  for (const start of [true, false]) {
    const inside = start ? startContainer : endContainer;
    const outside = start ? endContainer : startContainer;
    let group = inside.parentElement?.closest("[data-ink-fenced]");
    while (group && !group.contains(outside)) {
      if (start) range.setStartBefore(group);
      else range.setEndAfter(group);
      group = group.parentElement?.closest("[data-ink-fenced]");
    }
  }
}

function drawRange(
  container: HTMLElement,
  base: DOMRect,
  scale: number,
  range: Range,
  active?: boolean,
) {
  for (const rect of range.getClientRects()) drawRect(container, base, scale, rect, active);
}
function drawRect(
  container: HTMLElement,
  base: DOMRect,
  scale: number,
  rect: DOMRect,
  active?: boolean,
) {
  const mark = document.createElement("div");
  if (active === undefined) mark.dataset.inkSelection = "";
  else mark.dataset.scientMarkdownSearchMatch = active ? "active" : "match";
  Object.assign(mark.style, {
    position: "absolute",
    left: (rect.left - base.left) / scale + "px",
    top: (rect.top - base.top) / scale + "px",
    width: rect.width / scale + "px",
    height: rect.height / scale + "px",
    background: active === undefined ? "#2878ee44" : active ? "#f59e0b88" : "#fde04788",
  });
  container.append(mark);
}

export function createHighlights(
  layer: HTMLElement,
  painted: Rows,
  currentScale: (rect: DOMRect) => number,
  searchMarks: HTMLElement,
  marks: HTMLElement,
  search: ReturnType<typeof createSearch>,
) {
  const { matchesInBlock } = search;
  function highlightSearchNative() {
    searchMarks.replaceChildren();
    if (!search.total) return;
    const base = layer.getBoundingClientRect();
    const scale = currentScale(base);
    for (const [i, row] of painted) {
      if (row.plan) continue;
      const hits = matchesInBlock(i);
      if (!hits.length) continue;
      for (const hit of hits) {
        const field = row.element.querySelector('[data-ink-field="' + hit.field + '"]');
        const range = field && fieldRange(field, hit.from, hit.to);
        if (!range) continue;
        drawRange(searchMarks, base, scale, range, hit.active);
      }
    }
  }

  function highlightSelection(paper: InkDocument, selection?: Span) {
    marks.replaceChildren();
    if (!selection) return;
    const base = layer.getBoundingClientRect();
    const scale = currentScale(base);
    for (const [i, row] of painted) {
      if (row.plan || i < selection.from.block || i > selection.to.block) continue;
      const { fields, table } = paper.block(i);
      if (selection.cells && table) {
        const { top, bottom, left, right } = selection.cells;
        for (const cell of row.element.querySelectorAll<HTMLTableCellElement>(
          "[data-ink-table] td,[data-ink-table] th",
        )) {
          const row = cell.parentElement as HTMLTableRowElement;
          const r = Number(row.dataset.inkGridRow ?? row.rowIndex);
          const col = Number(cell.getAttribute("aria-colindex")) - 1;
          if (r < top || r > bottom || col < left || col > right) continue;
          drawRect(marks, base, scale, cell.getBoundingClientRect());
        }
        continue;
      }
      if (!fields.length) continue;
      // One highlight across the selected part of a formula, including
      // intervening operators, fences and fraction rules.
      const formulas = new Map<Element, Range>();
      const span = printedRange(fields, i, selection);
      if (!span) continue;
      const { first: sf, last: ef, from: lo, to: hi } = span;
      for (const el of row.element.querySelectorAll("[data-ink-field],[data-ink-symbol]")) {
        const symbol = el.getAttribute("data-ink-symbol");
        const f = symbol === null ? Number(el.getAttribute("data-ink-field")) : -1;
        if (symbol === null ? f < sf || f > ef : Number(symbol) < lo || Number(symbol) >= hi)
          continue;
        const len = fieldText(el).length;
        const startOffset = Math.min(
          len,
          i === selection.from.block && f === sf ? selection.from.caret : 0,
        );
        const endOffset = Math.min(
          len,
          i === selection.to.block && f === ef ? selection.to.caret : len,
        );
        if (startOffset >= endOffset) continue;
        const range = fieldRange(el, startOffset, endOffset);
        if (!range) continue;

        const formula = el.closest("math");
        if (!formula) {
          drawRange(marks, base, scale, range);
          continue;
        }
        const existing = formulas.get(formula);
        if (existing) existing.setEnd(range.endContainer, range.endOffset);
        else formulas.set(formula, range);
      }
      for (const [formula, range] of formulas) {
        const first = formula.querySelector("[data-ink-field]");
        const last = Array.from(formula.querySelectorAll("[data-ink-field]")).at(-1);
        const full =
          first?.contains(range.startContainer) &&
          last?.contains(range.endContainer) &&
          range.startOffset === 0 &&
          range.endOffset === range.endContainer.textContent?.length;
        includeCrossedFences(range);
        drawRect(
          marks,
          base,
          scale,
          full && formula.getAttribute("display") !== "block"
            ? formula.getBoundingClientRect()
            : range.getBoundingClientRect(),
        );
      }
    }
  }

  return { highlightSearchNative, highlightSelection };
}
