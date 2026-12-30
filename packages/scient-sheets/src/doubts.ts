import { callsIn, type FormulaCall, type FormulaPart } from "./calls.ts";
import type { CellValue } from "./choices.ts";
import type { CellPoint } from "./refs.ts";
import { excelWouldConvert } from "./reading.ts";

/** What the cells an argument names hold. */
export interface ArgumentCells {
  /** Whether it also takes something from cells only known while calculating. Nothing is found in those. */
  unknown(arg: FormulaPart): boolean;
  count(arg: FormulaPart): number;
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
    "AVERAGEIF AVERAGEIFS CONVERT COUNTIF COUNTIFS HLOOKUP ISOWEEKNUM LOOKUP MATCH MAXIFS MINIFS NUMBERVALUE RANK " +
    "RANK.AVG RANK.EQ SEARCH SEARCHB SUMIF SUMIFS VALUE VLOOKUP XLOOKUP XMATCH"
  ).split(" "),
]);
/** What these give can hold a wildcard or a comparison that no cell or text shows. */
const makesText = /\b(?:FORMULATEXT|(?:UNI)?CHAR)\s*\(/i;
const anyChecked = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[...checked].join("|").replaceAll(".", "\\.")})\\s*\\(`,
  "iu",
);

/** Whether the engine can get another result than Excel for this formula, depending on the cells it uses. */
export const canDiffer = (formula: string): boolean => anyChecked.test(formula);

/**
 * Whether the engine is known to get another result than Excel here, compared with Excel itself. Such a result is
 * left to Excel: a wrong number would look like any other.
 */
export function differsFromExcel(
  formula: string,
  result: CellValue,
  cells: ArgumentCells,
): boolean {
  return callsIn(formula).some((call) => differs(call, result, cells));
}

function differs({ name, args }: FormulaCall, result: CellValue, cells: ArgumentCells): boolean {
  if (unknown.has(name)) return true;
  const [first, second, third] = args;
  if (!first) return false;
  const wild = () =>
    stringsIn(first.text).some((text) => /[*?~]/.test(text)) ||
    makesText.test(first.text) ||
    cells.has(first, "wildcard") ||
    cells.unknown(first);
  const empty = () =>
    cells.unknown(first) || cells.values(first).some(({ kind }) => kind === "empty");
  /** The engine finds a wildcard nowhere, and looks through all of a list that Excel searches by halves. */
  const search = (mode: FormulaPart | undefined, along: "column" | "row" | "longest") => {
    if (mode !== undefined && /^(?:0|FALSE(?:\(\))?|)$/i.test(mode.text)) return wild();
    if (mode !== undefined && !/^(?:-?1|TRUE(?:\(\))?)$/i.test(mode.text)) return true;
    return (
      second !== undefined &&
      (cells.unknown(second) || !cells.sorted(second, along, mode?.text === "-1"))
    );
  };
  switch (name) {
    case "MATCH":
      return search(third, "longest");
    case "VLOOKUP":
      return search(args[3], "column");
    case "HLOOKUP":
      return search(args[3], "row");
    case "LOOKUP":
      // Excel goes on past the end of a shorter list of results.
      return (
        (second !== undefined &&
          third !== undefined &&
          cells.count(second) !== cells.count(third)) ||
        search(undefined, "longest")
      );
    case "SEARCH":
    case "SEARCHB":
      return wild();
    case "XLOOKUP":
      return (
        empty() || !/^0?$/.test(args[4]?.text ?? "") || !/^(?:-?1)?$/.test(args[5]?.text ?? "")
      );
    case "XMATCH":
      return !/^(?:0|-?1)?$/.test(third?.text ?? "") || !/^(?:-?1)?$/.test(args[3]?.text ?? "");
    case "RANK":
    case "RANK.AVG":
    case "RANK.EQ":
      return second !== undefined && (cells.unknown(second) || cells.has(second, "error"));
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
    default: {
      // COUNTIF and COUNTIFS have only pairs of cells and criterion; the others start with the cells to work on.
      const pairs = name.startsWith("COUNT") ? args : args.slice(1);
      if (pairs !== args && takesError(first, pairs, cells)) return true;
      return pairs.some((range, index) => {
        const criterion = index % 2 === 0 ? pairs[index + 1] : undefined;
        return criterion !== undefined && criterionDiffers(range, criterion, cells);
      });
    }
  }
}

/** The engine leaves out an error in the cells worked on, where Excel gives that error. */
function takesError(
  worked: FormulaPart,
  pairs: readonly FormulaPart[],
  cells: ArgumentCells,
): boolean {
  if (cells.unknown(worked)) return true;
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
  if (cells.unknown(range) || cells.unknown(criterion) || makesText.test(criterion.text))
    return true;
  // Excel does not compare text with a number, even where the text is one.
  const comparesText = () => cells.has(range, "number as text");
  const written = stringsIn(criterion.text);
  if (written.length > 0 && !/^"(?:[^"]|"")*"$/.test(criterion.text))
    return /^(?:[<>]|=.)/.test(written[0] ?? "") && comparesText();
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

const stringsIn = (text: string): string[] =>
  (text.match(/"(?:[^"]|"")*"/g) ?? []).map((one) => one.slice(1, -1).replaceAll('""', '"'));
