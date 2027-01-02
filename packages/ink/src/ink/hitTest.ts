import type { InkDocument, InkPoint } from "@scientfactory/scientex/display";
import { closestStop, type Paragraph, type Stop } from "./layout";
import { nativeHit } from "./semantic";
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
export function wordBoundsAt(text: string, caret: number): { start: number; end: number } {
  const segments = wordSegmenter.segment(text);
  const here = segments.containing(caret);
  const previous = here?.isWordLike ? undefined : segments.containing(caret - 1);
  const part = previous?.isWordLike ? previous : (here ?? previous);
  return part
    ? { start: part.index, end: part.index + part.segment.length }
    : { start: caret, end: caret };
}

export function pointBefore(a: InkPoint, b: InkPoint) {
  return (
    a.block < b.block ||
    (a.block === b.block && (a.field < b.field || (a.field === b.field && a.caret < b.caret)))
  );
}

// Nested math positions have explicit vertical neighbors. Prose stops
// share a baseline on each wrapped line, independent of the hidden input.
export function verticalStop(plan: Paragraph, offset: number, up: boolean, column?: number) {
  const origin = plan.stops.find((stop) => stop.offset === offset);
  if (!origin) return;
  const x = column ?? origin.x;
  const siblings = up ? origin.above : origin.below;
  if (siblings?.length) {
    const stop = siblings.reduce((a, b) => (Math.abs(a.x - x) < Math.abs(b.x - x) ? a : b));
    return { stop, x };
  }
  if (origin.math) return;
  let stop: Stop | undefined;
  for (const candidate of plan.stops) {
    if (candidate.math || (up ? candidate.y >= origin.y : candidate.y <= origin.y)) continue;
    if (
      !stop ||
      (up ? candidate.y > stop.y : candidate.y < stop.y) ||
      (candidate.y === stop.y && Math.abs(candidate.x - x) < Math.abs(stop.x - x))
    )
      stop = candidate;
  }
  return stop ? { stop, x } : undefined;
}

export function pointAtStop(paper: InkDocument, i: number, s: Stop): InkPoint | null {
  const fields = paper.block(i).fields;
  const k = fields.findIndex((f) => s.offset >= f.from && s.offset <= f.from + f.text.length);

  return k < 0 ? null : { block: i, field: k, caret: s.offset - fields[k]!.from };
}

type PaintedRow = { element: HTMLElement; plan: Paragraph | null };
interface PointerGeometry {
  paper: InkDocument;
  painted: ReadonlyMap<number, PaintedRow>;
  tops: readonly number[];
  heights: readonly number[];
  marginLeft: number;
  rect: DOMRect;
  scale: number;
}

export function pointerHit(
  { paper, painted, tops, heights, marginLeft, rect, scale }: PointerGeometry,
  clientX: number,
  clientY: number,
  direct?: HTMLElement | null,
) {
  const y = (clientY - rect.top) / scale;
  let i = direct ? Number(direct.dataset.block) : -1;
  let row = painted.get(i);
  const exact = !!row && row.element === direct;
  if (!exact) {
    row = undefined;
    for (const [index, candidate] of painted) {
      if (y >= tops[index]! && y < tops[index]! + heights[index]!) {
        i = index;
        row = candidate;
        break;
      }
    }
  }
  if (!row) return null;
  if (!row.plan) {
    const target = nativeHit(row.element, clientX, clientY);
    if (!target) return null;
    const field = paper.block(i).fields[target.field];
    if (!field) return null;
    return {
      block: i,
      point: { block: i, field: target.field, caret: Math.min(target.caret, field.text.length) },
      native: true,
    };
  }
  // Captured drags target the layer, so use page coordinates without measuring every row.
  const box = exact ? row.element.getBoundingClientRect() : null;
  const x = box ? (clientX - box.left) / scale : (clientX - rect.left) / scale - marginLeft;
  const dy = box ? (clientY - box.top) / scale : y - tops[i]!;
  const stop = closestStop(row.plan, x, dy);
  return stop ? { block: i, point: pointAtStop(paper, i, stop), native: false } : null;
}
