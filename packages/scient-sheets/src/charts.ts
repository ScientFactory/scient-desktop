import type { WorkbookHandle } from "@betteroffice/xlsx";

import type { CellValue } from "./choices.ts";
import { engineResults } from "./engineCopy.ts";
import { formulaUses, isLost } from "./formulas.ts";
import type { WorkbookPackage } from "./package.ts";
import { boxCells, type CellBox, type CellPoint } from "./refs.ts";
import { pointKey } from "./results.ts";
import { child, children, rootElement, textOf } from "./xml.ts";

/** The numbers of a chart's series: their cells, unless they were deleted, and what the file has stored of them. */
interface ChartNumbers {
  readonly cells: { readonly sheet: number; readonly box: CellBox } | undefined;
  readonly stored: ReadonlyMap<number, number> | undefined;
}

interface SheetChart {
  /** It stays with the chart when rows, columns or cells are moved. */
  readonly id: string;
  /** The cells it lies on, and how far into the first of them it begins, in pixels. */
  readonly box: CellBox;
  readonly x: number;
  readonly y: number;
  readonly numbers: readonly ChartNumbers[];
}

/** A chart that does not show what its cells hold, but `earlier` values, or none that are right. */
export interface ChartNote extends Pick<SheetChart, "box" | "x" | "y"> {
  readonly id: string;
  readonly shows: "earlier" | "wrong";
}

/** The charts of each sheet. */
export function chartsIn(source: WorkbookPackage): readonly (readonly SheetChart[])[] {
  if (![...source.parts.keys()].some((part) => /\/charts\//i.test(part))) return [];
  return source.sheets.map(({ part }) =>
    listed(() => source.linked(part, "/drawing")).flatMap((drawing) =>
      listed(() => {
        const text = source.text(drawing);
        const root = rootElement(text);
        const links = new Map(source.links(drawing).map(({ id, target }) => [id, target]));
        return [...children(text, root.contentStart, root.contentEnd)].flatMap((anchor, index) => {
          const from = child(text, anchor, "from");
          // One that keeps its place on the sheet, whatever the cells do.
          const pos = child(text, anchor, "pos")?.attributes;
          const link = /<(?:\w+:)?chart\s[^>]*?\w+:id="([^"]+)"/.exec(
            text.slice(anchor.contentStart, anchor.contentEnd),
          )?.[1];
          const chart = link === undefined ? undefined : links.get(link);
          if ((!from && !pos) || chart === undefined || !source.parts.has(chart)) return [];
          const read = (name: string, corner = from) => {
            const one = corner && child(text, corner, name);
            return one ? Number(textOf(text, one)) : 0;
          };
          const to = child(text, anchor, "to");
          const [x, y] = [
            read("colOff") + Number(pos?.get("x") ?? 0),
            read("rowOff") + Number(pos?.get("y") ?? 0),
          ].map((one) => one / 9525) as [number, number];
          const box = {
            top: read("row"),
            left: read("col"),
            bottom: read("row", to),
            right: read("col", to),
          };
          return [{ id: `${drawing}#${index}`, box, x, y, numbers: numbersOf(source, chart) }];
        });
      }),
    ),
  );
}

/** A note is not worth a workbook that does not open, so what cannot be read has none. */
function listed<T>(read: () => readonly T[]): readonly T[] {
  try {
    return read();
  } catch {
    return [];
  }
}

function numbersOf(source: WorkbookPackage, chart: string): ChartNumbers[] {
  const sheets = source.sheets.map(({ name }) => name.toLowerCase());
  const lists = source
    .text(chart)
    .matchAll(/<(?:\w+:)?(?:val|xVal|yVal|bubbleSize)>\s*<((?:\w+:)?numRef)>[\s\S]*?<\/\1>/g);
  return [...lists].flatMap(([list]) => {
    const text = list.slice(list.indexOf("<", 1)).trim();
    const root = rootElement(text);
    const formula = child(text, root, "f");
    const written = formula ? textOf(text, formula) : "";
    const { cells, unknown } = formulaUses(written);
    const [one, ...more] = cells;
    const sheet = sheets.indexOf(one?.sheet?.toLowerCase() ?? "");
    const lost = isLost(written);
    if (!lost && (!one || more.length > 0 || unknown || sheet < 0)) return [];
    const cache = child(text, root, "numCache");
    const stored = [...(cache ? children(text, cache.contentStart, cache.contentEnd) : [])].flatMap(
      (point) => {
        const value = point.name === "pt" ? child(text, point, "v") : undefined;
        return value
          ? [[Number(point.attributes.get("idx")), Number(textOf(text, value))] as const]
          : [];
      },
    );
    return [
      {
        cells: one && !lost ? { sheet, box: one.box } : undefined,
        stored: stored.length > 0 ? new Map(stored) : undefined,
      },
    ];
  });
}

/**
 * The charts the engine does not draw from their cells: once one of a series is empty or holds no number, it takes the
 * values the file has stored, or none. To be removed when https://github.com/openooxml/betteroffice/issues/3720 is fixed.
 */
export function chartNotes(
  workbook: WorkbookHandle,
  charts: readonly SheetChart[] = [],
): readonly ChartNote[] {
  let left = mostCells;
  return charts.flatMap(({ id, box, x, y, numbers }) =>
    listed(() => {
      left -= numbers.reduce((sum, { cells }) => sum + (cells ? boxCells(cells.box) : 0), 0);
      if (left < 0) return [];
      const shown = numbers.map((one) => shows(workbook, one));
      const worst = shown.find((one) => one === "wrong") ?? shown.find((one) => one !== undefined);
      return worst ? [{ id, box, x, y, shows: worst }] : [];
    }),
  );
}

function shows(
  workbook: WorkbookHandle,
  { cells: range, stored }: ChartNumbers,
): ChartNote["shows"] | undefined {
  if (!range) return stored && "earlier";
  const { sheet, box } = range;
  const cells: CellPoint[] = [];
  for (let row = box.top; row <= box.bottom; row++)
    for (let col = box.left; col <= box.right; col++) cells.push({ row, col });
  const results = engineResults(workbook, sheet, cells);
  const values = cells.map((cell) => results.get(pointKey(cell)));
  if (values.every((value) => value?.kind === "number")) return undefined;
  if (!stored) return "wrong";
  return values.every((value, index) => isStored(value, stored.get(index))) ? undefined : "earlier";
}

/** They are read again after every edit, so the charts of a sheet past this many cells have no note. */
const mostCells = 20_000;

function isStored(value: CellValue | undefined, stored = 0): boolean {
  if (value?.kind === "number")
    return Math.abs(value.value - stored) <= 1e-9 * Math.max(1, Math.abs(stored));
  // Excel stores 0 for a text and nothing for an empty cell or an error.
  if (value?.kind === "bool") return stored === Number(value.value);
  return Number.isNaN(stored) || stored === 0;
}
