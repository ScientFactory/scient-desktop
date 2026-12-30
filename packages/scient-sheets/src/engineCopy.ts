import { translateFormulasOn, type WorkbookHandle } from "@betteroffice/xlsx";
import { strToU8, zipSync } from "fflate";

import type { CellValue } from "./choices.ts";
import { Dependents, type FormulaNode, nodeKey } from "./dependents.ts";
import { formulaUses, spansSheets } from "./formulas.ts";
import { shiftFormula } from "./lines.ts";
import { workbookNames } from "./names.ts";
import type { WorkbookPackage } from "./package.ts";
import { type CellBox, type CellPoint, cellName, inBox, parseBox } from "./refs.ts";
import {
  type FileFormula,
  type FileSheet,
  equalResult,
  fileSheet,
  isLeft,
  isoSerial,
  plainStrings,
  pointKey,
  sameResult,
} from "./results.ts";
import { placedRows, splice } from "./sheetCells.ts";
import { children, encodeXml, type XmlElement } from "./xml.ts";

export type OpenWorkbook = (bytes: Uint8Array) => WorkbookHandle;

/** One of the file's formulas, and what the engine made of it when the file was opened. */
export interface KnownFormula extends FormulaNode {
  readonly key: string;
  /** What it says, as a person types it. */
  readonly text: () => string;
  /**
   * The engine gets another result than the file holds. It is shown the file's result as a plain value instead, and
   * never works this formula out.
   */
  readonly kept: boolean;
  /** It fills one cell, without a mark the engine cannot write. */
  readonly plain: boolean;
  /** Whether the file has a result for it. `left`: a save left it to Excel, which did not open the file since. */
  readonly result: "held" | "none" | "left";
  /** Written as one left to Excel, but by another program. Saving gives it its result, so that it is not mistaken. */
  readonly alike: boolean;
}

export interface EngineCopy {
  readonly workbook: WorkbookHandle;
  readonly formulas: ReadonlyMap<string, KnownFormula>;
  readonly dependents: Dependents;
  /** Whether there is any formula the engine gets wrong. */
  readonly anyKept: boolean;
  /** Formulas whose result changes by itself, with the time or by chance. */
  readonly timed: ReadonlySet<FormulaNode>;
  /** By sheet, each cell a formula of the file fills, with the engine's result when the file was opened. */
  readonly filled: readonly ReadonlyMap<string, FilledCell>[];
}

export interface FilledCell {
  readonly at: CellPoint;
  readonly formula: KnownFormula;
  /** A later difference from this comes from an edit. */
  readonly value: CellValue | undefined;
}

interface Node extends KnownFormula {
  readonly source: FileFormula;
}

/**
 * Opens the engine on a copy of the file made for it. The engine loses cells whose place is not written out, cannot
 * read dates written as dates, and works out every formula again when it opens a file, some of them wrongly. The copy
 * says every cell's place, and holds a plain value for each formula the engine disagrees with the file about.
 */
