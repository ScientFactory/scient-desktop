import { numberOf } from "./arithmetic.ts";
import { isLine, takesCells } from "./arrayMark.ts";
import { callsIn, type FormulaCall, type FormulaPart } from "./calls.ts";
import type { CellValue } from "./choices.ts";
import { isLost } from "./formulas.ts";
import type { CellPoint } from "./refs.ts";
import { excelWouldConvert } from "./reading.ts";

/** What is looked for among cells. `logical` is TRUE or FALSE, `empty text` what a formula such as ="" gives. */
export type FoundKind =
  | "error"
  | "number as text"
  | "wildcard"
  | "logical"
  | "logical as text"
  | "empty text";

/** What the cells an argument names hold. */
export interface ArgumentCells {
  /** Whether there can be more to it than its text and these cells show. */
  unsure(arg: FormulaPart): boolean;
  /** Whether it is one range and nothing else, so that places in it can be told. */
  exact(arg: FormulaPart): boolean;
  count(arg: FormulaPart): number;
  /** Whether all it names are single cells. */
  single(arg: FormulaPart): boolean;
  /** The rows and columns of its cells, when all it names more than one cell of have the same. */
  size(arg: FormulaPart): string | undefined;
  has(arg: FormulaPart, what: FoundKind): boolean;
  /** What hides rows of its cells, when any is hidden. */
  hidden(arg: FormulaPart): "filter" | "hand" | undefined;
  /** Where in the cells there is an error, counted from the first. `like` gives them another argument's size. */
  errors(arg: FormulaPart, like?: FormulaPart): readonly CellPoint[];
  at(arg: FormulaPart, place: CellPoint): CellValue;
  /** Each value, or nothing when these are many cells. */
  values(arg: FormulaPart): readonly CellValue[];
  /** Whether the first column, or the first row, is sorted as a search by halves needs it. */
  sorted(arg: FormulaPart, along: "column" | "row" | "longest", down: boolean): boolean;
}

/** The engine does not know these, or counts the days between two payments in its own way. */
const unknown = new Set(
  (
    "FILTERXML FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT REGEXEXTRACT " +
    "REGEXREPLACE REGEXTEST USDOLLAR " +
    "ACCRINT MDURATION ODDLPRICE ODDLYIELD PRICE VDB"
  ).split(" "),
);
/** It gives an error for some of what Excel works out. */
const failing = new Set(
  "CHISQ.TEST CHITEST GROWTH HYPGEOM.DIST HYPGEOMDIST LINEST LOGEST TREND".split(" "),
);
const checked = new Set([
  ...unknown,
  ...failing,
  ...(
    "AGGREGATE AVERAGEIF AVERAGEIFS CELL CHOOSE COLUMNS CONCAT CONVERT COUNTIF COUNTIFS DATEDIF DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP " +
    "DSUM DVAR DVARP FLOOR GCD HLOOKUP HOUR INT ISOWEEKNUM LCM LET LOOKUP MATCH MAXIFS MINIFS MINUTE NETWORKDAYS NETWORKDAYS.INTL NUMBERVALUE POWER RANK " +
    "RANK.AVG RANK.EQ ROUNDDOWN ROWS SEARCH SEARCHB SECOND SUBTOTAL SUMIF SUMIFS SUMPRODUCT TEXT TEXTAFTER TEXTBEFORE " +
    "TEXTJOIN TIME TRUNC VALUE VLOOKUP WORKDAY WORKDAY.INTL XLOOKUP XMATCH"
  ).split(" "),
]);
const word =
  /(?<![\p{L}\p{N}_.\\!$])[\p{L}_\\][\p{L}\p{N}_.\\]*(?![\p{L}\p{N}_.\\(![])|"(?:[^"]|"")*"/gu;
