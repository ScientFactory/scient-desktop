import { numberOf } from "./arithmetic.ts";
import { isLine, takesCells } from "./arrayMark.ts";
import { callsIn, type FormulaCall, type FormulaPart, powersIn } from "./calls.ts";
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
  /** What hides rows of its cells, when any is hidden or can be. */
  hidden(arg: FormulaPart): "filter" | "hand" | undefined;
  /** What the engine makes of a part of the formula by itself, or nothing when that cannot be told. */
  result(text: string): CellValue | undefined;
  /** Whether the workbook counts its days from 1904. */
  readonly date1904: boolean;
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
/** A power that is not simply a whole number, as in A1^(1/3) or A1^0. */
const root = /\^(?!\s*\+?[1-9]\d*(?![\d.%E]))/i;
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
    [...callsIn(formula), ...(root.test(formula) ? powersIn(formula) : [])].some((call) =>
      differs(call, () => (call.text === formula.trim() ? result : cells.result(call.text)), cells),
    )
  );
}

/** `result` gives what the call itself came to, or nothing when that cannot be told. */
function differs(
  { name, args }: FormulaCall,
  result: () => CellValue | undefined,
  cells: ArgumentCells,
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
  /** Whether the engine gives an error, or can. A `code` tells that only this error is meant. */
  const failed = (code?: string) => {
    const own = result();
    return own === undefined || (own.kind === "error" && (code ?? own.value) === own.value);
  };
  /** One value: written out, in a cell, or worked out by the engine. */
  const valueOf = (arg: FormulaPart): CellValue | undefined => {
    const [written, ...others] = stringsIn(arg.text);
    if (written !== undefined && others.length === 0 && /^"(?:[^"]|"")*"$/.test(arg.text))
      return { kind: "text", value: written };
    const [cell] = cells.exact(arg) && cells.single(arg) ? cells.values(arg) : [];
    return cell ?? cells.result(arg.text);
  };
  /** Not a number when Excel cannot take it for one either, and nothing when that cannot be told. */
  const numberIn = (arg: FormulaPart): number | undefined => {
    if (arg.text === "") return 0;
    const simple = numberOf(arg.text, (text) => {
      const [value, ...more] = cells.values({ text, operator: false, calls: [] });
      if (more.length > 0) return undefined;
      return value?.kind === "empty" ? 0 : value?.kind === "number" ? value.value : undefined;
    });
    if (simple !== undefined) return simple;
    let value = valueOf(arg);
    // A date or a number in a text counts as one.
    if (value?.kind === "text") value = cells.result(`(${arg.text})+0`);
    if (value === undefined) return undefined;
    if (value.kind === "empty") return 0;
    return value.kind === "number" || value.kind === "bool" ? Number(value.value) : NaN;
  };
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
  const noList = () => second !== undefined && !cells.exact(second) && failed();
  switch (name) {
    case "AGGREGATE":
      return (
        !args.slice(2, 3).every((one) => ofEach(one, cells)) ||
        // The engine counts hidden rows whatever is asked. Only the odd options leave them out.
        (args.slice(2).some((one) => cells.hidden(one)) &&
          second !== undefined &&
          (numberIn(second) ?? 1) % 2 !== 0)
      );
    case "SUBTOTAL": {
      const hidden = new Set(args.slice(1).map((one) => cells.hidden(one)));
      // Up to 11 it leaves out what a filter hides, from 101 on also what was hidden by hand.
      return hidden.has("filter") || (hidden.has("hand") && !((numberIn(first) ?? 101) < 100));
    }
    // It knows only some of what this can tell.
    case "CELL":
      return failed();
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
      return (
        failed() ||
        args.slice(1).some((one) => {
          const unit = valueOf(one);
          return unit === undefined || (unit.kind === "text" && unit.value === "pica");
        })
      );
    case "NUMBERVALUE":
      return empty();
    case "ISOWEEKNUM":
    case "VALUE":
      return empty() || failed();
    case "DATEDIF": {
      const unit = third && valueOf(third);
      return third !== undefined && (!unit || (unit.kind === "text" && /^yd$/i.test(unit.value)));
    }
    case "CHOOSE":
      return args.slice(1).some((one) => !cells.single(one)) && failed();
    case "INT":
      return justBelow(numberIn(first));
    case "ROUNDDOWN":
    case "TRUNC": {
      const [value, digits] = [numberIn(first), second ? numberIn(second) : 0];
      if (value === undefined || digits === undefined) return true;
      return justBelow(Math.abs(value) * 10 ** Math.trunc(digits));
    }
    case "FLOOR": {
      const [value, step] = [numberIn(first), second && numberIn(second)];
      if (value === undefined || step === undefined) return true;
      if (Number.isNaN(value + step)) return !failed();
      return step === 0 ? Math.abs(value) > 0 : justBelow(value / step);
    }
    // It does not take a number or a date written as text here.
    case "GCD":
    case "NETWORKDAYS":
    case "NETWORKDAYS.INTL":
      return failed("#VALUE!");
    case "LCM":
      // An empty cell counts for nothing in Excel, for zero in the engine.
      return args.some((one) => one.text === "" || empty(one)) || failed("#VALUE!");
    case "POWER": {
      if (second && /^\+?[1-9]\d*$/.test(second.text)) return false;
      const [base, power] = [numberIn(first), second ? numberIn(second) : 0];
      if (base === undefined || power === undefined) return true;
      // Excel gives an error for 0^0, and takes the odd root of a number below zero.
      const root = Math.round(1 / power);
      const odd = !Number.isInteger(power) && Math.abs(root % 2) === 1;
      return (base === 0 && power <= 0) || (base < 0 && odd && Math.abs(1 / power - root) < 1e-9);
    }
    case "HOUR":
    case "MINUTE":
    case "SECOND": {
      const value = valueOf(first);
      if (value?.kind !== "text") return value === undefined;
      // It does not see the time in "2025-01-31 7:45".
      const text = value.value.slice(0, 60);
      return /\d:\d/.test(text) && /\d[-/]\d|\d\s+\d/.test(text);
    }
    case "TIME":
      return args.some((one) => {
        const value = numberIn(one);
        return value === undefined || value < 0 || value % 1 > 0;
      });
    case "TEXT": {
      const own = result();
      if (own?.kind !== "text") return own === undefined;
      // Excel gives no minus to what is rounded to zero.
      if (/-(?=[.,]*0)[0.,]+(?![\d.,]*[1-9])/.test(own.value)) return true;
      if (!excelWouldConvert(own.value)) return false;
      const given = valueOf(first);
      return given === undefined || (given.kind === "text" && given.value === own.value);
    }
    case "TEXTAFTER":
    case "TEXTBEFORE":
      return args.length > 4 || (second?.text.includes("{") ?? false);
    case "WORKDAY":
    case "WORKDAY.INTL": {
      if (name === "WORKDAY.INTL" && third && third.text !== "" && numberIn(third) !== 1)
        return true;
      const [from, days] = [numberIn(first), second && numberIn(second)];
      if (from === undefined || days === undefined || days % 1 !== 0) return true;
      // From a day off it counts whole weeks to a day off. Day 0 is a Saturday, or in 1904 a Friday.
      const off = Math.floor(from + (cells.date1904 ? 6 : 0)) % 7 < 2;
      return (off && days !== 0 && days % 5 === 0) || failed("#VALUE!");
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
      if (failing.has(name)) return failed();
      return third === undefined || cells.unsure(first) || criteriaDiffer(first, third, cells);
  }
}

