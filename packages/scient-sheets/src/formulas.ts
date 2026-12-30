import { readsName } from "./arrayMark.ts";
import { boundNames, callsIn } from "./calls.ts";
import { type CellBox, columnName, lastCol, lastRow, parseBox } from "./refs.ts";

/** Results that change without any edit. */
const timed = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|CELL|INFO)\s*\(/i;
/** Results that are another one each time they are worked out. */
const chance = /\b(?:NOW|RAND|RANDBETWEEN|RANDARRAY)\s*\(/i;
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
  /** It is another one each time it is worked out. */
  readonly chance: boolean;
  /** `cells` has more than it takes, as for the row of a table the formula is in. */
  readonly loose: boolean;
  /** What the names in it stand for, where that is more than cells or a number. */
  readonly definitions: readonly string[];
  /** The engine reads a name in it otherwise than Excel. */
  readonly misread: boolean;
  /** The engine does not see all it takes, and can work it out before those cells have their new results. */
  readonly late: boolean;
}

export interface Shift {
  readonly rows: number;
  readonly columns: number;
}

/** What a defined name or a table stands for, as a formula. `part` is what stands in brackets after a table. */
export type NameLookup = (name: string, part?: string) => string | undefined;

/** A formula's names without those it gives to values of its own. */
export function namesOutside(bound: ReadonlySet<string>, names: NameLookup): NameLookup {
  if (bound.size === 0) return names;
  return (name, part) =>
    part === undefined && bound.has(name.toLowerCase().replace(/^_xlpm\./, ""))
      ? undefined
      : names(name, part);
}

/** Without the cells in it. P0 looks like one, but there is no row 0, so it is a name. */
const withoutCells = (formula: string) =>
  formula.replace(reference, (all, _quoted, _bare, range: string) => (parseBox(range) ? " " : all));

/** What is left of cells that were deleted, as in Sheet1!#REF!. */
const lostCells = /(?:(?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?#REF!/giu;
export const isLost = (text: string) => text !== "" && text.replace(lostCells, "") === "";

/** What stands in a table's brackets for the values of one column. */
export const oneColumn = /^[^[\]#@',:]+$/;

/** INDIRECT of cells written out, or any text. */
const written =
  /(?<!\bROWS?\s*\(\s*)\bINDIRECT\s*\(\s*"([^"]*)"\s*(?:,\s*(?:TRUE|1)\s*)?\)|"(?:[^"]|"")*"/gi;

/** The cells a formula takes its result from. `moved` shifts what a shared formula's first cell says to another. */
export function formulaUses(
  formula: string,
  moved: Shift = { rows: 0, columns: 0 },
  given: NameLookup = () => undefined,
  depth = 0,
): FormulaUses {
  const names = namesOutside(boundNames(formula), given);
  const cells: UsedCells[] = [];
  const definitions: string[] = [];
  let loose = false;
  let misread = false;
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
  let random = chance.test(code);
  const rest = withoutCells(code.replace(lostCells, " "))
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
        if (withoutCells(stands).trim() !== "" && !/^-?\d+(?:\.\d+)?$/.test(stands))
          definitions.push(stands);
        const inside = formulaUses(stands, undefined, names, depth + 1);
        cells.push(...inside.cells);
        definitions.push(...inside.definitions);
        unknown ||= inside.unknown;
        changes ||= inside.timed;
        random ||= inside.chance;
        loose ||= inside.loose;
        misread ||= inside.misread || !readsName(stands, names);
        late ||= inside.late;
        return " ";
      },
    );
  if (/\b(?:SUMIF|AVERAGEIF)\s*\(/i.test(code))
    for (const { name, args } of callsIn(formula)) {
      const [compared, , worked] = args;
      if (!/^(?:SUMIF|AVERAGEIF)$/.test(name) || !compared || !worked) continue;
      if ([compared, worked].some(({ text }) => isLost(text))) continue;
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
  unknown ||= misread || /[\p{L}_[:]/u.test(rest);
  return {
    cells,
    unknown,
    timed: changes,
    chance: random,
    loose,
    definitions,
    misread,
    late: late || unknown,
  };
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

/** The range that far away, going on at the other end of the sheet as Excel does. */
export function shiftRange(range: string, { rows, columns }: Shift): string {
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
            col === undefined || fixedColumn !== ""
              ? column
              : columnName(around(col + columns, lastCol));
          const movedRow =
            row === "" || rowFixed ? row : String(around(Number(row) - 1 + rows, lastRow) + 1);
          return `${fixedColumn}${movedColumn}${fixedRow}${movedRow}`;
        },
      ),
    )
    .join(":");
}

const around = (line: number, last: number) => (line + last + 1) % (last + 1);
