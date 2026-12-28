import { PluginKey, type EditorState } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { PagedPlan } from "./latexPagedFlow";
import { paperZoom } from "./latexNaturalMeasurement";

/** offsetWidth rounds to whole pixels. At fit zoom that error accumulates
 * across every page when a screen distance is converted to document space. */
export function pageScale(root: HTMLElement, screenWidth: number) {
  if (root.closest("[data-stable-opening]")) {
    const style = getComputedStyle(root);
    const width = parseFloat(style.width);
    if (style.boxSizing === "border-box" && width > 0) return screenWidth / width;
  }
  return screenWidth / (root.offsetWidth || 1);
}

export interface PageGeometry {
  readonly page: number;
  readonly from: number;
  readonly to: number;
  readonly top: number;
  readonly column: number;
}
export interface Presentation {
  readonly decorations: DecorationSet;
  readonly plan: PagedPlan | null;
  readonly geometry: readonly PageGeometry[];
  readonly revision: number;
}
export interface PagedTableLayout {
  readonly breaks: readonly { row: number; height: number }[];
  readonly offsets: readonly { row: number; left: number }[];
}
export const latexPagedKey = new PluginKey<Presentation>("scientPagedPresentation");
// The planner verifies nondecreasing starts AND ends while emitting a complete
// immutable plan. Reuse that proof for navigation and local transaction maps.
export const orderedPageRanges = new WeakSet<readonly PageGeometry[]>();

export function pageAtPosition(geometry: readonly PageGeometry[], position: number) {
  if (!geometry.length) return null;
  if (!orderedPageRanges.has(geometry) || !Number.isFinite(position)) {
    const hit = geometry.find((part) => part.from <= position && part.to > position);
    return (hit ?? geometry.findLast((part) => part.from <= position) ?? geometry[0])!.page + 1;
  }
  // First end strictly after the caret. This preserves the first match on
  // overlapping lines. In a gap, use the preceding line, including empty ones.
  let lo = 0;
  let hi = geometry.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (geometry[mid]!.to <= position) lo = mid + 1;
    else hi = mid;
  }
  const next = geometry[lo];
  const line = next && next.from <= position ? next : geometry[Math.max(0, lo - 1)]!;
  return line.page + 1;
}
export interface PagedLayoutProgress {
  pending: boolean;
  /**
   * The browser's last report for each content-visibility block (whether it skips the
   * block's rendering), numbered by the reveals pagination had received at the time.
   */
  readonly visibility: WeakMap<Element, { readonly skipped: boolean; readonly reveal: number }>;
  /** The reveals the last completed pass started after, so measured as rendered. */
  laidOutReveals: number;
}
export const pagedLayoutProgress = new WeakMap<EditorView, PagedLayoutProgress>();
export function pagedLayoutSettled(view: EditorView): boolean {
  return pagedLayoutProgress.get(view)?.pending === false;
}
export function visualPageAt(state: EditorState, position: number): number | null {
  const geometry = latexPagedKey.getState(state)?.geometry;
  return geometry ? pageAtPosition(geometry, position) : null;
}

// Layout publishes immutable arrays and remaps ranges by copy. A revision can
// survive a remap, so key by the actual array. Skip sorting for one-off reads.
const topOrders = new WeakMap<readonly PageGeometry[], "seen" | readonly number[] | null>();

function lowerBoundByTop(geometry: readonly PageGeometry[], top: number) {
  if (geometry.length < 128 || !Number.isFinite(top)) return null;
  let order = topOrders.get(geometry);
  if (order === undefined) {
    topOrders.set(geometry, "seen");
    return null;
  }
  if (order === "seen") {
    // Column starts can move upward. Stable sorting preserves source order
    // for rows at the same height, including empty fragments.
    order = geometry.every((part) => Number.isFinite(part.top))
      ? geometry.map((_, i) => i).sort((a, b) => geometry[a]!.top - geometry[b]!.top)
      : null;
    topOrders.set(geometry, order);
  }
  if (!order) return null;
  let lo = 0;
  let hi = order.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (geometry[order[mid]!]!.top < top) lo = mid + 1;
    else hi = mid;
  }
  return { order, lo };
}

export function firstVisiblePageLine(
  geometry: readonly PageGeometry[],
  top: number,
  bottom: number,
) {
  const index = lowerBoundByTop(geometry, top);
  if (index) {
    const i = index.order[index.lo];
    return i !== undefined && geometry[i]!.top < bottom ? geometry[i] : undefined;
  }
  let first: PageGeometry | undefined;
  for (const part of geometry)
    if (part.top >= top && part.top < bottom && (!first || part.top < first.top)) first = part;
  return first;
}

