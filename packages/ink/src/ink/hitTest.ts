import type { InkDocument, InkPoint } from "@scientfactory/scientex/display";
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

interface PointerGeometry {
  paper: InkDocument;
  painted: ReadonlyMap<number, HTMLElement>;
  tops: readonly number[];
  heights: readonly number[];
  rect: DOMRect;
  scale: number;
}

export function pointerHit(
  { paper, painted, tops, heights, rect, scale }: PointerGeometry,
  clientX: number,
  clientY: number,
  direct?: HTMLElement | null,
): InkPoint | null {
  const y = (clientY - rect.top) / scale;
  let i = direct ? Number(direct.dataset.block) : -1;
  let row = painted.get(i);
  if (!row || row !== direct) {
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
  const target = nativeHit(row, clientX, clientY);
  const field = target && paper.block(i).fields[target.field];
  if (!field) return null;
  return { block: i, field: target.field, caret: Math.min(target.caret, field.text.length) };
}
