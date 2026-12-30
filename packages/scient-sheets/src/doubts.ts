import { isLine, takesCells } from "./arrayMark.ts";
import { callsIn, type FormulaCall, type FormulaPart } from "./calls.ts";
import type { CellValue } from "./choices.ts";
import { isLost } from "./formulas.ts";
import type { CellPoint } from "./refs.ts";
import { excelWouldConvert } from "./reading.ts";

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
  has(arg: FormulaPart, what: "error" | "number as text" | "wildcard"): boolean;
  /** Where in the cells there is an error, counted from the first. `like` gives them another argument's size. */
  errors(arg: FormulaPart, like?: FormulaPart): readonly CellPoint[];
  at(arg: FormulaPart, place: CellPoint): CellValue;
  /** Each value, or nothing when these are many cells. */
  values(arg: FormulaPart): readonly CellValue[];
  /** Whether the first column, or the first row, is sorted as a search by halves needs it. */
  sorted(arg: FormulaPart, along: "column" | "row" | "longest", down: boolean): boolean;
}

/** The engine does not know these. */
const unknown = new Set(
  (
    "FILTERXML FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT REGEXEXTRACT " +
    "REGEXREPLACE REGEXTEST USDOLLAR"
  ).split(" "),
);
const checked = new Set([
  ...unknown,
  ...(
    "AGGREGATE AVERAGEIF AVERAGEIFS CELL COLUMNS CONCAT CONVERT COUNTIF COUNTIFS DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP " +
    "DSUM DVAR DVARP HLOOKUP ISOWEEKNUM LET LOOKUP MATCH MAXIFS MINIFS NUMBERVALUE RANK " +
    "RANK.AVG RANK.EQ ROWS SEARCH SEARCHB SUMIF SUMIFS SUMPRODUCT TEXTJOIN VALUE VLOOKUP XLOOKUP XMATCH"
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
/** What these give can hold a wildcard or a comparison that no cell or text shows. */
const makesText = /\b(?:FORMULATEXT|(?:UNI)?CHAR)\s*\(/i;
const anyChecked = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[...checked].join("|").replaceAll(".", "\\.")})\\s*\\(`,
  "iu",
);

/** Whether the engine can get another result than Excel for this formula, depending on the cells it uses. */
export const canDiffer = (formula: string): boolean =>
  anyChecked.test(formula) || valuesAndTotals.test(formula);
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
    valuesAndTotals.test(formula) || callsIn(formula).some((call) => differs(call, result, cells))
  );
}

function differs({ name, args }: FormulaCall, result: CellValue, cells: ArgumentCells): boolean {
  if (unknown.has(name)) return true;
  const [first, second, third] = args;
  if (!first || !checked.has(name)) return false;
  if (args.some((one, index) => isLost(one.text) && failsWithout(name, index + 1))) return false;
  const wild = () =>
    stringsIn(first.text).some((text) => /[*?~]/.test(text)) ||
    makesText.test(first.text) ||
    cells.has(first, "wildcard") ||
    cells.unsure(first);
  const empty = () => {
    const values = cells.values(first);
    const unseen = values.length === 0 && cells.count(first) > 0;
    return unseen || cells.unsure(first) || values.some(({ kind }) => kind === "empty");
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
  switch (name) {
    case "AGGREGATE":
      return !args.slice(2, 3).every((one) => ofEach(one, cells));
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
      return first.text.includes("{") || search(args[3], "column");
    case "HLOOKUP":
      return first.text.includes("{") || search(args[3], "row");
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
      return !/^(?:0|-?1)?$/.test(third?.text ?? "") || !/^(?:-?1)?$/.test(args[3]?.text ?? "");
    case "RANK":
    case "RANK.AVG":
    case "RANK.EQ":
      return second !== undefined && !(cells.exact(second) && !cells.has(second, "error"));
    case "CONVERT":
      return result.kind === "error";
    case "NUMBERVALUE":
      return empty();
    case "ISOWEEKNUM":
    case "VALUE":
      return empty() || result.kind === "error";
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
      return third === undefined || cells.unsure(first) || criteriaDiffer(first, third, cells);
  }
}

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
  const written = stringsIn(criterion.text);
  if (criterion.operator || criterion.calls.length > 0) {
    // Put together while calculating, as ">"&A1 is. Only a number after a sign is sure to be read as in Excel.
    if (comparesText() || cells.has(criterion, "error")) return true;
    if (!callsIn(criterion.text).every(({ name }) => givesNumber.has(name))) return true;
    const texts = cells.values(criterion).flatMap((one) => (one.kind === "text" ? one.value : []));
    return [...written, ...texts].some((text) => /[\d#]/.test(text));
  }
  const values = written.map((value): CellValue => ({ kind: "text", value }));
  return [...values, ...(values.length === 0 ? cells.values(criterion) : [])].some((value) => {
    if (value.kind === "error") return true;
    if (value.kind !== "text") return false;
    const [, sign = "", rest = ""] = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(value.value) ?? [];
    if (rest.startsWith("#")) return true;
    if (/^[-+]?\d+(?:\.\d*)?(?:E[-+]?\d+)?$/i.test(rest.trim()))
      return sign !== "" && sign !== "=" && comparesText();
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