export function nearestPageLine(geometry: readonly PageGeometry[], y: number) {
  const index = lowerBoundByTop(geometry, y);
  if (!index) {
    let closest: PageGeometry | undefined;
    for (const part of geometry)
      if (!closest || Math.abs(part.top - y) < Math.abs(closest.top - y)) closest = part;
    return closest;
  }
  // Distance increases away from the split. Inspect all ties on either side
  // because the original scan picked the earliest source line, even at a midpoint.
  const { order, lo } = index;
  let best = Infinity;
  let distance = Infinity;
  for (const step of [-1, 1]) {
    for (let i = step < 0 ? lo - 1 : lo; i >= 0 && i < order.length; i += step) {
      const source = order[i]!;
      const delta = Math.abs(geometry[source]!.top - y);
      if (delta > distance) break;
      if (delta < distance || source < best) {
        distance = delta;
        best = source;
      }
    }
  }
  return geometry[best];
}

/** Browser text hit testing sees translated column fragments that lie outside a paragraph's box. */
export function pagedPositionAtPoint(view: EditorView, left: number, top: number): number | null {
  if (!latexPagedKey.getState(view.state)?.plan)
    return view.posAtCoords({ left, top })?.pos ?? null;
  const range = view.dom.ownerDocument.caretRangeFromPoint?.(left, top);
  const caret = range ? { node: range.startContainer, offset: range.startOffset } : null;
  const position = caret ? null : view.dom.ownerDocument.caretPositionFromPoint?.(left, top);
  const point = caret ?? (position && { node: position.offsetNode, offset: position.offset });
  if (point && view.dom.contains(point.node))
    try {
      return view.posAtDOM(point.node, point.offset);
    } catch {
      /* A nested editor owns its own positions. */
    }
  const hit = view.posAtCoords({ left, top });
  if (hit) return hit.pos;
  const geometry = latexPagedKey.getState(view.state)?.geometry ?? [];
  const box = view.dom.getBoundingClientRect();
  const scale = paperZoom(view, box);
  const y = (top - box.top) / scale;
  return nearestPageLine(geometry, y)?.from ?? null;
}

/** The innermost block the reader sees at the top of the reading area. */
const ANCHOR_BLOCK =
  "p, li, h1, h2, h3, h4, h5, h6, .node-latexDisplayMath, .node-latexRichPreview, .node-latexRawBlock, .scient-latex-footnotes";

/** Page margins and column gutters must not hide the first visible reading line. */
export function readLatexVisibleReadingTarget(
  view: EditorView,
  scroll: HTMLElement,
  bounds: DOMRect,
  paper: DOMRect,
) {
  // Hit-test inside the scrollport. The transparent page inset belongs to the scroller.
  const topEdge = bounds.top + scroll.clientTop;
  const box = { top: topEdge, bottom: topEdge + scroll.clientHeight };
  let left = paper.left + paper.width / 2;
  let y = Math.max(box.top, paper.top) + 1;
  const usable = (element: Element | null) =>
    element &&
    element !== view.dom &&
    view.dom.contains(element) &&
    (!element.closest('[data-layout="sourceColumns"]') || element.closest(ANCHOR_BLOCK));
  // Text at the top edge is the reading line itself: anchoring a
  // later line would let rewrapping above it move the top line.
  const readsText = () => {
    if (!usable(view.dom.ownerDocument.elementFromPoint(left, y))) return false;
    try {
      const position = pagedPositionAtPoint(view, left, y);
      if (position === null) return false;
      const line = view.coordsAtPos(position);
      const tolerance = Math.max(4, (line.bottom - line.top) / 2);
      return y >= line.top - tolerance && y <= line.bottom + tolerance;
    } catch {
      return false;
    }
  };
  // The planner already knows the visible line origins. Page margins
  // and column gutters must not make hit testing reveal dozens of
  // otherwise skipped blocks while searching for the first line.
  const geometry = latexPagedKey.getState(view.state)?.geometry;
  const zoom = paperZoom(view, paper);
  if (geometry?.length && !readsText()) {
    const top = (y - paper.top) / zoom;
    const bottom = (box.bottom - paper.top) / zoom;
    const first = firstVisiblePageLine(geometry, top, bottom);
    if (first) {
      try {
        const line = view.coordsAtPos(first.from);
        if (line.bottom > box.top && line.top < box.bottom) {
          left = (line.left + line.right) / 2;
          y = Math.max(box.top + 1, (line.top + line.bottom) / 2);
        }
      } catch {
        // Replaced atom views retain the ordinary hit-test fallback.
      }
    }
  }
  let hit = view.dom.ownerDocument.elementFromPoint(left, y);
  // A page margin or column gutter has no text at the viewport edge.
  // Anchor the first visible content below it rather than dropping the anchor.
  if (!usable(hit)) {
    hit = null;
    search: for (let top = y; top < box.bottom; top += 12) {
      for (const x of [left, paper.left + paper.width / 4, paper.left + (paper.width * 3) / 4]) {
        const candidate = view.dom.ownerDocument.elementFromPoint(x, top);
        if (usable(candidate)) {
          hit = candidate;
          left = x;
          y = top;
          break search;
        }
      }
    }
  }
  if (!hit) return null;
  // A block the browser has not rendered yet is hit as a whole.
  let block: Element = hit;
  while (block.parentElement !== view.dom) block = block.parentElement!;
  const inner = hit.closest(ANCHOR_BLOCK);
  const element = inner && block.contains(inner) ? inner : block;
  return { block, element, left, top: y };
}