export function openEngineCopy(
  open: OpenWorkbook,
  original: Uint8Array,
  source: WorkbookPackage,
): EngineCopy {
  const strings = plainStrings(source);
  const sheets = source.sheets.map(({ part }) => fileSheet(source, part, strings));
  const plain = new Map<string, string>();
  for (const [index, { part }] of source.sheets.entries()) {
    const text = sheets[index]?.source ?? "";
    const next = withPlaces(text, source.date1904);
    if (next !== text) plain.set(part, next);
  }
  let nodes = readNodes(source, sheets);
  const names = source.sheets.map((sheet) => sheet.name);
  const dependents = new Dependents(nodes.values(), names);
  const clocks = [...nodes.values()].filter((node) => node.uses.timed);
  const timed = new Set<FormulaNode>([...clocks, ...dependents.reached(clocks, () => false)]);

  const late = [...nodes.values()].filter((node) => node.uses.late);
  const chances = [...nodes.values()].filter((node) => node.uses.chance);
  const random = dependents.reached(chances, () => false, true);
  let workbook = open(plain.size === 0 ? original.slice() : rebuild(source, plain, true));
  // Results that only follow from another wrong one are right again once that one is kept, so the first tries keep
  // only the formulas wrong by themselves.
  for (let attempt = 0; ; attempt++) {
    const unsure = new Set(
      workOutLate(
        workbook,
        late.filter((node) => nodes.get(nodeKey(node))?.kept !== true),
        random,
        chances.length > 0,
      ).map(nodeKey),
    );
    const results = sheets.map((sheet, index) =>
      engineResults(
        workbook,
        index,
        [...sheet.results.values()].map(({ at }) => at),
      ),
    );
    const wrong = [...nodes.values()].filter(
      (node) =>
        !node.kept &&
        (unsure.has(node.key) || spansSheets(node.uses) || differs(node, sheets, results, timed)),
    );
    if (wrong.length === 0 || attempt === 3)
      return {
        workbook,
        formulas: nodes,
        anyKept: [...nodes.values()].some((node) => node.kept),
        dependents: new Dependents(nodes.values(), names),
        timed: new Set([...timed].map((node) => nodes.get(nodeKey(node)) ?? node)),
        filled: sheets.map((sheet, index) => {
          const cells = new Map<string, FilledCell>();
          for (const node of nodes.values())
            if (node.sheet === index)
              for (const [key, at] of cellsOf(node, sheet))
                cells.set(key, { at, formula: node, value: results[index]?.get(key) });
          return cells;
        }),
      };
    const follows = new Set([...dependents.reached(wrong, () => false)].map(nodeKey));
    const first = attempt < 2 ? wrong.filter((node) => !follows.has(node.key)) : [];
    const keep = new Set((first.length > 0 ? first : wrong).map((node) => node.key));
    nodes = new Map(
      [...nodes].map(([key, node]) => [key, keep.has(key) ? { ...node, kept: true } : node]),
    );
    const parts = new Map(plain);
    for (const [index, { part }] of source.sheets.entries()) {
      const kept = [...nodes.values()].filter((node) => node.sheet === index && node.kept);
      if (kept.length > 0)
        parts.set(
          part,
          withPlaces(
            withoutFormulas(workbook, sheets[index]?.source ?? "", kept, nodes),
            source.date1904,
          ),
        );
    }
    workbook.dispose();
    workbook = open(rebuild(source, parts, true));
  }
}

/** The cells the formula fills that are in the file. */
function cellsOf({ box }: KnownFormula, sheet: FileSheet): [string, CellPoint][] {
  const first = { row: box.top, col: box.left };
  if (box.top === box.bottom && box.left === box.right) return [[pointKey(first), first]];
  return [...sheet.results].flatMap(([key, { at }]) =>
    inBox(at, box) ? [[key, at] as [string, CellPoint]] : [],
  );
}

