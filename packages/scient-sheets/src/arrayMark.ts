import type { CellValue } from "./choices.ts";
import { tightCalls } from "./calls.ts";
import type { NameLookup } from "./formulas.ts";
import { boxCells, parseBox } from "./refs.ts";

/** Something in a formula that stands for several cells or values. */
interface Several {
  /** `perhaps`: whether it is several depends on what is worked out. */
  readonly kind: "range" | "name" | "array" | "constant" | "perhaps";
  /** Something is worked out with each of them: by a function, or by an operator such as *. */
  readonly each: "function" | "operator" | undefined;
  /** In a function that never works on several values unless the formula is marked, even inside SUMPRODUCT. */
  readonly choice: boolean;
}

const words = (text: string) => text.split(" ");
/** Functions that take several cells as they are, and in which arguments: all, or by place, "3+" from the third on. */
const takers = new Map<string, (place: number) => boolean>();
const take = (names: string, places: (place: number) => boolean = () => true) => {
  for (const name of words(names)) takers.set(name, places);
};
const at =
  (...places: number[]) =>
  (place: number) =>
    places.includes(place);
take(
  "AND AREAS AVEDEV AVERAGE AVERAGEA COLUMNS CONCAT COUNT COUNTA COUNTBLANK DEVSQ GCD GEOMEAN HARMEAN HSTACK KURT LCM " +
    "MAX MAXA MDETERM MEDIAN MIN MINA MINVERSE MMULT MODE MODE.MULT MODE.SNGL MULTINOMIAL OR PRODUCT ROWS SKEW " +
    "SKEW.P STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA SUM SUMPRODUCT SUMSQ VAR VAR.P VAR.S VARA VARP VARPA VSTACK XOR",
);
take(
  "CHOOSECOLS CHOOSEROWS COUNTIF DROP EXPAND FILTER INDEX IRR LARGE MIRR OFFSET PERCENTILE PERCENTILE.EXC " +
    "PERCENTILE.INC PERCENTRANK PERCENTRANK.EXC PERCENTRANK.INC QUARTILE QUARTILE.EXC QUARTILE.INC SMALL SORT TAKE " +
    "TOCOL TOROW TRIMMEAN UNIQUE WRAPCOLS WRAPROWS Z.TEST ZTEST",
  at(1),
);
take(
  "CHISQ.TEST CHITEST CORREL COVAR COVARIANCE.P COVARIANCE.S F.TEST FREQUENCY FTEST GROWTH INTERCEPT LINEST LOGEST " +
    "PEARSON PROB RSQ SLOPE STEYX SUMX2MY2 SUMX2PY2 SUMXMY2 T.TEST TREND TTEST XIRR",
  at(1, 2),
);
take("HLOOKUP MATCH RANK RANK.AVG RANK.EQ VLOOKUP XMATCH", at(2));
take("FORECAST FORECAST.LINEAR LOOKUP XLOOKUP XNPV", at(2, 3));
take("AVERAGEIF SUMIF", at(1, 3));
take("DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DSUM DVAR DVARP", at(1, 3));
take("NETWORKDAYS WORKDAY", at(3));
take("NETWORKDAYS.INTL SERIESSUM WORKDAY.INTL", at(4));
take("NPV SUBTOTAL", (place) => place > 1);
take("AGGREGATE TEXTJOIN", (place) => place > 2);
take("COUNTIFS", (place) => place % 2 === 1);
take("AVERAGEIFS MAXIFS MINIFS SORTBY SUMIFS", (place) => place === 1 || place % 2 === 0);

/** Whether this function takes several cells as they are in this argument, counted from 1. */
export const takesCells = (name: string, place: number) => takers.get(name)?.(place) === true;

/** These work on each value of their arguments by themselves. */
const eachTakers = new Set(words("AGGREGATE LOOKUP MMULT SUMPRODUCT"));
const choices = new Set(words("CHOOSE IF IFERROR IFNA IFS INDEX N OFFSET SWITCH T TRANSPOSE"));
/** Their result fills several cells. */
const spilling = new Set(
  words(
    "BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND FILTER FREQUENCY GROUPBY GROWTH HSTACK LINEST LOGEST MAKEARRAY MAP " +
      "MINVERSE MMULT MODE.MULT MUNIT PIVOTBY RANDARRAY SCAN SEQUENCE SORT SORTBY TAKE TEXTSPLIT TOCOL TOROW TRANSPOSE " +
      "TREND TRIMRANGE UNIQUE VSTACK WRAPCOLS WRAPROWS",
  ),
);

interface Frame {
  /** Nothing for brackets that only group. */
  readonly name: string | undefined;
  readonly args: { readonly text: string; readonly several: readonly Several[] }[];
  /** What LET has given its names so far. */
  readonly bound: Map<string, readonly Several[]>;
  several: Several[];
  operator: boolean;
  from: number;
}

