import { callsIn } from "./calls.ts";
import { type CellBox, columnName, lastCol, lastRow, parseBox } from "./refs.ts";

// Functions whose result fills several cells, and those that take whole ranges into account themselves.
const spilling = new Set(
  (
    "SEQUENCE UNIQUE SORT SORTBY FILTER RANDARRAY TRANSPOSE VSTACK HSTACK TOCOL TOROW WRAPROWS WRAPCOLS TAKE DROP " +
    "CHOOSECOLS CHOOSEROWS EXPAND TEXTSPLIT MMULT MINVERSE MUNIT FREQUENCY LINEST LOGEST TREND GROWTH MODE.MULT " +
    "BYROW BYCOL MAP SCAN MAKEARRAY"
  ).split(" "),
);
const arrayAware = new Set(["SUMPRODUCT", "MMULT", "LOOKUP", "AGGREGATE"]);

type Token =
  | { readonly kind: "open"; readonly name: string }
  | { readonly kind: "close" | "comma" | "operator" | "range" | "other" };

const lexer =
  /"(?:[^"]|"")*"|\{[^}]*\}|((?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.])|([\p{L}_][\p{L}\p{N}_.]*)?\(|\)|,|<=|>=|<>|[-+*/^&=<>]|[^\s]/giu;

/**
 * Whether Excel would need this formula marked as an array for it to give what the engine shows. The engine cannot
 * write that mark yet, and without it Excel quietly works out a single cell instead.
 */
export function needsArrayMark(formula: string): boolean {
  const tokens = [...formula.matchAll(lexer)].map((match): Token => {
    const [all, , range, name] = match;
    if (range) return { kind: "range" };
    if (all.endsWith("(") && !all.startsWith('"'))
      return { kind: "open", name: (name ?? "").toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, "") };
    if (all === ")") return { kind: "close" };
    if (all === ",") return { kind: "comma" };
    return { kind: /^(?:[-+*/^&=<>]|<=|>=|<>)$/.test(all) ? "operator" : "other" };
  });
  const [first] = tokens;
  if (first?.kind === "open" && spilling.has(first.name)) return true;
  const inside: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "open") inside.push(token.name);
    else if (token.kind === "close") inside.pop();
    else if (token.kind === "range") {
      if (inside.some((name) => arrayAware.has(name))) continue;
      const around = [tokens[index - 1], tokens[index + 1]];
      if (inside.length === 0 || around.some((one) => one?.kind === "operator")) return true;
    }
  }
  return false;
}