/**
 * Whether it is a whole number but for the last of its digits: Excel takes it for that, the engine for less. Also when
 * the number is not known.
 */
function justBelow(value: number | undefined): boolean {
  if (value === undefined) return true;
  const missing = Math.ceil(value) - value;
  return missing > 0 && missing < 1e-12 * Math.max(1, Math.abs(value));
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
  // To Excel TRUE is neither 1 nor the text "TRUE". The engine finds them alike.
  const logicals = () => cells.has(range, "logical") || cells.has(range, "logical as text");
  const written = stringsIn(criterion.text);
  if (criterion.operator || criterion.calls.length > 0) {
    // Put together while calculating, as ">"&A1 is. Only a number after a sign is sure to be read as in Excel.
    if (comparesText() || logicals() || cells.has(criterion, "error")) return true;
    if (!callsIn(criterion.text).every(({ name }) => givesNumber.has(name))) return true;
    const texts = cells.values(criterion).flatMap((one) => (one.kind === "text" ? one.value : []));
    if ([...written, ...texts].some((text) => /[\d#]/.test(text))) return true;
  }
  const simple = criterion.operator || criterion.calls.length > 0 ? [] : cells.values(criterion);
  const literal = /^"(?:[^"]|"")*"$/.test(criterion.text)
    ? written.map((value): CellValue => ({ kind: "text", value }))
    : simple;
  // A number, or a list of values in braces.
  const listed = /^(?:\d+(?:\.\d+)?|\{[^{}]*\})$/.test(criterion.text)
    ? (criterion.text.match(/"(?:[^"]|"")*"|[^{},;\s]+/g) ?? []).map((one): CellValue => {
        if (one.startsWith('"'))
          return { kind: "text", value: one.slice(1, -1).replaceAll('""', '"') };
        if (/^(?:TRUE|FALSE)$/i.test(one)) return { kind: "bool", value: /^t/i.test(one) };
        const value = Number(one);
        return Number.isNaN(value) ? { kind: "error", value: one } : { kind: "number", value };
      })
    : literal;
  const values = listed.length > 0 ? listed : [cells.result(criterion.text)];
  return values.some((value) => {
    if (value === undefined || value.kind === "error") return true;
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