const lexer =
  /"(?:[^"]|"")*"|(\{[^}]*\})|((?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.])|((?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?\d+)(?![\p{L}\p{N}_(.])|([\p{L}_][\p{L}\p{N}_.]*)?\(|([\p{L}_\\][\p{L}\p{N}_.\\]*)(?:\[((?:'.|[^[\]']|\[(?:'.|[^\]'])*\])*)\])?|\d+(?:\.\d*)?(?:E[-+]?\d+)?|\)|,|:|<=|>=|<>|[-+*/^&=<>%]/giu;

/** What a cell holds, for a formula that has to be judged by it. */
export type Holds = (cell: string) => CellValue | undefined;

/**
 * Whether Excel would need this formula marked as an array for it to give what the engine shows, or `perhaps`. The
 * engine cannot write that mark yet, and without it Excel quietly works with a single cell instead of each.
 */
export function needsArrayMark(
  formula: string,
  names: NameLookup = () => undefined,
  holds: Holds = () => undefined,
): boolean | "perhaps" {
  const left = severalIn(formula, names, 0, holds);
  // A named column gives the cell in its row, in both. A range typed that way is meant to give all.
  if (
    left === undefined ||
    left.some(({ kind, each }) => kind === "array" || (kind === "range" && each !== "function"))
  )
    return true;
  return left.some(({ kind }) => kind === "perhaps") && "perhaps";
}

/**
 * Whether the engine reads a name that stands for this as Excel does. It takes cells without $ from the wrong place,
 * and only one value of what is worked out with each of several.
 */
export function readsName(definition: string, names: NameLookup): boolean {
  const plain = definition.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, '""');
  for (const [cells] of plain.matchAll(loose))
    if (parseBox(cells) && !cells.split(":").every((one) => /^(?:\$[A-Z]+)?(?:\$\d+)?$/i.test(one)))
      return false;
  const left = severalIn(definition, names, 1);
  return (
    left !== undefined &&
    left.length < 2 &&
    left.every(({ kind, each }) => kind !== "constant" && each === undefined)
  );
}
const loose =
  /(?<![\p{L}\p{N}_.$])(?:\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.!])/giu;

/** What stands for several cells or values in the outcome. Nothing when some of it is worked with in a function. */
function severalIn(
  written: string,
  names: NameLookup,
  depth: number,
  holds: Holds = () => undefined,
): Several[] | undefined {
  const formula = tightCalls(written);
  const frame = (name: string | undefined, from: number): Frame => ({
    name,
    args: [],
    bound: new Map(),
    several: [],
    operator: false,
    from,
  });
  const inside = [frame(undefined, 0)];
  const add = (kind: Several["kind"]) =>
    inside.at(-1)?.several.push({ kind, each: undefined, choice: false });
  for (const match of formula.matchAll(lexer)) {
    const [text, constant, , range, , cell, called, word, part] = match;
    // P0 looks like a cell, but there is no row 0.
    const name = cell !== undefined && !parseBox(cell) ? cell : word;
    const end = match.index + text.length;
    const current = inside.at(-1);
    if (!current) return [];
    if (constant) add("constant");
    else if (range) {
      const box = parseBox(range);
      if (box && boxCells(box) > 1) add("range");
    } else if (name !== undefined) {
      const key = name.toLowerCase().replace(/^_xlpm\./, "");
      const given = inside.findLast(({ bound }) => bound.has(key))?.bound.get(key);
      current.several.push(...(given ?? severalNamed(names(name, part), part, names, depth)));
    } else if (text.endsWith("(") && !text.startsWith('"'))
      inside.push(frame(called?.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, "") ?? "", end));
    else if (text === "," || text === ")") {
      closeArgument(current, formula.slice(current.from, match.index).trim());
      current.from = end;
      if (text === ",") continue;
      inside.pop();
      const outcome = outcomeOf(current, holds);
      if (!outcome) return undefined;
      inside.at(-1)?.several.push(...outcome);
    } else if (text === ":") add("range");
    else if (/^[-+*/^&=<>%]/.test(text)) current.operator = true;
  }
  const [last] = inside;
  if (!last) return [];
  closeArgument(last, "");
  return last.args.flatMap(({ several }) => several);
}

function closeArgument(frame: Frame, text: string): void {
  const several = distinct(
    frame.operator
      ? frame.several.map((one): Several => ({ ...one, each: "operator" }))
      : frame.several,
  );
  // LET(name, value, ...)
  const before = frame.args.at(-1);
  if (frame.name === "LET" && before && frame.args.length % 2 === 1)
    frame.bound.set(before.text.toLowerCase().replace(/^_xlpm\./, ""), several);
  frame.args.push({ text, several });
  frame.several = [];
  frame.operator = false;
}

/** Each kind at most twice, which tells more than one. LET can use a name of its own over and over. */
function distinct(several: readonly Several[]): Several[] {
  const seen = new Map<string, number>();
  return several.filter((one) => {
    const kind = `${one.kind} ${one.each} ${one.choice}`;
    const count = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, count);
    return count < 3;
  });
}