const asksToCalculate = (book: string): boolean =>
  /<(?:\w+:)?calcPr[^>]*\sfullCalcOnLoad\s*=\s*["'](?:1|true)["']/.test(book);

export function readNodes(
  source: WorkbookPackage,
  sheets: readonly FileSheet[],
): Map<string, Node> {
  const lookup = workbookNames(source);
  const nodes = new Map<string, Node>();
  const recalculated = asksToCalculate(source.text(source.workbookPart));
  for (const [sheet, { source: text, results, formulas, firsts }] of sheets.entries())
    for (const formula of formulas) {
      const held = results.get(pointKey(formula.at))?.value !== undefined;
      const alike = !held && isLeft(text, formula.cell.element);
      const left = recalculated && alike;
      const first = formula.shared === undefined ? undefined : firsts.get(formula.shared);
      const from = formula.text === "" && first ? first : formula;
      const moved = {
        rows: formula.at.row - from.at.row,
        columns: formula.at.col - from.at.col,
      };
      const node = {
        sheet,
        box: formula.box,
        text: () => shiftFormula(from.text, moved).replace(/_xl(?:fn|pm|udf|ws)\./g, ""),
        // The engine does not work out data tables, so what it shows for one is what the file holds.
        kept: formula.fills === "dataTable",
        plain: formula.fills === "cell",
        result: held ? ("held" as const) : left ? ("left" as const) : ("none" as const),
        alike: alike && !left,
        uses:
          formula.fills === "dataTable"
            ? tableUses(formula)
            : formulaUses(from.text, moved, lookup(sheet)),
        source: formula,
      };
      const key = nodeKey(node);
      nodes.set(key, { ...node, key });
    }
  return nodes;
}

/** A data table takes the formula at its corner, the values along its sides and the cells they stand in for. */
function tableUses({ box, element }: FileFormula): KnownFormula["uses"] {
  const sides = { ...box, top: Math.max(0, box.top - 1), left: Math.max(0, box.left - 1) };
  const inputs = ["r1", "r2"].flatMap((name) => {
    const input = parseBox(element.attributes.get(name) ?? "");
    return input ? [input] : [];
  });
  return {
    cells: [sides, ...inputs].map((used) => ({ sheet: undefined, box: used })),
    unknown: false,
    timed: false,
    chance: false,
    loose: false,
    definitions: [],
    misread: false,
    late: false,
  };
}

/** Whether the engine got another result than the file holds for any cell the formula fills. */
function differs(
  node: KnownFormula,
  sheets: readonly FileSheet[],
  results: readonly ReadonlyMap<string, CellValue>[],
  timed: ReadonlySet<FormulaNode>,
): boolean {
  const sheet = sheets[node.sheet];
  if (!sheet) return false;
  return cellsOf(node, sheet).some(([key]) => {
    const [before, after] = [sheet.results.get(key)?.value, results[node.sheet]?.get(key)];
    if (!before) return false;
    if (timed.has(node)) return before.kind !== "error" && after?.kind === "error";
    return !after || !sameResult(before, after);
  });
}

/**
 * The engine works these formulas out in the order of their cells, possibly before the cells they use, so everything
 * is worked out again until they stay as they are. Gives those that do not, and those known to use a `random` result:
 * these have it from the time before.
 */
export function workOutLate(
  workbook: WorkbookHandle,
  late: readonly FormulaNode[],
  random: ReadonlySet<FormulaNode>,
  /** Whether any result is random. A formula can use it without saying so, and be the same a few times by chance. */
  anyRandom: boolean,
): readonly FormulaNode[] {
  const nodes = late.filter((node) => !random.has(node));
  const unsure = late.filter((node) => random.has(node));
  if (nodes.length === 0) return unsure;
  const read = () => {
    const results = new Map<FormulaNode, CellValue | undefined>();
    for (const sheet of new Set(nodes.map((node) => node.sheet))) {
      const here = nodes.filter((node) => node.sheet === sheet);
      const first = ({ box }: FormulaNode) => ({ row: box.top, col: box.left });
      const found = engineResults(workbook, sheet, here.map(first));
      for (const node of here) results.set(node, found.get(pointKey(first(node))));
    }
    return results;
  };
  const started = performance.now();
  const still = anyRandom ? 8 : 1;
  const moved = new Map<FormulaNode, number>();
  let before = read();
  let passes = 0;
  for (let last = 0; passes - last < still;) {
    const slow = anyRandom || performance.now() - started > mostTime;
    if (passes >= (slow ? fewestPasses : mostPasses)) break;
    workbook.recalculate();
    passes++;
    const now = read();
    for (const node of nodes) {
      const [was, is] = [before.get(node), now.get(node)];
      if (was && is ? equalResult(was, is) : was === is) continue;
      moved.set(node, passes);
      last = passes;
    }
    before = now;
  }
  return [...unsure, ...nodes.filter((node) => (moved.get(node) ?? 0) > passes - still)];
}

const fewestPasses = 24;
const mostPasses = 200;
/** In milliseconds, for a chain of formulas that is too long to wait for in a large file. */
const mostTime = 3_000;
const mostRanges = 2_000;

/** What the engine has in these cells now. */
export function engineResults(
  workbook: WorkbookHandle,
  sheet: number,
  cells: readonly CellPoint[],
): Map<string, CellValue> {
  const found = new Map<string, CellValue>();
  const sheetId = workbook.sheetInfo().sheetIds[sheet];
  if (sheetId === undefined) return found;
  const points = cells.toSorted((a, b) => a.col - b.col || a.row - b.row);
  const runs: CellBox[] = [];
  for (const { row, col } of points) {
    const last = runs.at(-1);
    if (last && last.left === col && last.bottom === row - 1 && row - last.top < 20_000)
      runs[runs.length - 1] = { ...last, bottom: row };
    else runs.push({ top: row, left: col, bottom: row, right: col });
  }
  while (runs.length > 0) {
    const batch: CellBox[] = [];
    let cells = 0;
    while (runs.length > 0 && batch.length < mostRanges && cells < 20_000) {
      const run = runs.pop();
      if (!run) break;
      batch.push(run);
      cells += run.bottom - run.top + 1;
    }
    const read = workbook.readCells({
      ranges: batch.map((run) => ({
        sheetId,
        range: {
          kind: "rowCol" as const,
          start: { row: run.top, col: run.left },
          end: { row: run.bottom, col: run.right },
        },
      })),
    });
    if (!read.ok) throw new Error(read.failure.message);
    for (const [index, run] of batch.entries())
      for (const [down, [cell] = []] of (read.ranges[index]?.cells ?? []).entries())
        if (cell) found.set(pointKey({ row: run.top + down, col: run.left }), cell.value);
  }
  return found;
}

/** Gives every row and cell its place, and writes dates as the numbers Excel counts them with. */
function withPlaces(source: string, date1904: boolean): string {
  if (
    !/<(?:\w+:)?(?:row|c)(?![^<>]*\sr=)[\s/>]/.test(source) &&
    !/\st\s*=\s*["']d["']/.test(source)
  )
    return source;
  const { rows } = placedRows(source);
  const changes: { start: number; end: number; text: string }[] = [];
  const name = (element: XmlElement, place: string) => {
    if (element.attributes.has("r")) return;
    const at = /^<[^\s/>]+/.exec(source.slice(element.start, element.start + 200))?.[0].length ?? 0;
    const start = element.start + at;
    changes.push({ start, end: start, text: ` r="${place}"` });
  };
  for (const { row, element, cells } of rows) {
    name(element, String(row + 1));
    for (const { at, element: cell } of cells) {
      name(cell, cellName(at));
      if (cell.attributes.get("t") !== "d") continue;
      for (const part of children(source, cell.contentStart, cell.contentEnd)) {
        const serial =
          part.name === "v"
            ? isoSerial(source.slice(part.contentStart, part.contentEnd), date1904)
            : undefined;
        if (serial === undefined) continue;
        const type = /\st\s*=\s*["']d["']/.exec(source.slice(cell.start, cell.contentStart));
        if (type) {
          const start = cell.start + type.index;
          changes.push({ start, end: start + type[0].length, text: "" });
          changes.push({ start: part.contentStart, end: part.contentEnd, text: serial });
        }
      }
    }
  }
  return splice(source, changes);
}

/** Leaves these formulas' results in their cells as plain values. */
function withoutFormulas(
  workbook: WorkbookHandle,
  source: string,
  kept: readonly KnownFormula[],
  nodes: ReadonlyMap<string, Node>,
): string {
  const changes: { start: number; end: number; text: string }[] = [];
  const orphans = new Map<string, FileFormula>();
  for (const { key } of kept) {
    const formula = nodes.get(key)?.source;
    if (!formula) continue;
    changes.push({ start: formula.element.start, end: formula.element.end, text: "" });
    if (formula.shared !== undefined && formula.text !== "") orphans.set(formula.shared, formula);
  }
  if (orphans.size > 0) {
    const sheet = kept[0]?.sheet;
    const others = [...nodes.values()].filter(
      (node) =>
        node.sheet === sheet &&
        !node.kept &&
        node.source.text === "" &&
        node.source.shared !== undefined &&
        orphans.has(node.source.shared),
    );
    const texts = ownTexts(
      workbook,
      others.map((node) => ({
        from: orphans.get(node.source.shared ?? "") ?? node.source,
        to: node.source.at,
      })),
    );
    for (const [index, { source: formula }] of others.entries())
      changes.push({
        start: formula.element.start,
        end: formula.element.end,
        text: formulaElement(source, formula.element, texts[index] ?? ""),
      });
  }
  return splice(source, changes);
}

/** What a shared formula says in other cells, for when its first cell no longer holds it. */
export function ownTexts(
  workbook: WorkbookHandle,
  cells: readonly { readonly from: FileFormula; readonly to: CellPoint }[],
): string[] {
  if (cells.length === 0) return [];
  return translateFormulasOn(
    workbook,
    cells.map(({ from, to }) => ({ from: from.at, to, formula: from.text })),
  ).map((one) => {
    if (one.ok) return one.formula.replace(/^=/, "");
    throw new Error(`A shared formula cannot be written out: ${one.error}`);
  });
}

/** A formula element with this text, in the namespace the given one is written in. */
export function formulaElement(source: string, like: XmlElement, text: string): string {
  const tag = /^<([^\s/>]+)/.exec(source.slice(like.start, like.start + 200))?.[1] ?? "f";
  return `<${tag}>${encodeXml(text)}</${tag}>`;
}

export function rebuild(
  source: WorkbookPackage,
  parts: ReadonlyMap<string, string>,
  /** It is only opened again right away, so making it small would take longer than it saves. */
  passing = false,
): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  for (const [name, bytes] of source.parts) {
    const next = parts.get(name);
    // Pictures are compressed already.
    files[name] =
      next !== undefined
        ? strToU8(next)
        : /\.(?:png|jpe?g|gif|emf|wmf|mp4)$/i.test(name)
          ? [bytes, { level: 0 }]
          : bytes;
  }
  // The time of Excel's own files, so that the same content is always the same file.
  const mtime = "1980-01-01T00:00:00";
  return zipSync(files, passing ? { mtime, level: 0 } : { mtime });
}
