import { expect, it } from "vite-plus/test";
import {
  firstVisiblePageLine,
  nearestPageLine,
  orderedPageRanges,
  pageAtPosition,
  type PageGeometry,
} from "./latexPagedGeometry";

it("agrees with the full scan for overlaps, ties, empty lines and gaps", () => {
  const lines = [
    [2, 4],
    [2, 5],
    [4, 5],
    [5, 5],
    [8, 12],
    [12, 12],
  ].map(([from, to], page) => ({ from: from!, to: to!, page, top: page, column: 0 }));
  const positions = Array.from({ length: 18 }, (_, i) => i - 2);
  const expected = positions.map((p) => pageAtPosition(lines, p));
  orderedPageRanges.add(lines);
  expect(positions.map((p) => pageAtPosition(lines, p))).toEqual(expected);
  expect(pageAtPosition([], 0)).toBeNull();
  expect(pageAtPosition([...lines].reverse(), 4)).toBe(3);
});

it("looks up a page without visiting all earlier ranges", () => {
  let reads = 0;
  const lines = Array.from({ length: 4096 }, (_, page) => ({
    page,
    column: 0,
    top: page,
    from: 2 * page,
    get to() {
      reads++;
      return 2 * page + 2;
    },
  }));
  orderedPageRanges.add(lines);
  expect(pageAtPosition(lines, 8191)).toBe(4096);
  expect(reads).toBeLessThanOrEqual(13);
});

it("matches source-order scans across columns, equal tops, midpoints and empty ranges", () => {
  const lines = Array.from({ length: 256 }, (_, i) => ({
    page: 0,
    column: Math.floor(i / 64),
    top: (i % 64) * 10 + (i < 64 ? 20 : 0),
    from: i * 2,
    to: i * 2 + (i % 2),
  }));
  const expected = (y: number, bottom: number) => {
    let first: PageGeometry | undefined;
    let closest: PageGeometry | undefined;
    for (const part of lines) {
      if (part.top >= y && part.top < bottom && (!first || part.top < first.top)) first = part;
      if (!closest || Math.abs(part.top - y) < Math.abs(closest.top - y)) closest = part;
    }
    expect(firstVisiblePageLine(lines, y, bottom)).toBe(first);
    expect(nearestPageLine(lines, y)).toBe(closest);
  };
  for (const y of [-1, 0, 5, 15, 20, 20.5, 25, 650, 700, Number.MAX_VALUE, NaN]) {
    for (const height of [0, 5, 11]) expected(y, y + height);
  }
  expect(nearestPageLine(lines, 15)).toBe(lines[0]);
  expect(firstVisiblePageLine(lines, 15, 20)).toBeUndefined();
  expect(firstVisiblePageLine([], 0, 20)).toBeUndefined();
  expect(nearestPageLine([], 10)).toBeUndefined();
  const malformed = [{ ...lines[0]!, top: NaN }, ...lines];
  expect(firstVisiblePageLine(malformed, 20, 21)).toBe(lines[0]);
  expect(nearestPageLine(malformed, 20)).toBe(malformed[0]);
});

it("defers the top index, shares it across lookups and respects remapped positions", () => {
  let reads = 0;
  const lines = Array.from({ length: 4096 }, (_, i) => ({
    page: i,
    column: 0,
    from: i,
    to: i + 1,
    get top() {
      reads++;
      return 4096 - i;
    },
  }));
  expect(firstVisiblePageLine(lines, 5000, 5001)).toBeUndefined();
  expect(reads).toBe(lines.length);
  expect(nearestPageLine(lines, 1)).toBe(lines.at(-1));
  reads = 0;
  expect(firstVisiblePageLine(lines, 1, 2)).toBe(lines.at(-1));
  expect(nearestPageLine(lines, 4095.5)).toBe(lines[0]);
  expect(reads).toBeLessThan(40);
  const remapped = lines.map((part) => ({ ...part, from: part.from + 1, to: part.to + 1 }));
  expect(nearestPageLine(remapped, 1)).toBe(remapped.at(-1));
  expect(firstVisiblePageLine(remapped, 1, 2)).toBe(remapped.at(-1));
});