const names = (text: string): ReadonlySet<string> => new Set(text.split(" "));
/** Their result fills several cells, from the first argument on. */
const lists = names("FILTER SORT UNIQUE");
/** Given several cells they work with each. */
const each = names(
  "ABS COUNTIF DAY EXACT EXP INT ISBLANK ISERROR ISNUMBER ISTEXT LEFT LEN LN LOG10 LOWER MID MOD MONTH POWER RIGHT " +
    "ROUND ROUNDDOWN ROUNDUP SIGN SQRT TRIM UPPER WEEKDAY YEAR",
);
/** They make one number of any cells. */
const totals = names(
  "AVERAGE COUNT COUNTA MAX MEDIAN MIN PRODUCT STDEV STDEV.P STDEV.S SUM SUMPRODUCT VAR VAR.P VAR.S",
);
const matching = names("COUNTIF MATCH VLOOKUP");
/** Excel takes an argument left out for zero here: AVERAGE(4,) is 2. The engine goes without it. */
const countsOmitted = names(
  "AND AVEDEV AVERAGE AVERAGEA COUNT COUNTA DEVSQ FIXED MAX MAXA MEDIAN MIN MINA OR SKEW STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA VAR VAR.P " +
    "VAR.S VARP XOR",
);
/** What these give can hold a wildcard or a comparison that no cell or text shows. */
const makesText = /\b(?:FORMULATEXT|(?:UNI)?CHAR)\s*\(/i;
const anyChecked = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[...checked].join("|").replaceAll(".", "\\.")})\\s*\\(`,
  "iu",
);

/** Whether the engine can get another result than Excel for this formula, depending on the cells it uses. */
export const canDiffer = (formula: string): boolean =>
  anyChecked.test(formula) ||
  valuesAndTotals.test(formula) ||
  omitted.test(formula) ||
  root.test(formula);
const omitted = /[(,]\s*,|,\s*\)/;
/** Excel takes the odd root of a number below zero, as in A1^(1/3). */
const root = /\^(?!\s*[-+]?\d+(?![\d.%]))/;
/** The engine takes nothing from the values of a table without totals here. */
const valuesAndTotals = /\[#Data\]\s*,\s*\[#Totals\]/i;

/**
 * Whether the engine is known to get another result than Excel here, compared with Excel itself. Such a result is
 * left to Excel: a wrong number would look like any other.
 */
export function differsFromExcel(
  formula: string,
  result: CellValue,
  cells: ArgumentCells,
): boolean {
  return (
    valuesAndTotals.test(formula) ||
    (result.kind === "error" && result.value === "#NUM!" && root.test(formula)) ||
    callsIn(formula).some((call) => differs(call, result, cells, call.text === formula.trim()))
  );
}

/** `whole` tells that the formula is this call and nothing else, so that the result is its own. */
function differs(
  { name, args }: FormulaCall,
  result: CellValue,
  cells: ArgumentCells,
  whole: boolean,
): boolean {
  if (unknown.has(name)) return true;
  if (countsOmitted.has(name) && args.length > 1 && args.some(({ text }) => text === ""))
    return true;
  const [first, second, third] = args;
  if (!first || !checked.has(name)) return false;
  if (args.some((one, index) => isLost(one.text) && failsWithout(name, index + 1))) return false;
  const wild = () =>
    stringsIn(first.text).some((text) => /[*?~]/.test(text)) ||
    makesText.test(first.text) ||
    cells.has(first, "wildcard") ||
    cells.unsure(first);
  const failed = result.kind === "error";
  /** It does not take a number or a date written as text here. */
  const refuses = failed && result.value === "#VALUE!";
  /** One value worked out from numbers and single cells. */
  const number = (arg: FormulaPart | undefined) =>
    arg &&
    numberOf(arg.text, (text) => {
      const [value, ...more] = cells.values({ text, operator: false, calls: [] });
      if (more.length > 0) return undefined;
      return value?.kind === "empty" ? 0 : value?.kind === "number" ? value.value : undefined;
    });
  const texts = (arg: FormulaPart) => [
    ...stringsIn(arg.text),
    ...cells.values(arg).flatMap((one) => (one.kind === "text" ? one.value : [])),
  ];
  const empty = (arg: FormulaPart = first) => {
    const values = cells.values(arg);
    const unseen = values.length === 0 && cells.count(arg) > 0;
    return unseen || cells.unsure(arg) || values.some(({ kind }) => kind === "empty");
  };
  /** The engine finds a wildcard nowhere, and looks through all of a list that Excel searches by halves. */
  const search = (mode: FormulaPart | undefined, along: "column" | "row" | "longest") => {
    if (mode !== undefined && /^(?:0|FALSE(?:\(\))?|)$/i.test(mode.text)) return wild();
    if (mode !== undefined && !/^(?:-?1|TRUE(?:\(\))?)$/i.test(mode.text)) return true;
    return (
      second !== undefined &&
      !(cells.exact(second) && cells.sorted(second, along, mode?.text === "-1"))
    );
  };
  /** It looks only through cells, not through a list written out or made by another function. */
  const noList = () => failed && second !== undefined && !cells.exact(second);
  switch (name) {
    case "AGGREGATE":
      return (
        !args.slice(2, 3).every((one) => ofEach(one, cells)) ||
        // The engine counts hidden rows whatever is asked. Only the odd options leave them out.
        ((number(second) ?? 1) % 2 === 1 && args.slice(2).some((one) => cells.hidden(one)))
      );
    case "SUBTOTAL": {
      // Up to 11 it leaves out what a filter hides, from 101 on also what was hidden by hand.
      const byHand = (number(first) ?? 101) > 100;
      return args.slice(1).some((one) => {
        const hidden = cells.hidden(one);
        return hidden === "filter" || (byHand && hidden !== undefined);
      });
    }
    // It knows only some of what this can tell.
    case "CELL":
      return result.kind === "error";
    case "COLUMNS":
    case "ROWS":
      return (
        !cells.exact(first) && !(first.calls.length === 1 && lists.has(first.calls[0]?.name ?? ""))
      );
    case "CONCAT":
    case "TEXTJOIN":
      return args.some((one) => one.text.includes("{"));
    case "LET": {
      const known: string[] = [];
      return !args.every((one, index) => {
        const last = index === args.length - 1;
        if (index % 2 === 0 && !last) known.push(one.text.toLowerCase());
        // Those before it have one value each.
        const text = one.text.replace(word, (all) =>
          known.includes(all.toLowerCase()) ? "0" : all,
        );
        return index % 2 === 0 || last || oneValue({ ...one, text }, cells);
      });
    }
    case "SUMPRODUCT":
      // Excel wants one size of all, the engine repeats the smaller.
      return (
        !args.every((one) => ofEach(one, cells)) ||
        new Set(args.map((one) => cells.size(one))).size > 1
      );
    case "MATCH":
      return first.text.includes("{") || search(third, "longest");
    case "VLOOKUP":
      return first.text.includes("{") || noList() || search(args[3], "column");
    case "HLOOKUP":
      return first.text.includes("{") || noList() || search(args[3], "row");
    case "LOOKUP":
      // Excel goes on past the end of a shorter list of results.
      return (
        (second !== undefined &&
          third !== undefined &&
          !(cells.exact(third) && cells.count(second) === cells.count(third))) ||
        search(undefined, "longest")
      );
    case "SEARCH":
    case "SEARCHB":
      return wild();
    case "XLOOKUP":
      return (
        empty() ||
        (third !== undefined && !isLine(third.text)) ||
        !/^0?$/.test(args[4]?.text ?? "") ||
        !/^(?:-?1)?$/.test(args[5]?.text ?? "")
      );
    case "XMATCH":
      return (
        noList() ||
        !/^(?:0|-?1)?$/.test(third?.text ?? "") ||
        !/^(?:-?1)?$/.test(args[3]?.text ?? "")
      );
    case "RANK":
    case "RANK.AVG":
    case "RANK.EQ":
      return second !== undefined && !(cells.exact(second) && !cells.has(second, "error"));
    case "CONVERT":
      // It has the pica of a page for the one of print, six times as long.
      return failed || args.some((one) => texts(one).includes("pica"));
    case "NUMBERVALUE":
      return empty();
    case "ISOWEEKNUM":
    case "VALUE":
      return empty() || result.kind === "error";
    case "DATEDIF":
      return !failed && third !== undefined && !/^(?:[dmy]|ym|md)$/i.test(texts(third)[0] ?? "");
    case "CHOOSE":
      return failed && args.slice(1).some((one) => !cells.single(one));
    case "INT":
      return justBelow(number(first) ?? 0);
    case "ROUNDDOWN":
    case "TRUNC": {
      const [value, digits] = [number(first), second ? number(second) : 0];
      if (failed) return false;
      if (digits === undefined) return true;
      return value === undefined ? digits > 0 : justBelow(Math.abs(value) * 10 ** digits);
    }
    case "FLOOR": {
      const [value, step] = [number(first), number(second)];
      if (failed || (step === 0 && value === 0)) return false;
      if (step === undefined || step === 0) return true;
      return value === undefined ? !Number.isInteger(step) : justBelow(value / step);
    }
    case "GCD":
    case "NETWORKDAYS":
    case "NETWORKDAYS.INTL":
      return refuses;
    case "LCM":
      // An empty cell counts for nothing in Excel, for zero in the engine.
      return refuses || args.some((one) => one.text === "" || empty(one));
    case "POWER":
      // Excel takes the odd root of a number below zero.
      return (
        (failed && result.value === "#NUM!") ||
        (number(first) === 0 && !((number(second) ?? 0) > 0))
      );
    case "HOUR":
    case "MINUTE":
    case "SECOND":
      // It does not see the time in "2025-01-31 7:45".
      return texts(first).some((text) => /\d[-/.\s].*\d:\d/.test(text));
    case "TIME":
      return args.some((one) => {
        const value = number(one);
        return value !== undefined && (value < 0 || !Number.isInteger(value));
      });
    case "TEXT":
      if (result.kind !== "text") return false;
      return (
        // Excel gives no minus to what is rounded to zero.
        /-(?=[.,]*0)[0.,]+(?![\d.,]*[1-9])/.test(result.value) ||
        texts(first).some((text) => text === result.value && excelWouldConvert(text))
      );
    case "TEXTAFTER":
    case "TEXTBEFORE":
      return args.length > 4 || (second?.text.includes("{") ?? false);
    case "WORKDAY":
    case "WORKDAY.INTL": {
      if (failed) return refuses;
      if (name === "WORKDAY.INTL" && (third?.text ?? "") !== "") return true;
      // From a day off it counts whole weeks to a day off.
      const [from, days] = [number(first), number(second)];
      if (days !== undefined && !Number.isInteger(days)) return true;
      if (from !== undefined) return isWeekend(from);
      return !(whole && result.kind === "number" && !isWeekend(result.value));
    }
    case "SUMIF":
    case "AVERAGEIF": {
      if (!second) return false;
      // An error among the cells compared meets a criterion only when that is for anything but something.
      const safe = third === undefined && /^(?:"(?!<>)|[-\d])/.test(second.text);
      if (!safe && takesError(third ?? first, [first, second], cells)) return true;
      return criterionDiffers(first, second, cells);
    }
    case "AVERAGEIFS":
    case "COUNTIF":
    case "COUNTIFS":
    case "MAXIFS":
    case "MINIFS":
    case "SUMIFS": {
      // COUNTIF and COUNTIFS have only pairs of cells and criterion; the others start with the cells to work on.
      const pairs = name.startsWith("COUNT") ? args : args.slice(1);
      if (pairs !== args && takesError(first, pairs, cells)) return true;
      return pairs.some((range, index) => {
        const criterion = index % 2 === 0 ? pairs[index + 1] : undefined;
        return criterion !== undefined && criterionDiffers(range, criterion, cells);
      });
    }
    // Those over a database, with their criteria in cells.
    default:
      if (failing.has(name)) return failed;
      return third === undefined || cells.unsure(first) || criteriaDiffer(first, third, cells);
  }
}

/** Whether it is a whole number but for the last of its digits: Excel takes it for that, the engine for less. */
function justBelow(value: number): boolean {
  const missing = Math.ceil(value) - value;
  return missing > 0 && missing < 1e-12 * Math.max(1, Math.abs(value));
}

const isWeekend = (day: number): boolean => Math.floor(day) % 7 < 2;

/** Whether both give an error once the cells in this argument were deleted, whatever is in the others. */
const failsWithout = (name: string, place: number): boolean =>
  /IFS?$/.test(name) ? takesCells(name, place) : !/^(?:AGGREGATE|LET)$/.test(name) && place < 4;

/** Whether it is worked out with each of its cells, so that it has a value for each. */
function ofEach(arg: FormulaPart, cells: ArgumentCells): boolean {
  const left = withoutTotals(arg, cells);
  return (
    cells.size(left) !== undefined &&
    !cells.unsure(left) &&
    !/[{&]/.test(left.text) &&
    left.calls.every(({ name }) => each.has(name))
  );
}

/** Whether it has one value and not several. */
function oneValue(arg: FormulaPart, cells: ArgumentCells): boolean {
  const left = withoutTotals(arg, cells);
  return cells.single(left) && !cells.unsure(left) && !left.text.includes("{");
}

/** An argument with a number in place of the functions in it that make one value of several. */
function withoutTotals(arg: FormulaPart, cells: ArgumentCells): FormulaPart {
  let { text } = arg;
  // The outer ones first: with them go those inside.
  for (const { name, args, text: call } of callsIn(text).toReversed()) {
    const asked = name === "COUNTIF" ? args.slice(1) : args.slice(0, 1);
    if (totals.has(name) || (matching.has(name) && asked.every((one) => oneValue(one, cells))))
      text = text.replace(call, "0");
  }
  return { ...arg, text, calls: callsIn(text) };
}

/** The engine leaves out an error in the cells worked on, where Excel gives that error. */
function takesError(
  worked: FormulaPart,
  pairs: readonly FormulaPart[],
  cells: ArgumentCells,
): boolean {
  if (![worked, ...pairs.filter((_, index) => index % 2 === 0)].every((one) => cells.exact(one)))
    return true;
  return cells
    .errors(worked, pairs[0])
    .some(
      (place) =>
        !pairs.some(
          (range, index) =>
            index % 2 === 0 &&
            surelyOther(cells.at(range, place), criterionOf(pairs[index + 1], cells)),
        ),
    );
}

/** What a criterion stands for, when it is one value written out or in one cell. */
function criterionOf(
  criterion: FormulaPart | undefined,
  cells: ArgumentCells,
): string | number | undefined {
  if (!criterion) return undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(criterion.text)) return Number(criterion.text);
  const written = /^"((?:[^"]|"")*)"$/.exec(criterion.text)?.[1]?.replaceAll('""', '"');
  const [value, ...more] =
    written === undefined && criterion.calls.length === 0 && !criterion.operator
      ? cells.values(criterion)
      : [];
  if (more.length > 0) return undefined;
  const found =
    written ?? (value?.kind === "text" || value?.kind === "number" ? value.value : undefined);
  return typeof found === "string" && /^[<>=]|[*?~]|^$/.test(found) ? undefined : found;
}

function surelyOther(value: CellValue, wanted: string | number | undefined): boolean {
  if (wanted === undefined || value.kind === "bool" || value.kind === "formula") return false;
  if (value.kind === "empty" || value.kind === "error") return true;
  const both = [value.value, wanted].map((one) => String(one).trim().toLowerCase());
  const [here = NaN, there = NaN] = both.map((one) => (one === "" ? NaN : Number(one)));
  if (Number.isFinite(here) && Number.isFinite(there)) return here !== there;
  // "50%" or "1/2" can still be the number asked for.
  const readable = both.some((one) => !Number.isFinite(Number(one)) && excelWouldConvert(one));
  return !readable && both[0] !== both[1];
}

function criterionDiffers(
  range: FormulaPart,
  criterion: FormulaPart,
  cells: ArgumentCells,
): boolean {
  if (cells.unsure(range) || cells.unsure(criterion)) return true;
  // Excel does not compare text with a number, even where the text is one.
  const comparesText = () => cells.has(range, "number as text");
  // To Excel TRUE is neither 1 nor the text "TRUE". The engine finds them alike.
  const logicals = () => cells.has(range, "logical") || cells.has(range, "logical as text");
  const written = stringsIn(criterion.text);
  if (criterion.operator || criterion.calls.length > 0) {
    // Put together while calculating, as ">"&A1 is. Only a number after a sign is sure to be read as in Excel.
    if (comparesText() || logicals() || cells.has(criterion, "error")) return true;
    if (!callsIn(criterion.text).every(({ name }) => givesNumber.has(name))) return true;
    const texts = cells.values(criterion).flatMap((one) => (one.kind === "text" ? one.value : []));
    return [...written, ...texts].some((text) => /[\d#]/.test(text));
  }
  if (/^[\d.]+$/.test(criterion.text)) return logicals();
  if (/^(?:TRUE|FALSE)$/i.test(criterion.text)) return cells.has(range, "logical as text");
  const values = written.map((value): CellValue => ({ kind: "text", value }));
  return [...values, ...(values.length === 0 ? cells.values(criterion) : [])].some((value) => {
    if (value.kind === "error") return true;
    if (value.kind === "bool") return cells.has(range, "logical as text");
    if (value.kind !== "text") return logicals();
    if (value.value === "") return cells.has(range, "empty text");
    const [, sign = "", rest = ""] = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(value.value) ?? [];
    if (rest.startsWith("#")) return true;
    // An empty cell is not less, equal or more than nothing.
    if (rest === "") return /^[<>]=?$/.test(sign);
    if (/^(?:TRUE|FALSE)$/i.test(rest.trim()))
      return cells.has(range, "logical as text") || /^[<>]=?$/.test(sign);
    if (/^[-+]?\d+(?:\.\d*)?(?:E[-+]?\d+)?$/i.test(rest.trim()))
      return logicals() || (sign !== "" && sign !== "=" && comparesText());
    // The engine does not see the date in ">=2025-01-31" or the number in ">1,000".
    return /\d/.test(rest) && excelWouldConvert(rest);
  });
}

function criteriaDiffer(database: FormulaPart, criteria: FormulaPart, cells: ArgumentCells) {
  if (!cells.exact(criteria)) return true;
  if ([database, criteria].some((one) => cells.has(one, "number as text"))) return true;
  const values = cells.values(criteria);
  return (
    values.length === 0 ||
    values.some(
      (one) =>
        one.kind === "error" ||
        one.kind === "bool" ||
        (one.kind === "text" && /^\s*[<>=]|[*?~]/.test(one.value)),
    )
  );
}

const givesNumber = new Set(
  (
    "ABS AVERAGE COLUMN COUNT COUNTA DATE DAY EDATE EOMONTH INT LARGE MAX MEDIAN MIN MONTH NOW PERCENTILE PERCENTILE.EXC " +
    "PERCENTILE.INC QUARTILE QUARTILE.EXC QUARTILE.INC ROUND ROUNDDOWN ROUNDUP ROW SMALL STDEV STDEV.P STDEV.S SUM TODAY " +
    "VAR VAR.P VAR.S WEEKDAY YEAR"
  ).split(" "),
);

const stringsIn = (text: string): string[] =>
  (text.match(/"(?:[^"]|"")*"/g) ?? []).map((one) => one.slice(1, -1).replaceAll('""', '"'));