const single = /^(?:(?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?\$?[A-Z]{1,3}\$?[1-9]\d*$/iu;
/** These never give 0. */
const place = /^(?:X?MATCH|ROWS?|COLUMNS?)\([^()]*(?:\([^()]*\)[^()]*)*\)$/i;
/** Whether this is a place in a list, and not 0, which stands for all of it. */
function isPlace(text: string, holds: Holds): boolean {
  if (/^\d+$/.test(text)) return Number(text) > 0;
  const value = single.test(text) ? holds(text) : undefined;
  return value ? value.kind === "number" && value.value >= 1 : place.test(text);
}

/** Whether what a function gives is several cells, when that hangs on its arguments. */
function givesSeveral({ name, args }: Frame, holds: Holds): boolean | "perhaps" {
  const given = args.map(({ text }) => text);
  const [first = "", second = "", third = ""] = given;
  const list = (args[0]?.several.length ?? 0) > 0;
  switch (name) {
    case "INDEX":
      if (!list) return false;
      if (given.slice(1, 3).some((text) => text === "" || /^0+$/.test(text))) return true;
      if (args.length < 3 && !isLine(first)) return "perhaps";
      return !given.slice(1, 3).every((text) => isPlace(text, holds)) && "perhaps";
    case "OFFSET": {
      const [rows = "", columns = ""] = given.slice(3, 5);
      return list
        ? rows !== "1" || columns !== "1"
        : [rows, columns].some((text) => text !== "" && text !== "1");
    }
    case "INDIRECT": {
      const text = /^"([^"]*)"$/.exec(first)?.[1] ?? heldText(first, holds);
      if (text !== undefined) return text.includes(":") || (!single.test(text) && "perhaps");
      const [, start = "", row = ""] = /^"([^":]*[A-Z]\$?)"\s*&\s*(.+)$/i.exec(first) ?? [];
      return !(single.test(`${start}1`) && isPlace(row, holds)) && "perhaps";
    }
    case "XLOOKUP":
      return third !== "" && second !== "" && !isLine(third) && "perhaps";
    default:
      return name !== undefined && spilling.has(name);
  }
}

function heldText(cell: string, holds: Holds): string | undefined {
  const value = single.test(cell) ? holds(cell) : undefined;
  return value?.kind === "text" ? value.value : undefined;
}

/** One row, one column or a named one: with a place in it that is one cell. */
export function isLine(text: string): boolean {
  const box = parseBox(text.replace(/^(?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!/u, ""));
  if (box) return box.top === box.bottom || box.left === box.right;
  return /^[\p{L}_\\][\p{L}\p{N}_.\\]*\[[^[\]#@',:]+\]$/u.test(text);
}

/** What a function leaves of the several in its arguments, or nothing when Excel would take one of each. */
function outcomeOf(frame: Frame, holds: Holds): Several[] | undefined {
  const { name, args } = frame;
  if (!name) return args.flatMap(({ several }) => several);
  if (name === "LET") return [...(args.at(-1)?.several ?? [])];
  const left: Several[] = [];
  for (const [index, { several }] of args.entries())
    for (const one of several) {
      const takes = name === "CONCATENATE" || takers.get(name)?.(index + 1) === true;
      if (takes && one.kind === "perhaps") {
        const alone = one.each === undefined || (!one.choice && eachTakers.has(name));
        if (!alone || name === "CONCATENATE") left.push(one);
      } else if (!takes)
        left.push({
          ...one,
          each: one.each ?? "function",
          choice: one.choice || choices.has(name),
        });
      else if (one.kind === "constant") continue;
      else if (name === "CONCATENATE" || (one.each && (one.choice || !eachTakers.has(name))))
        return undefined;
    }
  const several = givesSeveral(frame, holds);
  if (several)
    left.push({ kind: several === true ? "array" : several, each: undefined, choice: false });
  return left;
}

function severalNamed(
  stands: string | undefined,
  part: string | undefined,
  names: NameLookup,
  depth: number,
): Several[] {
  if (stands === undefined || depth > 3) return [];
  const one: Several = { kind: "name", each: undefined, choice: false };
  if (part !== undefined && /^\s*(?:@|\[?\s*#This Row)/i.test(part))
    return /^\s*@\s*\[?[^[\]:]+\]?\s*$|,\s*\[(?:'.|[^\]'])*\]\s*$/.test(part) ? [] : [one];
  const cells = /^(?:'(?:[^']|'')*'!|[^'!()]*!)?([$A-Z\d:]+)$/i.exec(stands)?.[1];
  const box = cells === undefined ? undefined : parseBox(cells);
  if (box) return boxCells(box) > 1 ? [one] : [];
  const inner = severalIn(stands, names, depth + 1);
  if (!inner) return [one];
  return inner.map(({ kind }) => (kind === "constant" ? { ...one, kind } : one));
}