/** Results that change without any edit. */
const timed = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|CELL|INFO)\s*\(/i;
/** The cells these read are worked out while calculating. ROW(INDIRECT("1:9")) only counts, and reads none. */
const computed = /\bOFFSET\s*\(|(?<!\bROWS?\s*\(\s*)\bINDIRECT\s*\(/i;
const reference =
  /(?:(?:'((?:[^']|'')+)'|((?:\[\d+\])?[\p{L}\p{N}_.]+))!)?(?<![\p{L}\p{N}_.$])(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.!])/giu;

/** The same cells of several sheets, as in Jan:Mar!A1. */
const run =
  /(?<![\p{L}\p{N}_.$!])(?:'((?:[^':]|'')+):((?:[^':]|'')+)'|([\p{L}\p{N}_.]+):([\p{L}\p{N}_.]+))!(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.!])/giu;

export interface UsedCells {
  /** The sheet named in the formula, or nothing for the formula's own. */
  readonly sheet: string | undefined;
  /** The last of a run of sheets that starts with that one. The engine does not work these out again. */
  readonly last?: string | undefined;
  readonly box: CellBox;
}

export interface FormulaUses {
  readonly cells: readonly UsedCells[];
  /** It also takes something from cells its text does not name. */
  readonly unknown: boolean;
  /** Its result also depends on the time, chance or the computer. */
  readonly timed: boolean;
  /** `cells` has more than it takes, as for the row of a table the formula is in. */
  readonly loose: boolean;
  /** What the names in it stand for, where that is more than cells or a number. */
  readonly definitions: readonly string[];
  /** The engine does not see all it takes, and can work it out before those cells have their new results. */
  readonly late: boolean;
}

interface Shift {
  readonly rows: number;
  readonly columns: number;
}

/** What a defined name or a table stands for, as a formula. `part` is what stands in brackets after a table. */
export type NameLookup = (name: string, part?: string) => string | undefined;

/** What stands in a table's brackets for the values of one column. */
export const oneColumn = /^[^[\]#@',:]+$/;

/** INDIRECT of cells written out, or any text. */
const written =
  /(?<!\bROWS?\s*\(\s*)\bINDIRECT\s*\(\s*"([^"]*)"\s*(?:,\s*(?:TRUE|1)\s*)?\)|"(?:[^"]|"")*"/gi;

/** The cells a formula takes its result from. `moved` shifts what a shared formula's first cell says to another. */
export function formulaUses(
  formula: string,
  moved: Shift = { rows: 0, columns: 0 },
  names: NameLookup = () => undefined,
  depth = 0,
): FormulaUses {
  const cells: UsedCells[] = [];
  const definitions: string[] = [];
  let loose = false;
  let late = /\bINDIRECT\s*\(/i.test(formula);
  const code = formula
    .replace(written, (all, text?: string) => {
      if (text === undefined) return '""';
      const inside = depth < 4 ? formulaUses(text, undefined, names, depth + 1) : undefined;
      if (inside?.cells.length !== 1 || inside.unknown) return 'INDIRECT("")';
      cells.push(...inside.cells);
      return " ";
    })
    .replace(run, (all, a?: string, b?: string, first?: string, last?: string, range = "") => {
      const box = parseBox(shiftRange(range, moved));
      if (!box) return all;
      const [sheet, end] = [a ?? first, b ?? last].map((name) => name?.replaceAll("''", "'"));
      cells.push({ sheet, last: end, box });
      return " ";
    });
  for (const [, quoted, bare, range = ""] of code.matchAll(reference)) {
    const box = parseBox(shiftRange(range, moved));
    if (box) cells.push({ sheet: quoted?.replaceAll("''", "'") ?? bare, box });
  }
  let unknown = computed.test(code);
  let changes = timed.test(code);
  const rest = code
    .replace(reference, " ")
    .replace(/[\p{L}_][\p{L}\p{N}_.]*\s*\(/gu, " ")
    .replace(
      /\b(?:TRUE|FALSE)\b|\b\d+(?:\.\d+)?E[+-]?\d+\b|#(?:N\/A|GETTING_DATA|[A-Z/0]+[!?])/gi,
      " ",
    )
    // A name, or a table with the part asked for.
    .replace(
      /([\p{L}_\\][\p{L}\p{N}_.\\]*)(?:\[((?:[^[\]]|\[[^\]]*\])*)\])?/gu,
      (all, name: string, part?: string) => {
        const stands = depth < 4 ? names(name, part) : undefined;
        if (stands === undefined) return all;
        if (part !== undefined && !oneColumn.test(part)) loose = true;
        if (stands.replace(reference, "").trim() !== "" && !/^-?\d+(?:\.\d+)?$/.test(stands))
          definitions.push(stands);
        const inside = formulaUses(stands, undefined, names, depth + 1);
        cells.push(...inside.cells);
        definitions.push(...inside.definitions);
        unknown ||= inside.unknown;
        changes ||= inside.timed;
        loose ||= inside.loose;
        late ||= inside.late;
        return " ";
      },
    );
  if (/\b(?:SUMIF|AVERAGEIF)\s*\(/i.test(code))
    for (const { name, args } of callsIn(formula)) {
      const [compared, , worked] = args;
      if (!/^(?:SUMIF|AVERAGEIF)$/.test(name) || !compared || !worked) continue;
      const [like, own] = [compared, worked].map(({ text, calls, operator }) => {
        const uses = formulaUses(text, moved, names, depth + 1);
        const plain = !operator && !uses.unknown && calls.every((one) => one.name === "INDIRECT");
        return plain && uses.cells.length === 1 ? uses.cells[0] : undefined;
      });
      // Excel takes only the first cell from the third argument, and the size from the first.
      const box = like && own && atLeast(own.box, like.box);
      if (box) cells.push({ ...own, box });
      else unknown = true;
      if (!box || box.bottom !== own.box.bottom || box.right !== own.box.right) late = true;
    }
  // Of Sheet1!A1:Sheet1!B9 or A1:INDEX(A:A,9) only the ends are seen.
  unknown ||= /[\p{L}_[:]/u.test(rest);
  return { cells, unknown, timed: changes, loose, definitions, late: late || unknown };
}

/** The box, made as tall and as wide as the other if it is smaller. */
function atLeast({ top, left, bottom, right }: CellBox, like: CellBox): CellBox {
  return {
    top,
    left,
    bottom: Math.min(lastRow, Math.max(bottom, top + like.bottom - like.top)),
    right: Math.min(lastCol, Math.max(right, left + like.right - like.left)),
  };
}

export const spansSheets = ({ cells }: FormulaUses): boolean =>
  cells.some(({ last }) => last !== undefined);

/** A shared formula's text as it reads in another of its cells. */
export function shiftFormula(formula: string, moved: Shift): string {
  return formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            reference,
            (all: string, _quoted: unknown, _bare: unknown, range: string) =>
              all.slice(0, all.length - range.length) + shiftRange(range, moved),
          ),
    )
    .join("");
}

function shiftRange(range: string, { rows, columns }: Shift): string {
  if (rows === 0 && columns === 0) return range;
  return range
    .split(":")
    .map((point) =>
      point.replace(
        /^(\$?)([A-Z]*)(\$?)(\d*)$/i,
        (_, fixedColumn: string, column: string, fixedRow: string, row: string) => {
          // In $5 the mark stands before the row, though it is read as the column's.
          const rowFixed = fixedRow !== "" || (column === "" && fixedColumn !== "");
          const col = column === "" ? undefined : parseBox(`${column}1:${column}1`)?.left;
          const movedColumn =
            col === undefined || fixedColumn !== "" ? column : columnName(col + columns);
          const movedRow = row === "" || rowFixed ? row : String(Number(row) + rows);
          return `${fixedColumn}${movedColumn}${fixedRow}${movedRow}`;
        },
      ),
    )
    .join(":");
}
