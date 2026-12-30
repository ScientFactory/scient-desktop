import type { NameLookup } from "./formulas.ts";
import { boxCells, parseBox } from "./refs.ts";

/** Something in a formula that stands for several cells or values. */
interface Several {
  readonly kind: "range" | "name" | "array" | "constant";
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

/** These work on each value of their arguments by themselves. */
const eachTakers = new Set(words("AGGREGATE LOOKUP MMULT SUMPRODUCT"));
const choices = new Set(words("CHOOSE IF IFERROR IFNA IFS INDEX N OFFSET SWITCH T TRANSPOSE"));
/** Their result fills several cells. */
const spilling = new Set(
  words(
    "BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND FILTER FREQUENCY GROWTH HSTACK LINEST LOGEST MAKEARRAY MAP MINVERSE " +
      "MMULT MODE.MULT MUNIT RANDARRAY SCAN SEQUENCE SORT SORTBY TAKE TEXTSPLIT TOCOL TOROW TRANSPOSE TREND UNIQUE " +
      "VSTACK WRAPCOLS WRAPROWS",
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

/**
 * Whether Excel would need this formula marked as an array for it to give what the engine shows. The engine cannot
 * write that mark yet, and without it Excel quietly works with a single cell instead of each.
 */
export function needsArrayMark(formula: string, names: NameLookup = () => undefined): boolean {
  const left = severalIn(formula, names, 0);
  // A named column gives the cell in its row, in both. A range typed that way is meant to give all.
  return (
    left === undefined ||
    left.some(({ kind, each }) => kind === "array" || (kind === "range" && each !== "function"))
  );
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
function severalIn(formula: string, names: NameLookup, depth: number): Several[] | undefined {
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
      const outcome = outcomeOf(current);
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
  const several = frame.operator
    ? frame.several.map((one): Several => ({ ...one, each: "operator" }))
    : frame.several;
  // LET(name, value, ...)
  const before = frame.args.at(-1);
  if (frame.name === "LET" && before && frame.args.length % 2 === 1)
    frame.bound.set(before.text.toLowerCase().replace(/^_xlpm\./, ""), several);
  frame.args.push({ text, several });
  frame.several = [];
  frame.operator = false;
}

/** What a function leaves of the several in its arguments, or nothing when Excel would take one of each. */
function outcomeOf({ name, args }: Frame): Several[] | undefined {
  if (!name) return args.flatMap(({ several }) => several);
  if (name === "LET") return [...(args.at(-1)?.several ?? [])];
  const left: Several[] = [];
  for (const [index, { several }] of args.entries())
    for (const one of several) {
      const takes = name === "CONCATENATE" || takers.get(name)?.(index + 1) === true;
      if (!takes)
        left.push({
          ...one,
          each: one.each ?? "function",
          choice: one.choice || choices.has(name),
        });
      else if (one.kind === "constant") continue;
      else if (name === "CONCATENATE" || (one.each && (one.choice || !eachTakers.has(name))))
        return undefined;
    }
  const given = args.map(({ text }) => text);
  const several =
    spilling.has(name) ||
    (name === "INDEX" &&
      (args[0]?.several.length ?? 0) > 0 &&
      given.slice(1, 3).some((text) => text === "" || text === "0")) ||
    (name === "OFFSET" && given.slice(3, 5).some((text) => text !== "" && text !== "1")) ||
    (name === "INDIRECT" && /"[^"]*:[^"]*"/.test(given[0] ?? ""));
  if (several) left.push({ kind: "array", each: undefined, choice: false });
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
