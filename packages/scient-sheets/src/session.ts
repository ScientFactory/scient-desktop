import {
  type CapturedCellFormat,
  translateFormulasOn,
  type WorkbookHandle,
  type XlsxCellRead,
} from "@betteroffice/xlsx";

import type { CellValue, Reading, ReadingChoice, ReadingContext } from "./choices.ts";
import { blockEvidence, type ColumnCell, existingEvidence, mergeEvidence } from "./column.ts";
import { dateSerial, serialDate } from "./dates.ts";
import { type FillHow, fillLine } from "./fill.ts";
import {
  custom,
  formatKind,
  formatWords,
  general,
  type NumberFormat,
  sameFormat,
  showsDays,
  textFormat,
} from "./formats.ts";
import { CellFacts } from "./cellFacts.ts";
import {
  type CellLook,
  formatChange,
  type LookChange,
  type LookToggle,
  numberLook,
  stylePatch,
  withDecimals,
} from "./cellLook.ts";
import { chartsIn } from "./charts.ts";
import { canDiffer, differsFromExcel } from "./doubts.ts";
import { needsArrayMark, readsName } from "./arrayMark.ts";
import { boundNames, tightCalls } from "./calls.ts";
import { type FormulaUses, formulaUses, type NameLookup, namesOutside } from "./formulas.ts";
import type { FileChange } from "./blocks.ts";
import { lockReason, readLocks, type SheetLocks } from "./locks.ts";
import { plain } from "./numbers.ts";
import { openPackage, type WorkbookPackage } from "./package.ts";
import { excelWouldConvert, readTyped } from "./reading.ts";
import {
  boxCells,
  boxName,
  boxOf,
  type CellBox,
  cellName,
  type CellPoint,
  inBox,
  lastCol,
  lastRow,
  parseBox,
  parseCell,
} from "./refs.ts";
import type { Region } from "./region.ts";
import { Dependents, type FormulaNode, nodeKey, type SheetBox } from "./dependents.ts";
import {
  engineResults,
  type EngineCopy,
  type KnownFormula,
  openEngineCopy,
  type OpenWorkbook,
  workOutLate,
} from "./engineCopy.ts";
import { definitionsIn, type Table, workbookNames, workbookTables } from "./names.ts";
import { child, children, rootElement } from "./xml.ts";
import { equalResult, pointKey, richCells } from "./results.ts";
import { placedRows } from "./sheetCells.ts";
import { checkSaved, type SaveProblem } from "./saveCheck.ts";
import { formattedAfter, type SheetChanges, writeCells } from "./writeCells.ts";
import { formulaProblem, spelledFormulas } from "./syntax.ts";
import { withTablesSpelled } from "./tableSpelling.ts";
import {
  type CellRule,
  checkRule,
  listValues,
  type ListedValue,
  listedReading,
  readRules,
  ruleAt,
} from "./validation.ts";

/**
 * A value for a cell. A string is read by the rules, as if a person typed it; the other forms say outright what the
 * value is and are never read again.
 */
export type SetValue =
  | string
  | { readonly text: string }
  /** With a format that shows a date, the days are counted as in most files, from 1900. */
  | { readonly number: number; readonly format?: NumberFormat }
  /** An ISO date, 2026-03-04. */
  | { readonly date: string }
  | { readonly logical: boolean }
  | { readonly error: string }
  | { readonly formula: string }
  | null;

/** What a cell can have come to. */
export type SettledValue = Exclude<
  SetValue,
  string | { readonly date: string } | { readonly formula: string }
>;

/** Everything that can change a workbook. People and agents use the same ones. */
export type SheetCommand =
  | {
      readonly kind: "enter";
      readonly sheet: number;
      readonly at: CellPoint;
      readonly text: string;
      /** The place in the cell's drop-down of the item that was chosen, for two items can show the same. */
      readonly item?: number;
    }
  /** Pasted cells or an imported file: each column is read as a whole. */
  | {
      readonly kind: "paste";
      readonly sheet: number;
      readonly at: CellPoint;
      readonly rows: readonly (readonly string[])[];
    }
  | {
      readonly kind: "set";
      readonly sheet: number;
      readonly at: CellPoint;
      readonly rows: readonly (readonly SetValue[])[];
    }
  | {
      readonly kind: "fill";
      readonly sheet: number;
      readonly from: CellBox;
      /** The new cells, next to `from` on one side. */
      readonly to: CellBox;
      readonly how?: FillHow;
    }
  /** Copies cells as they are, with their looks and with formulas that move along. Repeats them to fill `to`. */
  | {
      readonly kind: "copy";
      readonly from: { readonly sheet: number; readonly box: CellBox };
      readonly sheet: number;
      readonly to: CellBox;
      /** What the cells held when they were copied, row by row, if they hold something else by now. */
      readonly was?: readonly CellState[];
    }
  | { readonly kind: "clear"; readonly sheet: number; readonly box: CellBox }
  | {
      readonly kind: "replace";
      readonly sheet: number;
      readonly box?: CellBox;
      readonly find: string;
      readonly replacement: string;
      readonly matchCase?: boolean;
      readonly wholeCell?: boolean;
    }
  /** Marks a column as identifiers: everything entered in it from now on stays text, here and in Excel. */
  | { readonly kind: "markText"; readonly sheet: number; readonly col: number }
  /** Changes how cells look, and nothing in them. */
  | {
      readonly kind: "format";
      readonly sheet: number;
      readonly box: CellBox;
      readonly change: LookChange | LookToggle;
    }
  /** Takes another of the readings a note offered, for the cells the note is about and no others. */
  | {
      readonly kind: "choose";
      readonly sheet: number;
      readonly boxes: readonly CellBox[];
      readonly to: Way;
    }
  /** Writes cells exactly as they were settled before. Nothing is read, and one that does not fit refuses all. */
  | { readonly kind: "put"; readonly sheet: number; readonly cells: readonly PutCell[] }
  /** Only for the screen so far: a saved file keeps its own widths and heights. */
  | {
      readonly kind: "size";
      readonly sheet: number;
      readonly axis: "row" | "column";
      readonly index: number;
      /** Characters for a column, points for a row, as Excel counts them. Without it the step changes nothing. */
      readonly size?: number;
    }
  | FileChange
  | { readonly kind: "undo" }
  | { readonly kind: "redo" };

/** What a workbook can do with the cells where they are. */
export type CellCommand = Exclude<SheetCommand, FileChange>;
export type SizeCommand = Extract<SheetCommand, { readonly kind: "size" }>;

/** One way to read some cells, whatever each of them says. */
export type Way = Pick<ReadingChoice, "as" | "way">;

/** How a cell looks: its number format and the mark for text, or all of a style that came with the value. */
export type Look =
  | { readonly format: NumberFormat; readonly quote: boolean }
  | { readonly whole: Captured };

export interface PutCell {
  readonly at: CellPoint;
  readonly value: CellValue;
  /** Left out, the cell keeps the look it has. */
  readonly look?: Look | undefined;
}

/** Something worth showing about cells just written. */
export interface SheetNote {
  /** `waiting`: Scient cannot work these results out, so they are empty until Excel does. */
  readonly kind: "reading" | "unchecked" | "waiting";
  /** Exactly the cells it is about, and what lies around them all. */
  readonly boxes: readonly CellBox[];
  readonly box: CellBox;
  readonly cells: number;
  /** How the first of them was read. */
  readonly as: Reading["as"];
  readonly label: string;
  readonly others: readonly (Way & { readonly label: string })[];
  readonly reason?: string;
}

/** What stood in the way. It says nothing of the workbook, where `reason` can quote it. */
export type RefusalWhy =
  | "array-formula"
  | "changed"
  | "chart"
  | "conditional-format"
  | "copied-cells"
  | "data-rule"
  | "engine"
  | "formula"
  | "hidden-cells"
  | "invalid"
  | "locked"
  | "merged-cells"
  | "other"
  | "pivot-table"
  | "sheet-edge"
  | "table"
  | "too-many"
  | "unsupported"
  | "would-damage";

export interface Refusal {
  readonly cell: string;
  readonly reason: string;
  readonly why: RefusalWhy;
}

export type SheetResult =
  | {
      readonly ok: true;
      readonly sheet: number;
      readonly box: CellBox | undefined;
      readonly notes: readonly SheetNote[];
    }
  /** Nothing was written. */
  | { readonly ok: false; readonly refused: readonly Refusal[]; readonly count: number };

export type SaveOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly problems: readonly SaveProblem[] };

/** What a cell this session wrote must hold in the saved file. */
export interface Written {
  readonly value: CellValue;
  readonly style: number | null;
  /** Only the style is new. What the cell holds, down to the font of single words, is the file's. */
  readonly styleOnly?: boolean;
  /** It is here for a look alone. An empty one is no part of what the sheet uses. */
  readonly dressed?: boolean | undefined;
  /** Its number format was chosen, not made by what was typed, so typing over it keeps it. */
  readonly chosen?: boolean | undefined;
}

/** What typing over a cell goes by, where what it holds brought its number format. */
interface TypedOver {
  readonly format: NumberFormat;
  readonly quote: boolean;
}

/** Formulas left without a result, by sheet and cell, with their text. */
type Waiting = ReadonlyMap<string, string>;

/** Which formulas wait for Excel, and because of which ones. */
interface Waits {
  readonly all: Waiting;
  /** The engine gets these wrong whatever is in the cells. */
  readonly stuck: ReadonlySet<string>;
  /** The engine gets these wrong with what is in the cells now. They are tried again when that changes. */
  readonly doubted: ReadonlySet<string>;
}
const namesDiffer = ({ definitions, misread }: FormulaUses) =>
  misread || definitions.some(canDiffer);
/** Without these, only a name can stand for several cells. */
const withSeveral = /[:{]|\b(?:INDIRECT|OFFSET)\s*\(/i;
const noNames: ReadonlySet<string> = new Set();
const noWaits: Waits = { all: new Map(), stuck: new Set(), doubted: new Set() };

interface Pending {
  readonly at: CellPoint;
  readonly input?: string;
  readonly reading: Reading;
  /** The whole style to take, as a filled cell does, instead of the cell's own. */
  readonly style?: number | null;
  /** Whether the number format of that style was chosen. */
  readonly chosen?: boolean | undefined;
  /** Settled before: a rule of the file may refuse it but not read it another way. */
  readonly put?: boolean;
  readonly look?: Look | undefined;
}

interface FormulaPartAt {
  readonly sheet: number;
  readonly text: string;
}

/**
 * A part of a formula as it can be worked out in another cell, or nothing when it could come to something else there:
 * its place matters, it depends on chance, it has several values, or it uses a name only the whole formula knows.
 */
function standsAnywhere(
  part: string,
  { row, col }: CellPoint,
  bound: ReadonlySet<string>,
): string | undefined {
  const quoted = /"(?:[^"]|"")*"|'(?:[^']|'')*'/g;
  const text = part.replace(
    /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.])(ROW|COLUMN)\s*\(\s*\)/giu,
    (all, own?: string) => (own ? `${(/^r/i.test(own) ? row : col) + 1}` : all),
  );
  const plain = text.replace(quoted, "_");
  if (/[@{]|#This Row|(?<![\p{L}\p{N}_.])(?:CELL|SHEETS?|FORMULATEXT)\s*\(/iu.test(plain))
    return undefined;
  // A random number in a plain calculation is as good as another, one that something is chosen by is not.
  const rest = plain.replace(/(?<![\p{L}\p{N}_.])RAND\s*\(\s*\)/giu, "1");
  if (/(?<![\p{L}\p{N}_.])RAND/iu.test(rest)) return undefined;
  if (rest !== plain && /[\p{L}\p{N}_.]\s*\(|[<>=&]/u.test(rest)) return undefined;
  const words = bound.size > 0 ? plain.toLowerCase().match(/[\p{L}_\\][\p{L}\p{N}_.\\]*/gu) : [];
  return words?.some((one) => bound.has(one.replace(/^_xlpm\./, ""))) ? undefined : text;
}

/** A formula going from one cell to another. */
interface Move {
  readonly from: CellPoint;
  readonly to: CellPoint;
  readonly formula: string;
}

interface Change {
  readonly sheet: number;
  readonly box: CellBox;
  readonly before: ReadonlyMap<string, Written | undefined>;
  readonly after: ReadonlyMap<string, Written>;
  readonly readings: ReadonlyMap<string, { readonly at: CellPoint; readonly reading: Reading }>;
  /** What was waiting before and after it. */
  readonly waited: readonly [Waits, Waits];
  /** Whether the engine has it as a step of its own. It keeps none of what changed nothing. */
  readonly stepped: boolean;
}

/** The engine captures the mark for text typed with an apostrophe and the lock, though its types leave them out. */
export type Captured = CapturedCellFormat & {
  readonly quotePrefix?: boolean;
  readonly protection?: { readonly locked?: boolean } | null;
};

interface CellStyle {
  readonly index: number | null;
  readonly captured: Captured;
  readonly format: NumberFormat;
}

/** Whether text has the color of all text: none of its own, or the first one of the theme. */
const isOrdinary = (color: Captured["font"]["color"]) =>
  !color ||
  color === "Auto" ||
  ("Theme" in color && color.Theme.idx === 1 && (color.Theme.tint ?? 0) === 0);
const isUnfilled = (fill: Captured["fill"]) =>
  fill === "None" || ("Solid" in fill && fill.Solid === "Auto");

/** A style no cell has yet, and the cells that are to get it. */
interface FreshStyle {
  readonly key: string;
  readonly base: CellStyle;
  readonly format: Captured;
  /** It came whole with the value, so typing over it keeps it. */
  readonly whole?: boolean;
  /** It is for a cell with a look given here: what typing over it goes by, or null if that is its own format. */
  readonly over?: TypedOver | null;
  readonly cells: CellPoint[];
}

/** What a cell holds and how it looks. A result is not part of it. */
export interface CellState {
  readonly value: CellValue;
  readonly look: Captured;
  /** Its number format was chosen. */
  readonly chosen?: boolean;
}

/** Settled values, row by row, or the first cell that cannot be given. */
export type SheetValues =
  | { readonly rows: readonly (readonly SettledValue[])[] }
  /** It goes on the clipboard, where other versions of Scient take nothing else with it. */
  | { readonly refused: Omit<Refusal, "why"> };

/** What each cell of a sheet that is not empty holds, by row and by column. For comparing only. */
export interface SheetContents {
  /** By place, what each formula came to. */
  readonly results: ReadonlyMap<string, string>;
  /** By place, the words and units a cell shows that only its number format holds. */
  readonly units: ReadonlyMap<string, string>;
  readonly rows: ReadonlyMap<number, ReadonlyMap<number, string>>;
  readonly columns: ReadonlyMap<number, ReadonlyMap<number, string>>;
  readonly merges: readonly CellBox[];
}

const blockCells = 50_000;
/** How far a column marked as text reaches below its last value. */
const markedAhead = 1_000;
/** How many cells get a new look at once. Each of them is written to the file. */
const mostFormatted = 200_000;
/** How many columns after the last one in use get the look of a whole row. */
const columnsAhead = 25;

/**
 * The only way to an open workbook's cells. Input is read by the rules first and written as a settled value, so the
 * engine never gets to interpret what someone typed.
 */
export class SheetSession {
  private readonly done: Change[] = [];
  private readonly undone: Change[] = [];
  private readonly written = new Map<string, Written>();
  private readonly styles = new Map<string, number | null>();
  /** Styles this session made by reading input, with the style the cell had. Typing again starts from that one. */
  private readonly madeFrom = new Map<number, number | null>();
  private readonly captured = new Map<number | null, CellStyle>();
  /** The same for styles made by giving such a cell another look, which no cell had before. */
  private readonly underneath = new Map<number, TypedOver>();
  /** The last row in use on each sheet as the file was opened. */
  private readonly openedTo: readonly number[];
  private readonly formattedSheets = new Set<number>();
  private readonly rules = new Map<number, readonly CellRule[]>();
  private readonly locks = new Map<number, SheetLocks>();
  private readonly rich = new Map<number, ReadonlySet<string>>();
  private original: Uint8Array;
  private source: WorkbookPackage;

  private readonly engine: EngineCopy;
  private readonly tables: ReadonlyMap<string, Table>;
  private readonly names: (sheet: number) => NameLookup;
  private waits: Waits = noWaits;
  /** What was waiting when the file was opened. */
  private readonly opened: Waits;
  /** A name in the file stands for something the engine can get wrong. */
  private readonly namesCanDiffer: boolean;
  private readonly anyName: boolean;
  private get waiting(): Waiting {
    return this.waits.all;
  }

  readonly workbook: WorkbookHandle;
  private readonly region: Region;
  private readonly year: number | undefined;

  /** Opens a workbook for editing. `open` is the engine's own; what it opens is `workbook`, to be shown and closed. */
  constructor(
    open: OpenWorkbook,
    original: Uint8Array,
    options: {
      readonly region: Region;
      readonly year?: number;
      /** Formulas the file has no result for because their cells were moved. It gets them at once. */
      readonly stale?: ReadonlySet<string>;
      /** Widths and heights that are only on the screen. */
      readonly sizes?: readonly SizeCommand[];
    },
  ) {
    this.original = original;
    this.source = openPackage(original);
    this.tables = workbookTables(this.source);
    this.names = workbookNames(this.source, this.tables);
    this.engine = openEngineCopy(open, original, this.source);
    this.workbook = this.engine.workbook;
    this.region = options.region;
    this.year = options.year;
    const definitions = definitionsIn(this.source);
    this.anyName = definitions.length > 0 || this.tables.size > 0;
    this.namesCanDiffer = definitions.some(
      (one) => canDiffer(one) || !readsName(one, this.names(0)),
    );
    const waits = this.waitingInFile();
    const empty = this.emptied(waits.all);
    if (empty.length > 0) this.apply(empty);
    this.waits = this.opened = waits;
    if (empty.length > 0) this.workOut();
    if (options.stale && options.stale.size > 0) this.settle(options.stale);
    for (const one of options.sizes ?? []) this.applySize(one);
    this.openedTo = this.workbook.sheetInfo().sheetIds.map((_, sheet) => {
      const bottom = this.usedBox(sheet)?.bottom ?? -1;
      const part = this.source.sheets[sheet]?.part;
      const bytes = part === undefined ? undefined : this.source.parts.get(part);
      const used = bytes && formattedAfter(bytes);
      if (used === undefined || used >= bottom) return bottom;
      this.formattedSheets.add(sheet);
      // A third-party editor may have kept the hint but added values below it.
      return Math.max(used, this.filledTo(sheet).row);
    });
  }

  /** Puts the results of these formulas in the file, so that it is whole before anything is edited. */
  private settle(stale: ReadonlySet<string>): void {
    const sheets = new Map<number, SheetChanges>();
    const fresh = new Set<string>();
    for (const [sheet, cells] of this.engine.filled.entries()) {
      const missing = [...cells].filter(([, { formula }]) => stale.has(formula.key));
      const now = engineResults(
        this.workbook,
        sheet,
        missing.map(([, { at }]) => at),
      );
      const results = new Map<string, CellValue>();
      const waiting = new Set<string>();
      for (const [key, { at, formula }] of missing) {
        const result = now.get(key);
        if (this.waiting.has(formula.key)) waiting.add(cellName(at));
        else if (result) results.set(cellName(at), result);
        fresh.add(`${this.source.sheets[sheet]?.name ?? ""}!${cellName(at)}`);
      }
      if (missing.length > 0)
        sheets.set(sheet, { written: new Map(), formulas: new Map(), results, waiting });
    }
    const bytes = writeCells(this.source, this.workbook, sheets, undefined);
    const waiting = new Map([...sheets].map(([sheet, one]) => [sheet, one.waiting]));
    const [problem] = checkSaved(this.original, bytes, new Map(), waiting, fresh);
    if (problem) throw new Error(`${problem.part}: ${problem.what}`);
    this.original = bytes;
    this.source = openPackage(bytes);
  }

  /** The formulas whose results only Excel can work out, as `nodeKey` names them. */
  get excels(): ReadonlySet<string> {
    const kept = this.engine.anyKept
      ? [...this.engine.formulas.values()].filter((one) => one.kept && !this.replaced(one))
      : [];
    return new Set([...this.waiting.keys(), ...kept.map((one) => one.key)]);
  }

  /** The charts on each sheet, as the file has them. */
  get charts(): ReturnType<typeof chartsIn> {
    return (this.drawn ??= chartsIn(this.source));
  }

  /** The file this session writes its edits into. */
  get base(): Uint8Array {
    return this.original;
  }

  run(command: CellCommand): SheetResult {
    if ("sheet" in command && this.locksOf(command.sheet)?.worksheet !== true)
      return refusal([{ cell: "", reason: "This sheet has no cells", why: "unsupported" }]);
    switch (command.kind) {
      case "enter":
        return this.enter(command);
      case "paste":
        return this.paste(command.sheet, command.at, command.rows);
      case "set":
        return this.set(command.sheet, command.at, command.rows);
      case "fill":
        return this.fill(command.sheet, command.from, command.to, command.how ?? "auto");
      case "copy":
        return this.copy(command);
      case "clear":
        return this.clear(command.sheet, command.box);
      case "replace":
        return this.replace(command);
      case "markText":
        return this.markText(command.sheet, command.col);
      case "format":
        return this.format(command.sheet, command.box, command.change);
      case "choose":
        return this.choose(command.sheet, command.boxes, command.to);
      case "put":
        return this.put(command.sheet, command.cells);
      case "size":
        return this.resize(command);
      case "undo":
        return this.step(this.done, this.undone);
      case "redo":
        return this.step(this.undone, this.done);
    }
  }

  /** How many steps there are to undo. */
  get steps(): number {
    return this.done.length;
  }

  /** What the last step put in its cells, in short. How they look is not part of it. */
  get outcome(): string {
    let [a, b] = [0x811c9dc5, 0x9e3779b9];
    const change = this.done.at(-1);
    for (const [cell, { value }] of change?.after ?? []) {
      const text = `${change?.sheet}!${cell} ${contentKey(value)}\n`;
      for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b ^ code, 0x5bd1e995);
      }
    }
    return [a, b].map((part) => (part >>> 0).toString(16)).join("-");
  }

  /** Undoes the last step as if it was never made. */
  takeBack(): void {
    this.step(this.done, this.undone);
    this.undone.length = 0;
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** What to put in the editor when a cell is opened: entering it unchanged changes nothing. */
  editText(sheet: number, at: CellPoint): string {
    const [[cell] = []] = this.read(sheet, boxOf(at));
    if (!cell) return "";
    if (cell.formula !== null) return `=${cell.formula}`;
    if (cell.value.kind === "empty") return "";
    if (cell.value.kind !== "number") return cell.displayText;
    const { format } = this.styleAt(sheet, at);
    const kind = formatKind(format);
    if (kind === "date" || kind === "datetime") {
      const date = serialDate(cell.value.value, this.source.date1904);
      if (date && Number.isInteger(cell.value.value))
        return [date.year, date.month, date.day]
          .map((part) => String(part).padStart(2, "0"))
          .join("-");
      return cell.displayText;
    }
    if (kind === "time" || kind === "duration") return cell.displayText;
    const shown = plain(
      kind === "percent" ? Number((cell.value.value * 100).toPrecision(15)) : cell.value.value,
    );
    const typed = this.region.decimal === "," ? shown.replace(".", ",") : shown;
    return kind === "percent" ? `${typed}%` : typed;
  }

  /** The items of the drop-down on this cell, as they are shown. */
  dropDown(sheet: number, at: CellPoint): readonly string[] | undefined {
    const rule = ruleAt(this.rulesOf(sheet), at);
    if (!rule?.dropDown) return undefined;
    return listValues(rule, this.reader(sheet))?.map((item) => item.shown);
  }

  /** The cells that this cell's list is kept in. A list written in the rule itself is only text. */
  private listItems(sheet: number, at: CellPoint) {
    const rule = ruleAt(this.rulesOf(sheet), at);
    if (!rule || rule.formula1.startsWith('"')) return undefined;
    return listValues(rule, this.reader(sheet));
  }

  /** Whether what is entered below this column's values stays text. */
  isMarked(sheet: number, col: number): boolean {
    const bottom = this.usedTo(sheet);
    const text = (row: number) =>
      row >= 0 && formatKind(this.styleAt(sheet, { row, col }).format) === "text";
    // The cells a mark was put on ahead of the values count as used.
    const end = this.usedBox(sheet)?.bottom ?? -1;
    return (
      (end < lastRow ? text(end + 1) : end === bottom && text(end)) ||
      (text(bottom) && text(bottom - 1)) ||
      // A whole column given Text extends a thousand rows, even on an empty sheet.
      (bottom < 1 && end >= markedAhead && text(0) && text(1) && text(markedAhead))
    );
  }

  /** The sheets of the file, in the order of their numbers in commands. */
  get sheets(): readonly { readonly name: string; readonly id: string }[] {
    return this.source.sheets;
  }

  get date1904(): boolean {
    return this.source.date1904;
  }

  /** The cells this session gave a value or a look, by sheet. */
  get touched(): ReadonlyMap<number, readonly CellPoint[]> {
    const sheets = new Map<number, CellPoint[]>();
    for (const key of this.written.keys()) {
      const [sheet = "", cell = ""] = key.split("!");
      const at = parseCell(cell);
      if (!at) continue;
      const cells = sheets.get(Number(sheet));
      if (cells) cells.push(at);
      else sheets.set(Number(sheet), [at]);
    }
    return sheets;
  }

  /** Whose the content of a cell is: entered here, or the file's, which may be text in several fonts. */
  origin(sheet: number, at: CellPoint): "entered" | "file" | "rich" {
    const own = this.written.get(`${sheet}!${cellName(at)}`);
    if (own && !own.styleOnly) return "entered";
    let rich = this.rich.get(sheet);
    const part = this.source.sheets[sheet]?.part;
    if (!rich) this.rich.set(sheet, (rich = part ? richCells(this.source, part) : new Set()));
    return rich.has(pointKey(at)) ? "rich" : "file";
  }

  states(sheet: number, cells: readonly CellPoint[]): ReadonlyMap<string, CellState> {
    const states = new Map<string, CellState>();
    for (const run of columnRuns(cells)) {
      const styles = this.stylesIn(sheet, run);
      for (const { at, cell } of this.points(sheet, run))
        states.set(cellName(at), { value: valueOf(cell), look: styles(at).captured });
    }
    return states;
  }

  /** What cells hold and how they look, row by row, as a copy of them takes it. */
  snapshot(sheet: number, box: CellBox): CellState[] {
    const styles = this.stylesIn(sheet, box);
    return this.points(sheet, box).map(({ at, cell }) => ({
      value: valueOf(cell),
      look: styles(at).captured,
      ...(this.isChosen(sheet, at) ? { chosen: true } : {}),
    }));
  }

  /** What cells came to, to be set in another workbook. */
  values(sheet: number, box: CellBox): SheetValues {
    const styles = this.stylesIn(sheet, box);
    const rows: SettledValue[][] = [];
    const without = this.withoutResult(sheet);
    for (const { at, cell } of this.points(sheet, box)) {
      const value = resultOf(cell);
      if (value.kind === "empty" && without.some((one) => inBox(at, one)))
        return { refused: { cell: cellName(at), reason: "Excel has to calculate it" } };
      const { format } = styles(at);
      const row = (rows[at.row - box.top] ??= []);
      if (value.kind === "number") {
        const days = this.source.date1904 ? showsDays(format) : false;
        if (days === undefined) return { refused: { cell: cellName(at), reason: maybeDate } };
        const number = value.value + (days ? days1904 : 0);
        row.push(formatKind(format) === "general" ? { number } : { number, format });
      } else if (value.kind === "bool") row.push({ logical: value.value });
      else if (value.kind === "error") row.push({ error: value.value });
      else row.push(value.kind === "text" ? { text: value.value } : null);
    }
    return { rows };
  }

  /** The cells whose results are left to Excel. The engine has them empty. */
  withoutResult(sheet: number): readonly CellBox[] {
    if (this.missing?.of !== this.waiting) {
      const boxes = new Map<number, CellBox[]>();
      for (const key of this.waiting.keys()) {
        const [on, cell = ""] = key.split("!");
        const box = this.engine.formulas.get(key)?.box ?? parseBox(cell);
        const known = boxes.get(Number(on));
        if (box && known) known.push(box);
        else if (box) boxes.set(Number(on), [box]);
      }
      this.missing = { of: this.waiting, boxes };
    }
    return this.missing.boxes.get(sheet) ?? [];
  }

  contents(sheet: number): SheetContents {
    const rows = new Map<number, Map<number, string>>();
    const columns = new Map<number, Map<number, string>>();
    const results = new Map<string, string>();
    const units = new Map<string, string>();
    for (const { at, cell, format } of this.filledPoints(sheet)) {
      const key = contentKey(valueOf(cell));
      if (key === "" || rows.get(at.row)?.has(at.col)) continue;
      put(rows, at.row, at.col, key);
      put(columns, at.col, at.row, key);
      if (cell.formula !== null) results.set(pointKey(at), contentKey(resultOf(cell)));
      const unit = formatWords(format);
      if (unit !== "") units.set(pointKey(at), unit);
    }
    return { rows, columns, results, units, merges: this.locksOf(sheet)?.merges ?? [] };
  }

  /** The cells that hold something, by row and column. A sheet can be used in far more places than it is filled. */
  private filledPoints(sheet: number) {
    const points = (box: CellBox) => {
      const styles = this.stylesIn(sheet, box);
      return this.points(sheet, box).map((one) => ({ ...one, format: styles(one.at).format }));
    };
    const used = this.usedBox(sheet);
    const part = this.source.sheets[sheet]?.part;
    if (!used || part === undefined) return [];
    const own = this.touched.get(sheet) ?? [];
    // What a formula entered here spills into is nowhere in the file.
    if (own.some((at) => this.written.get(`${sheet}!${cellName(at)}`)?.value.kind === "formula"))
      return points(used);
    const boxes = columnRuns(own);
    let last: { box: CellBox; filled: number } | undefined;
    for (const { cells } of placedRows(this.source.text(part)).rows) {
      const filled = cells.filter(({ element }) => element.contentEnd > element.contentStart);
      if (filled.length === 0) continue;
      const box = around(filled.map(({ at }) => at));
      const both = last && around([...cornersOf(last.box), ...cornersOf(box)]);
      const count = (last?.filled ?? 0) + filled.length;
      if (last && both && boxCells(both) <= 2 * count + 1_000) last = { box: both, filled: count };
      else {
        if (last) boxes.push(last.box);
        last = { box, filled: filled.length };
      }
    }
    if (last) boxes.push(last.box);
    return boxes.flatMap(points).toSorted((a, b) => a.at.row - b.at.row || a.at.col - b.at.col);
  }

  /** What a name or table stands for on a sheet. */
  named(sheet: number, name: string, part?: string): string | undefined {
    return this.names(sheet)(name, part);
  }

  /** Whether saving would change the file. */
  get edited(): boolean {
    return this.written.size > 0;
  }

  /**
   * Writes the edited cells and the results that follow from them into the original file, and compares the outcome
   * with it part by part. A problem means the file must not be replaced; the edits are still here.
   */
  save(): SaveOutcome {
    if (!this.edited) return { ok: true, bytes: this.original };
    try {
      const written = this.expected();
      const sheets = this.changes(written);
      const styles = this.newStyles(written);
      const bytes = writeCells(this.source, this.workbook, sheets, styles);
      const waiting = new Map(
        [...sheets].flatMap(([sheet, one]) =>
          one.waiting.size > 0 ? [[sheet, one.waiting] as const] : [],
        ),
      );
      const problems = checkSaved(this.original, bytes, written, waiting);
      return problems.length > 0 ? { ok: false, problems } : { ok: true, bytes };
    } catch (error) {
      const what = error instanceof Error ? error.message : String(error);
      return { ok: false, problems: [{ part: "workbook", what }] };
    }
  }

  /** What each sheet gets: the written cells, and the results the engine changed because of them. */
  private changes(
    written: ReadonlyMap<number, ReadonlyMap<string, Written>>,
  ): Map<number, SheetChanges> {
    const { filled, timed } = this.engine;
    const follows =
      timed.size > 0 || this.opened.all.size > 0
        ? this.reached([...this.placesOf(written)])
        : new Set();
    const sheets = new Map<number, SheetChanges>();
    for (const [sheet, known] of filled.entries()) {
      const cells = written.get(sheet) ?? new Map<string, Written>();
      const results = new Map<string, CellValue>();
      const waiting = new Set<string>();
      const now = engineResults(
        this.workbook,
        sheet,
        [...known.values()].map(({ at }) => at),
      );
      for (const [key, { at, formula, value }] of known) {
        const cell = cellName(at);
        const own = cells.get(cell);
        if (own && !own.styleOnly) continue;
        const next = now.get(key);
        if (this.waiting.has(formula.key)) {
          // Waiting since the file was opened, and nothing was done about it: it stays as it is there.
          if (!this.opened.all.has(formula.key) || follows.has(formula)) waiting.add(cell);
        } else if (formula.kept || (timed.has(formula) && !follows.has(formula))) continue;
        else if (
          next &&
          (formula.alike ||
            (value && (this.opened.all.has(formula.key) || !equalResult(value, next))))
        )
          results.set(cell, next);
      }
      const typed = [...cells].flatMap(([cell, { value, styleOnly }]) =>
        value.kind === "formula" && !styleOnly ? [{ cell, formula: value.formula }] : [],
      );
      const texts = spelledFormulas(typed.map((one) => one.formula));
      for (const { cell } of typed) {
        const at = parseCell(cell);
        if (this.waiting.has(`${sheet}!${cell}`)) waiting.add(cell);
        else if (at) results.set(cell, engineValue(this.read(sheet, boxOf(at))));
      }
      if (cells.size > 0 || results.size > 0 || waiting.size > 0)
        sheets.set(sheet, {
          written: cells,
          ...(this.formattedSheets.has(sheet) &&
          this.usedTo(sheet) < (this.usedBox(sheet)?.bottom ?? -1)
            ? { usedTo: this.usedTo(sheet) }
            : {}),
          formulas: new Map(typed.map(({ cell }, index) => [cell, texts[index] ?? ""])),
          results,
          waiting,
        });
    }
    return sheets;
  }

  /** The styles this session added, as the engine writes them after those the file has. */
  private newStyles(
    written: ReadonlyMap<number, ReadonlyMap<string, Written>>,
  ): string | undefined {
    const highest = Math.max(
      -1,
      ...[...written.values()].map((cells) =>
        [...cells.values()].reduce((most, { style }) => Math.max(most, style ?? 0), 0),
      ),
    );
    const [part] = this.source.linked(this.source.workbookPart, "/styles");
    if (part !== undefined && highest < styleCount(this.source.text(part))) return undefined;
    if (part === undefined && highest <= 0) return undefined;
    const saved = openPackage(this.workbook.save());
    return saved.text(saved.linked(saved.workbookPart, "/styles")[0] ?? "");
  }

  private writtenPlaces(): SheetBox[] {
    return [...this.placesOf(this.expected())];
  }

  private *placesOf(
    written: ReadonlyMap<number, ReadonlyMap<string, Written>>,
  ): Generator<SheetBox> {
    for (const [sheet, cells] of written)
      for (const [cell, { styleOnly }] of cells) {
        const at = styleOnly ? undefined : parseCell(cell);
        if (at) yield { sheet, box: boxOf(at) };
      }
  }

  /** The file's formulas that can follow from these cells. One written over no longer takes part. */
  private reached(starts: readonly SheetBox[], known = false): Set<FormulaNode> {
    return this.engine.dependents.reached(starts, (node) => this.replaced(node), known);
  }
  private replaced(node: FormulaNode): boolean {
    const own = this.written.get(nodeKey(node));
    return own !== undefined && !own.styleOnly;
  }

  /** The file has formulas the engine can get wrong, depending on the cells they use. */
  private get anyCanDiffer(): boolean {
    return (this.fileCanDiffer ??= [...this.engine.formulas.values()].some((one) =>
      this.canDiffer(one.sheet, one.text()),
    ));
  }
  private canDiffer(sheet: number, formula: string): boolean {
    return (
      canDiffer(formula) ||
      (this.namesCanDiffer && namesDiffer(this.usesOf(sheet, formula))) ||
      ((this.anyName || withSeveral.test(formula)) &&
        needsArrayMark(formula, this.names(sheet)) !== false)
    );
  }
  /** `bound` are the names of values in the formula this is a part of. */
  private usesOf(sheet: number, formula: string, bound = noNames): FormulaUses {
    const key = `${sheet}!${[...bound].join(" ")}!${formula}`;
    const known = this.uses.get(key);
    if (known) return known;
    const uses = formulaUses(formula, undefined, namesOutside(bound, this.names(sheet)));
    this.uses.set(key, uses);
    return uses;
  }
  /** By sheet and text, for what is typed or looked at. */
  private readonly uses = new Map<string, FormulaUses>();
  private fileCanDiffer: boolean | undefined;
  private drawn: ReturnType<typeof chartsIn> | undefined;
  private missing:
    | { readonly of: Waiting; readonly boxes: ReadonlyMap<number, readonly CellBox[]> }
    | undefined;

  /** The formulas without a result in the file whose result, as the engine works it out, cannot be trusted. */
  private waitingInFile(): Waits {
    const open = [...this.engine.formulas.values()].filter(({ result }) => result !== "held");
    if (open.length === 0) return noWaits;
    const check = new Map(
      open.flatMap((one) =>
        this.canDiffer(one.sheet, one.text()) ? [[one.key, one.text()] as const] : [],
      ),
    );
    const starts = open.filter(({ kept }) => kept);
    const stuck = new Set(starts.map(({ key }) => key));
    const doubted = new Set<string>();
    for (;;) {
      const nodes = [...starts, ...this.reached(starts)].map((node) => nodeKey(node));
      const all = new Map(nodes.map((key) => [key, this.engine.formulas.get(key)?.text() ?? ""]));
      for (const key of all.keys()) check.delete(key);
      const more = this.doubtful(check);
      // Nothing shows any more why these were left to Excel.
      const lost = open.filter(({ key, result }) => result === "left" && !all.has(key));
      const next = more.size > 0 ? open.filter(({ key }) => more.has(key)) : lost;
      if (next.length === 0) return { all, stuck, doubted };
      for (const { key } of next) (more.size > 0 ? doubted : stuck).add(key);
      starts.push(...next);
    }
  }

  /**
   * The formulas Scient cannot work out once these cells have changed: those it gets wrong that follow from the
   * change, the `doubted`, and everything that follows from one of them. Without `doubted`, those from before are
   * tried again where the change reaches them. `check` holds the formulas that follow from the change whose result
   * has to be looked at.
   */
  private waitingAfter(
    sheet: number,
    cells: ReadonlyMap<string, Written>,
    doubts?: ReadonlySet<string>,
  ): { readonly waits: Waits; readonly check: ReadonlyMap<string, string> } {
    const { formulas, anyKept } = this.engine;
    const check = new Map<string, string>();
    const look = (key: string, text: string | undefined) => {
      if (text !== undefined && this.canDiffer(Number(key.split("!")[0]), text))
        check.set(key, text);
    };
    for (const [cell, { value }] of cells)
      if (value.kind === "formula") look(`${sheet}!${cell}`, value.formula);
    const writtenCanDiffer = () =>
      [...this.written].some(
        ([key, { value }]) =>
          value.kind === "formula" && this.canDiffer(Number(key.split("!")[0]), value.formula),
      );
    if (
      !anyKept &&
      this.waiting.size === 0 &&
      !doubts?.size &&
      !this.anyCanDiffer &&
      !writtenCanDiffer()
    )
      return { waits: this.waits, check };
    return this.withWritten(sheet, cells, () => {
      const follow = this.following(this.typedNodes());
      const textOf = (key: string) => {
        const own = this.written.get(key);
        return own?.value.kind === "formula" ? own.value.formula : formulas.get(key)?.text();
      };
      const overwritten = (key: string) =>
        cells.has(key.slice(key.indexOf("!") + 1)) && key.startsWith(`${sheet}!`);
      const stuck = new Set([...this.waits.stuck].filter((key) => !overwritten(key)));
      const reached = new Set<string>();
      for (const node of follow([...this.placesOf(new Map([[sheet, cells]]))])) {
        const key = nodeKey(node);
        reached.add(key);
        const known = formulas.get(key);
        if (known === node && known.kept) stuck.add(key);
        look(key, textOf(key));
      }
      const doubted =
        doubts ??
        new Set([...this.waits.doubted].filter((key) => !overwritten(key) && !reached.has(key)));
      const boxes = (keys: Iterable<string>): SheetBox[] =>
        [...keys].flatMap((key) => {
          const [on = "", cell = ""] = key.split("!");
          const box = formulas.get(key)?.box ?? parseBox(cell);
          return box ? [{ sheet: Number(on), box }] : [];
        });
      for (;;) {
        const starts = [...stuck, ...doubted];
        const all = new Map(starts.map((key) => [key, textOf(key) ?? ""]));
        for (const node of follow(boxes(starts)))
          all.set(nodeKey(node), textOf(nodeKey(node)) ?? "");
        // A formula the engine cannot be given back goes on waiting.
        const lost = [...this.waiting.keys()].filter(
          (key) =>
            !all.has(key) &&
            !overwritten(key) &&
            !this.written.has(key) &&
            formulas.get(key)?.plain !== true,
        );
        if (lost.length > 0) {
          for (const key of lost) stuck.add(key);
          continue;
        }
        for (const key of all.keys()) check.delete(key);
        return { waits: { all, stuck, doubted }, check };
      }
    });
  }

  /** The change counts as made while looking for what follows from it. */
  private withWritten<T>(sheet: number, cells: ReadonlyMap<string, Written>, look: () => T): T {
    const before = [...cells.keys()].map((cell) => {
      const key = `${sheet}!${cell}`;
      return [key, this.written.get(key)] as const;
    });
    for (const [cell, one] of cells) this.written.set(`${sheet}!${cell}`, one);
    try {
      return look();
    } finally {
      for (const [key, one] of before)
        if (one) this.written.set(key, one);
        else this.written.delete(key);
    }
  }

  /** The formulas that were typed. */
  private typedNodes(): FormulaNode[] {
    return [...this.written].flatMap(([key, { value, styleOnly }]) => {
      const [sheet = "", cell = ""] = key.split("!");
      const at = parseCell(cell);
      return value.kind !== "formula" || styleOnly || !at
        ? []
        : [
            {
              sheet: Number(sheet),
              box: boxOf(at),
              uses: this.usesOf(Number(sheet), value.formula),
            },
          ];
    });
  }

  /** Finds what follows from some cells, among the file's formulas and those typed. */
  private following(typed: readonly FormulaNode[], known = false) {
    const more = new Dependents(
      typed,
      this.source.sheets.map((one) => one.name),
    );
    return (starts: readonly SheetBox[]) => {
      const found = new Set<FormulaNode>();
      for (let next = starts; next.length > 0;) {
        const step = [...this.reached(next, known), ...more.reached(next, () => false, known)];
        next = step.filter((node) => !found.has(node));
        for (const node of step) found.add(node);
      }
      return found;
    };
  }

  /** Those of these formulas whose result, as the engine has it now, Excel would not agree with. */
  private doubtful(check: ReadonlyMap<string, string>): Set<string> {
    const found = new Set<string>();
    if (check.size === 0) return found;
    const used = this.workbook.sheetInfo().sheetIds.map((_, sheet) => this.usedBox(sheet));
    const facts = new CellFacts({
      used: (sheet) => used[sheet],
      read: (sheet, box) => this.read(sheet, box),
      hidden: (sheet, box) => this.locksOf(sheet)?.hiddenRows(box),
      anyHidden: () =>
        this.source.sheets.some(
          (_, sheet) =>
            this.locksOf(sheet)?.hiddenRows({ top: 0, left: 0, bottom: lastRow, right: 0 }) !==
            undefined,
        ),
      date1904: this.source.date1904,
    });
    const sheets = new Map(
      this.source.sheets.map(({ name }, index) => [name.toLowerCase(), index] as const),
    );
    const parts = new Map<string, CellValue | undefined>();
    // What parts of a formula come to is asked for while looking at it, and worked out for all formulas together.
    for (let left = check; left.size > 0;) {
      const asked = new Map<string, FormulaPartAt>();
      const again = new Map<string, string>();
      for (const [key, formula] of left) {
        const [on = "", cell = ""] = key.split("!");
        const at = parseCell(cell);
        if (!at) continue;
        const sheet = Number(on);
        const bound = boundNames(formula);
        const file = this.written.has(key) ? undefined : this.engine.formulas.get(key);
        const cells = facts.of(
          (text) => {
            const uses = this.usesOf(sheet, text, bound);
            const boxes = uses.cells.flatMap((used) => {
              const other = used.sheet === undefined ? sheet : sheets.get(used.sheet.toLowerCase());
              return other === undefined ? [] : [{ sheet: other, box: used.box }];
            });
            return { boxes, uses };
          },
          (part) => {
            const text = standsAnywhere(part, at, bound);
            if (text === undefined || file?.plain === false) return undefined;
            const uses = this.usesOf(sheet, text);
            if (uses.chance && uses.definitions.length > 0) return undefined;
            if (needsArrayMark(text, this.names(sheet)) !== false) return undefined;
            const name = `${sheet}!${text}`;
            if (parts.has(name)) return parts.get(name);
            asked.set(name, { sheet, text });
            again.set(key, formula);
            return { kind: "empty" };
          },
        );
        const result = facts.value(sheet, at);
        const holds = (text: string) => cells.values({ text, operator: false, calls: [] })[0];
        if (
          differsFromExcel(formula, result, cells) ||
          namesDiffer(this.usesOf(sheet, formula)) ||
          (file?.plain !== false && needsArrayMark(formula, this.names(sheet), holds) !== false)
        )
          found.add(key);
        if (again.has(key)) found.delete(key);
      }
      this.workOutParts(asked, parts);
      left = again;
    }
    return found;
  }

  /** Has the engine work these out in the last cells of the sheet, which hardly anything uses, and takes them back. */
  private workOutParts(
    asked: ReadonlyMap<string, FormulaPartAt>,
    parts: Map<string, CellValue | undefined>,
  ): void {
    const perColumn = 10_000;
    const used = new Map<number, CellBox>();
    const places = [...asked].flatMap(([name, { sheet, text }], index) => {
      const at = {
        row: lastRow - 1 - (index % perColumn),
        col: lastCol - 1 - 2 * Math.floor(index / perColumn),
      };
      const usesItself = this.usesOf(sheet, text).cells.some(({ box }) => inBox(at, box));
      const filled = used.get(sheet) ?? this.usedBox(sheet);
      if (filled) used.set(sheet, filled);
      if (!usesItself && !(filled && inBox(at, filled))) return [{ name, sheet, text, at }];
      parts.set(name, undefined);
      return [];
    });
    const work = (some: typeof places): void => {
      const { undoDepth } = this.workbook.historyState();
      try {
        this.apply(
          some.map(({ sheet, at, text }) => ({
            type: "setCell",
            sheet,
            at,
            cell: { value: { kind: "empty" }, formula: text },
          })),
        );
        for (const sheet of new Set(some.map((one) => one.sheet))) {
          const here = some.filter((one) => one.sheet === sheet);
          const results = engineResults(
            this.workbook,
            sheet,
            here.map(({ at }) => at),
          );
          for (const { name, at } of here) parts.set(name, results.get(pointKey(at)));
        }
      } catch {
        // One the engine cannot read stops them all.
        for (const { name } of some) parts.set(name, undefined);
        if (some.length > 1) again = some;
      } finally {
        if (this.workbook.historyState().undoDepth > undoDepth) this.workbook.undo();
      }
    };
    let again: typeof places = [];
    if (places.length > 0) work(places);
    for (const one of again) work([one]);
  }

  private expected(): Map<number, Map<string, Written>> {
    const sheets = new Map<number, Map<string, Written>>();
    for (const [key, written] of this.written) {
      const at = key.indexOf("!");
      const sheet = Number(key.slice(0, at));
      const cells = sheets.get(sheet) ?? new Map<string, Written>();
      cells.set(key.slice(at + 1), written);
      sheets.set(sheet, cells);
    }
    return sheets;
  }

  private enter({
    sheet,
    at,
    text,
    item,
  }: Extract<SheetCommand, { readonly kind: "enter" }>): SheetResult {
    const same = { ok: true, sheet, box: undefined, notes: [] } as const;
    const [[current] = []] = this.read(sheet, boxOf(at));
    const chosen = item === undefined ? undefined : this.listItems(sheet, at)?.[item];
    // The value behind the item is meant, whatever its characters could be read as.
    if (chosen?.shown === text) {
      if (sameContent(valueOf(current), chosen.value)) return same;
      const reading = { ...listedReading(chosen), others: [] };
      return this.write(sheet, boxOf(at), [{ at, reading }], new Map());
    }
    if (text === this.editText(sheet, at)) return same;
    if (text.trim() === "=")
      return refusal([
        { cell: cellName(at), reason: "Nothing follows the equals sign", why: "formula" },
      ]);
    // Correcting a digit in an identifier leaves it an identifier.
    const identifier = current?.value.kind === "text" && /^\d+$/.test(current.value.value);
    const context = {
      ...this.context(sheet, at),
      ...(identifier ? { identifiers: true } : {}),
      apostrophe: true,
    };
    const pending = { at, input: text, reading: readTyped(text, context) };
    return this.write(sheet, boxOf(at), [pending], new Map([[at.col, context]]));
  }

  private paste(sheet: number, at: CellPoint, rows: readonly (readonly string[])[]): SheetResult {
    const width = widthOf(rows);
    if (rows.length === 0 || width === 0) return { ok: true, sheet, box: undefined, notes: [] };
    const box = blockBox(at, rows.length, width);
    if (!box) return outside(at);
    const contexts = new Map<number, ReadingContext>();
    for (let col = 0; col < width; col++) {
      const existing = this.context(sheet, { row: at.row, col: at.col + col });
      const values = rows.map((row) => row[col] ?? "");
      const block = blockEvidence(values, this.region, existing.format);
      contexts.set(at.col + col, { ...existing, ...mergeEvidence(existing, block) });
    }
    const formats = this.stylesIn(sheet, box);
    const pending = rows.flatMap((row, down) =>
      row.map((input, across): Pending => {
        const cell = { row: at.row + down, col: at.col + across };
        const context = contexts.get(cell.col) ?? { region: this.region };
        const own = this.typedFormat(sheet, cell, formats(cell));
        const format = formatKind(own) === "general" ? (context.format ?? own) : own;
        return { at: cell, input, reading: readTyped(input, { ...context, format }) };
      }),
    );
    return this.writeAll(sheet, box, pending, contexts);
  }

  private set(sheet: number, at: CellPoint, rows: readonly (readonly SetValue[])[]): SheetResult {
    if (rows.every((row) => row.every((value) => typeof value === "string")))
      return this.paste(sheet, at, rows as readonly (readonly string[])[]);
    const width = widthOf(rows);
    const box = blockBox(at, rows.length, width);
    if (!box) return outside(at);
    const contexts = new Map<number, ReadingContext>();
    for (let col = 0; col < width; col++) {
      const existing = this.context(sheet, { row: at.row, col: at.col + col });
      const values = rows.map((row) => {
        const value = row[col];
        return typeof value === "string" ? value : "";
      });
      contexts.set(at.col + col, {
        ...existing,
        ...mergeEvidence(existing, blockEvidence(values, this.region, existing.format)),
      });
    }
    const formats = this.stylesIn(sheet, box);
    const refused: Refusal[] = [];
    const pending = rows.flatMap((row, down) =>
      row.flatMap((value, across): Pending[] => {
        const cell = { row: at.row + down, col: at.col + across };
        const context = contexts.get(cell.col) ?? { region: this.region };
        const own = this.typedFormat(sheet, cell, formats(cell));
        const reading = settle(value, { ...context, format: own }, this.source.date1904);
        if (typeof reading !== "string")
          return [{ at: cell, ...(typeof value === "string" ? { input: value } : {}), reading }];
        refused.push({ cell: cellName(cell), reason: reading, why: "invalid" });
        return [];
      }),
    );
    if (refused.length > 0) return refusal(refused);
    return this.writeAll(sheet, box, pending, contexts);
  }

  private fill(sheet: number, from: CellBox, to: CellBox, how: FillHow): SheetResult {
    const down = from.left === to.left && from.right === to.right;
    const across = from.top === to.top && from.bottom === to.bottom;
    const backwards = down ? to.bottom === from.top - 1 : to.right === from.left - 1;
    const next = down ? to.top === from.bottom + 1 : to.left === from.right + 1;
    if (down === across || !(backwards || next))
      return refusal([
        { cell: boxName(to), reason: "Fill goes to the cells beside the source", why: "invalid" },
      ]);
    const source = this.read(sheet, from);
    const styles = this.stylesIn(sheet, from);
    const like = this.lookingLike(
      (at) => ({ ...styles(at), chosen: this.isChosen(sheet, at) }),
      sheet,
      to,
    );
    const pending: Pending[] = [];
    const moves: Move[] = [];
    const lines = down ? from.right - from.left + 1 : from.bottom - from.top + 1;
    const length = down ? from.bottom - from.top + 1 : from.right - from.left + 1;
    const count = down ? to.bottom - to.top + 1 : to.right - to.left + 1;
    for (let line = 0; line < lines; line++) {
      const point = (index: number): CellPoint =>
        down
          ? { row: from.top + index, col: from.left + line }
          : { row: from.top + line, col: from.left + index };
      const cells = Array.from({ length }, (_, index) => {
        const at = point(index);
        const cell = source[at.row - from.top]?.[at.col - from.left];
        return { at, value: valueOf(cell), format: styles(at).format };
      });
      const filled = fillLine(cells, count, { how, backwards, date1904: this.source.date1904 });
      for (const [index, one] of filled.entries()) {
        const at = point(backwards ? -1 - index : length + index);
        const origin = cells[one.from];
        if (!origin) continue;
        const value = one.kind === "next" ? one.value : origin.value;
        if (value.kind === "formula")
          moves.push({ from: origin.at, to: at, formula: value.formula });
        pending.push({ at, reading: settled(value), ...like(origin.at, at) });
      }
    }
    return this.writeMoved(sheet, to, pending, moves);
  }

  private copy({
    from,
    sheet,
    to,
    was,
  }: Extract<SheetCommand, { readonly kind: "copy" }>): SheetResult {
    const height = from.box.bottom - from.box.top + 1;
    const width = from.box.right - from.box.left + 1;
    const rows = to.bottom - to.top + 1;
    const columns = to.right - to.left + 1;
    const fits = rows % height === 0 && columns % width === 0;
    const box = blockBox(
      { row: to.top, col: to.left },
      fits ? rows : height,
      fits ? columns : width,
    );
    if (!box) return outside({ row: to.top, col: to.left });
    if (was && was.length !== height * width)
      return refusal([
        {
          cell: boxName(from.box),
          reason: "What was copied is not complete",
          why: "copied-cells",
        },
      ]);
    const place = ({ row, col }: CellPoint) =>
      was?.[(row - from.box.top) * width + col - from.box.left];
    const source = was ? [] : this.read(from.sheet, from.box);
    const styles = this.stylesIn(from.sheet, from.box);
    const like = this.lookingLike(
      (at) => {
        const old = place(at);
        return old
          ? { captured: old.look, chosen: old.chosen }
          : { ...styles(at), chosen: this.isChosen(from.sheet, at) };
      },
      sheet,
      box,
    );
    const pending: Pending[] = [];
    const moves: Move[] = [];
    for (let row = box.top; row <= box.bottom; row++)
      for (let col = box.left; col <= box.right; col++) {
        const at = { row, col };
        const down = (row - box.top) % height;
        const across = (col - box.left) % width;
        const origin = { row: from.box.top + down, col: from.box.left + across };
        const value = place(origin)?.value ?? valueOf(source[down]?.[across]);
        if (value.kind === "formula") moves.push({ from: origin, to: at, formula: value.formula });
        pending.push({ at, reading: settled(value), ...like(origin, at) });
      }
    return this.writeMoved(sheet, box, pending, moves);
  }

  /** The looks of copied cells. Where a sheet is protected, they do not lock the cells that take input. */
  private lookingLike(
    source: (
      at: CellPoint,
    ) => Pick<CellStyle, "captured"> & Partial<CellStyle> & Pick<Pending, "chosen">,
    sheet: number,
    to: CellBox,
  ): (from: CellPoint, at: CellPoint) => Pick<Pending, "style" | "look" | "chosen"> {
    const own = this.locksOf(sheet)?.guarded ? this.stylesIn(sheet, to) : undefined;
    return (from, at) => {
      const { index, captured, chosen } = source(from);
      const protection = own?.(at).captured.protection;
      const locks = protection?.locked === false && captured.protection?.locked !== false;
      if (locks) return { look: { whole: { ...captured, protection } }, chosen };
      return index === undefined ? { look: { whole: captured }, chosen } : { style: index, chosen };
    };
  }

  /** Writes copied cells, with the references in their formulas moved as far as the formulas were. */
  private writeMoved(
    sheet: number,
    box: CellBox,
    pending: readonly Pending[],
    moves: readonly Move[],
  ): SheetResult {
    const moved = moves.length > 0 ? translateFormulasOn(this.workbook, [...moves]) : [];
    const formulas = new Map(moves.map(({ to: at }, index) => [cellName(at), moved[index]]));
    const refused: Refusal[] = [];
    const translated = pending.map((one) => {
      const name = cellName(one.at);
      const formula = formulas.get(name);
      if (!formula) return one;
      if (formula.ok)
        return { ...one, reading: settled({ kind: "formula", formula: formula.formula }) };
      refused.push({ cell: name, reason: formula.error, why: "formula" });
      return one;
    });
    if (refused.length > 0) return refusal(refused);
    return this.writeAll(sheet, box, translated, new Map());
  }

  private clear(sheet: number, box: CellBox): SheetResult {
    const used = this.within(sheet, box);
    if (!used) return { ok: true, sheet, box: undefined, notes: [] };
    const pending = this.points(sheet, used).flatMap(({ at, cell }) =>
      cell.value.kind === "empty" && cell.formula === null
        ? []
        : [{ at, reading: settled({ kind: "empty" }) }],
    );
    return this.writeAll(sheet, box, pending, new Map());
  }

  private replace(command: Extract<SheetCommand, { kind: "replace" }>): SheetResult {
    const { sheet, find, replacement } = command;
    const box = this.within(
      sheet,
      command.box ?? { top: 0, left: 0, bottom: lastRow, right: lastCol },
    );
    if (!box || find === "") return { ok: true, sheet, box: undefined, notes: [] };
    const styles = this.stylesIn(sheet, box);
    const pattern = new RegExp(
      find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      command.matchCase ? "gu" : "giu",
    );
    const swap = (text: string): string | undefined => {
      const whole = command.matchCase ? text === find : text.toLowerCase() === find.toLowerCase();
      if (command.wholeCell) return whole ? replacement : undefined;
      const next = text.replace(pattern, () => replacement);
      return next === text ? undefined : next;
    };
    const contexts = new Map<number, ReadingContext>();
    const pending = this.points(sheet, box).flatMap(({ at, cell }): Pending[] => {
      const { value } = cell;
      if (cell.formula !== null) {
        const formula = swap(cell.formula);
        return formula === undefined
          ? []
          : [{ at, reading: settled({ kind: "formula", formula }) }];
      }
      if (value.kind === "text") {
        const text = swap(value.value);
        // Text stays text, whatever it looks like now.
        return text === undefined
          ? []
          : [
              {
                at,
                input: text,
                reading: settled(text === "" ? { kind: "empty" } : { kind: "text", value: text }),
              },
            ];
      }
      if (value.kind !== "number") return [];
      const kind = formatKind(styles(at).format);
      // What a date or percent cell shows is not what it holds, so there are no characters to replace.
      if (kind !== "general" && kind !== "number") return [];
      const input = swap(
        this.region.decimal === "," ? plain(value.value).replace(".", ",") : plain(value.value),
      );
      if (input === undefined) return [];
      const context = contexts.get(at.col) ?? this.context(sheet, at);
      contexts.set(at.col, context);
      return [{ at, input, reading: readTyped(input, { ...context, format: styles(at).format }) }];
    });
    return this.writeAll(sheet, box, pending, contexts);
  }

  private markText(sheet: number, col: number): SheetResult {
    const bottom = Math.min(Math.max(this.usedTo(sheet), 0) + markedAhead, lastRow);
    const box = { top: 0, left: col, bottom, right: col };
    const styles = this.stylesIn(sheet, box);
    const runs: (CellBox & { readonly style: CellStyle })[] = [];
    for (let row = 0; row <= bottom; row++) {
      const style = styles({ row, col });
      // Dates, amounts and other formatted cells keep the look they were given.
      if (formatKind(style.format) !== "general") continue;
      const last = runs.at(-1);
      if (last && last.bottom === row - 1 && last.style.index === style.index)
        runs[runs.length - 1] = { ...last, bottom: row };
      else runs.push({ top: row, left: col, bottom: row, right: col, style });
    }
    if (runs.length === 0) return { ok: true, sheet, box: undefined, notes: [] };
    if (this.locksOf(sheet)?.guarded)
      return refusal([
        { cell: boxName(box), reason: "The file protects this sheet", why: "locked" },
      ]);
    const stepped = this.apply(
      runs.map((run) => ({
        type: "applyRangeFormat",
        sheet,
        range: rangeOf(run),
        format: {
          rows: 1,
          columns: 1,
          formats: [{ ...run.style.captured, numberFormat: textFormat }],
        },
      })),
    );
    const cells = this.read(sheet, box);
    const after = new Map<string, Written>();
    const marked = this.stylesIn(sheet, box);
    for (const run of runs)
      for (let row = run.top; row <= run.bottom; row++)
        after.set(cellName({ row, col }), {
          ...(this.written.get(`${sheet}!${cellName({ row, col })}`) ?? {
            value: valueOf(cells[row]?.[0]),
            styleOnly: true,
          }),
          dressed: undefined,
          style: marked({ row, col }).index,
        });
    this.remember({ sheet, box, after, readings: new Map(), stepped });
    return { ok: true, sheet, box, notes: [] };
  }

  /** How a cell looks, for what offers to change that. */
  look(sheet: number, at: CellPoint): CellLook {
    const shown = this.workbook.selectionFormatting(sheet, cellName(at));
    const { captured, format } = this.styleAt(sheet, at);
    // The engine's answer goes by the value where the cell says nothing.
    const align = captured.alignment.h?.toLowerCase();
    return {
      bold: shown.bold ?? false,
      italic: shown.italic ?? false,
      underline: captured.font.underline ?? false,
      textColor: isOrdinary(captured.font.color) ? undefined : (shown.textColor ?? undefined),
      // Without a fill it says white.
      fillColor: isUnfilled(captured.fill) ? undefined : (shown.fillColor ?? undefined),
      align: align === "left" || align === "center" || align === "right" ? align : undefined,
      number: numberLook(format),
    };
  }

  /** The cells to give a look: of whole rows and columns those in use, and some after them for what is to come. */
  private formatted(sheet: number, box: CellBox): CellBox {
    const rows = box.left === 0 && box.right === lastCol;
    const columns = box.top === 0 && box.bottom === lastRow;
    if (!rows && !columns) return box;
    const filled = this.filledTo(sheet);
    const [down, across] = rows && columns ? [0, 0] : [markedAhead, columnsAhead];
    return {
      ...box,
      bottom: columns ? Math.min(Math.max(filled.row, box.top) + down, lastRow) : box.bottom,
      right: rows ? Math.min(Math.max(filled.col, box.left) + across, lastCol) : box.right,
    };
  }

  /** The last row and column with something in them. Cells that only have a look would push them on each time. */
  private filledTo(sheet: number): CellPoint {
    const part = this.source.sheets[sheet]?.part;
    let known = this.filled.get(sheet);
    if (!known) {
      const lines = part === undefined ? [] : placedRows(this.source.text(part)).rows;
      const cells = lines.flatMap((line) => {
        const last = line.cells.findLast(
          ({ element }) => element.contentEnd > element.contentStart,
        );
        return last ? [last.at] : [];
      });
      const { bottom, right } = around(cells);
      this.filled.set(sheet, (known = { row: bottom, col: right }));
    }
    const latest = this.extents.get(sheet);
    if (latest) return latest;
    let { row, col } = known;
    for (const at of this.touched.get(sheet) ?? []) {
      const own = this.written.get(`${sheet}!${cellName(at)}`);
      if (!own || own.styleOnly || own.value.kind === "empty") continue;
      row = Math.max(row, at.row);
      col = Math.max(col, at.col);
    }
    this.extents.set(sheet, { row, col });
    return { row, col };
  }
  /** The same with what was entered. Forgotten at each step. */
  private readonly extents = new Map<number, CellPoint>();
  private readonly filled = new Map<number, CellPoint>();

  private format(sheet: number, selected: CellBox, wanted: LookChange | LookToggle): SheetResult {
    const change: LookChange =
      "toggle" in wanted
        ? { [wanted.toggle]: !this.look(sheet, wanted.as)[wanted.toggle] }
        : wanted;
    const box = this.formatted(sheet, selected);
    const refuse = (reason: string, why: RefusalWhy) =>
      refusal([{ cell: boxName(box), reason, why }]);
    if (this.locksOf(sheet)?.guarded) return refuse("The file protects this sheet", "locked");
    if (boxCells(box) > mostFormatted)
      return refuse("These are too many cells to format at once", "too-many");
    if (this.source.linked(this.source.workbookPart, "/styles").length === 0)
      return refuse("This workbook has no styles", "unsupported");
    // Each part of such text says for itself how it looks, and would stay as it is.
    const { bold, italic, underline, textColor } = change;
    const forText = [bold, italic, underline, textColor].some((one) => one !== undefined);
    if (
      forText &&
      boxCells(box) === 1 &&
      this.origin(sheet, { row: box.top, col: box.left }) === "rich"
    )
      return refuse("This text has several fonts, which only Excel can change", "unsupported");
    const boxes = this.shownRows(sheet, box);
    const ops = this.lookOps(sheet, boxes, change);
    if (change.decimals)
      for (const op of this.decimalOps(sheet, boxes, change.decimals)) ops.push(op);
    return this.giveLook(sheet, boxes, ops, change.numberFormat !== undefined);
  }

  private lookOps(sheet: number, boxes: readonly CellBox[], change: LookChange): object[] {
    const patch = stylePatch(change);
    const { numberFormat } = change;
    const format = numberFormat && formatChange(numberFormat);
    return boxes
      .flatMap((one) => this.blocks(one))
      .flatMap((one) => {
        const target = { sheet, range: rangeOf(one) };
        return [
          ...(patch ? [{ type: "patchRangeStyle", ...target, patch }] : []),
          ...(format ? [{ type: "setRangeNumberFormat", ...target, format }] : []),
        ];
      });
  }

  /** Has the engine change looks, and notes which cells have another one now. */
  private giveLook(
    sheet: number,
    boxes: readonly CellBox[],
    ops: object[],
    setsFormat: boolean,
  ): SheetResult {
    const none: SheetResult = { ok: true, sheet, box: undefined, notes: [] };
    if (ops.length === 0) return none;
    const before = boxes.map((one) => {
      const styles = this.stylesIn(sheet, one);
      // They are only read when they are asked for, and that has to be before they change.
      for (const { top: row, left: col } of this.blocks(one)) styles({ row, col });
      return styles;
    });
    const stepped = this.apply(ops);
    const after = new Map<string, Written>();
    for (const [index, one] of boxes.entries()) {
      const styles = this.stylesIn(sheet, one);
      for (const { at, cell } of this.points(sheet, one)) {
        const was = before[index]?.(at);
        const { index: style, format } = styles(at);
        if (!was) continue;
        const over = this.typedOver(sheet, at, was);
        // A format that typing had made is chosen from now on, though it looks the same.
        if (style === was.index && !(setsFormat && over)) continue;
        const chosen = !over || setsFormat || !sameFormat(format, was.format);
        if (!chosen && style !== null) this.goBy(style, over);
        const name = cellName(at);
        const own = this.written.get(`${sheet}!${name}`);
        // One that was emptied and had no look is as unused as one nobody touched.
        const dressed = !own || own.dressed || (own.value.kind === "empty" && !own.style);
        const kept = own ?? { value: valueOf(cell), styleOnly: true };
        after.set(name, { ...kept, style, chosen, dressed });
      }
    }
    if (!stepped && after.size === 0) return none;
    this.formattedSheets.add(sheet);
    const box = around(boxes.flatMap(cornersOf));
    this.remember({ sheet, box, after, readings: new Map(), stepped });
    return { ok: true, sheet, box, notes: [] };
  }

  /** The rows of a box without those a filter hides: what is done to filtered rows is meant for the ones on show. */
  private shownRows(sheet: number, box: CellBox): CellBox[] {
    const locks = this.locksOf(sheet);
    const { filters = [] } = locks ?? {};
    const out = (row: number) =>
      filters.some(({ top, bottom }) => row > top && row <= bottom) &&
      locks?.hiddenRows({ ...box, top: row, bottom: row });
    if (!filters.some(({ top, bottom }) => top < box.bottom && bottom >= box.top)) return [box];
    const rows: CellPoint[] = [];
    for (let row = box.top; row <= box.bottom; row++)
      if (!out(row)) rows.push({ row, col: box.left });
    return columnRuns(rows).map((run) => ({ ...run, right: box.right }));
  }

  /** The engine takes so many cells at a time. */
  private blocks(box: CellBox): CellBox[] {
    const blocks: CellBox[] = [];
    const rows = this.blockRows(box);
    for (let { top } = box; top <= box.bottom; top += rows)
      blocks.push({ ...box, top, bottom: Math.min(top + rows - 1, box.bottom) });
    return blocks;
  }

  private decimalOps(sheet: number, boxes: readonly CellBox[], by: 1 | -1): object[] {
    // Numbers without a format of their own all get as many decimals as the first of them that has any.
    let shown: number | undefined;
    const cells = new Map<number | null, { format: NumberFormat; at: CellPoint[] }>();
    for (const box of boxes) {
      const styles = this.stylesIn(sheet, box);
      for (const { at, cell } of this.points(sheet, box)) {
        const { index, format } = styles(at);
        const group = cells.get(index);
        if (group) group.at.push(at);
        else cells.set(index, { format, at: [at] });
        if (cell.value.kind === "number" && formatKind(format) === "general")
          shown ??= /[.,](\d+)/.exec(cell.displayText)?.[1]?.length;
      }
    }
    return [...cells.values()].flatMap((group) => {
      const format = withDecimals(group.format, by, shown ?? 0);
      if (!format) return [];
      return columnRuns(group.at)
        .flatMap((run) => this.blocks(run))
        .map((run) => ({
          type: "setRangeNumberFormat",
          sheet,
          range: rangeOf(run),
          format: formatChange(format),
        }));
    });
  }

  private choose(sheet: number, boxes: readonly CellBox[], to: Way): SheetResult {
    const change = this.done.findLast((one) => one.sheet === sheet && one.readings.size > 0);
    const pending = [...(change?.readings ?? [])].flatMap(([cell, { at, reading }]): Pending[] => {
      const choice = reading.others.find((one) => one.as === to.as && one.way === to.way);
      if (!choice || !boxes.some((box) => inBox(at, box))) return [];
      // Something else was entered in it since.
      if (this.written.get(`${sheet}!${cell}`) !== change?.after.get(cell)) return [];
      const { others, ...first } = reading;
      const rest = [first, ...others.filter((one) => one !== choice)];
      return [{ at, reading: { ...choice, others: rest } }];
    });
    if (pending.length === 0) return { ok: true, sheet, box: undefined, notes: [] };
    return this.write(sheet, around(pending.map((one) => one.at)), pending, new Map());
  }

  private put(sheet: number, cells: readonly PutCell[]): SheetResult {
    const pending = cells.map(({ at, value, look }): Pending => {
      const reading = settled(value);
      return { at, reading, put: true, ...(look ? { look } : {}) };
    });
    if (pending.length === 0) return { ok: true, sheet, box: undefined, notes: [] };
    return this.write(sheet, around(cells.map((one) => one.at)), pending, new Map());
  }

  private applySize({ sheet, axis, index, size }: SizeCommand): boolean {
    if (size === undefined) return false;
    return this.apply([
      axis === "column"
        ? { type: "setColWidth", sheet, col: index, width: size }
        : { type: "setRowHeight", sheet, row: index, height: size },
    ]);
  }

  private resize(command: SizeCommand) {
    const { sheet, axis, index } = command;
    const stepped = this.applySize(command);
    const at = axis === "column" ? { row: 0, col: index } : { row: index, col: 0 };
    // A step of the engine's own history, so it has to be one here as well.
    this.remember({ sheet, box: boxOf(at), after: new Map(), readings: new Map(), stepped });
    return { ok: true as const, sheet, box: undefined, notes: [] };
  }

  private forget(): void {
    this.lowest.clear();
    this.extents.clear();
  }

  private step(from: Change[], to: Change[]): SheetResult {
    this.forget();
    const change = from.pop();
    if (!change) return { ok: true, sheet: 0, box: undefined, notes: [] };
    const back = from === this.done;
    const before = this.waiting;
    this.waits = change.waited[back ? 0 : 1];
    if (change.stepped && back) this.workbook.undo();
    else if (change.stepped) this.workbook.redo();
    to.push(change);
    for (const [cell, state] of back ? change.before : change.after) {
      const key = `${change.sheet}!${cell}`;
      if (state) this.written.set(key, state);
      else this.written.delete(key);
    }
    this.workOut();
    const stopped = [...this.waiting.keys()].filter((key) => !before.has(key));
    return {
      ok: true,
      sheet: change.sheet,
      box: change.box,
      notes: this.waitingNotes(stopped),
    };
  }

  /** Tells whether the engine made a step to undo of it. */
  private apply(ops: unknown[]): boolean {
    const { undoDepth } = this.workbook.historyState();
    this.workbook.applyOps(ops);
    return this.workbook.historyState().undoDepth > undoDepth;
  }

  /** Has the engine work out again what it can work out too early. Gives the formulas whose result is not sure. */
  private workOut(): string[] {
    const { formulas } = this.engine;
    const file = (this.special ??= [...formulas.values()].filter(
      ({ uses }) => uses.late || uses.chance,
    ));
    const typed = this.typedNodes();
    const nodes: FormulaNode[] = [
      ...file.filter((node) => !node.kept && !this.replaced(node)),
      ...typed.filter(({ uses }) => uses.late || uses.chance),
    ];
    if (nodes.length === 0) return [];
    const late = nodes.filter(({ uses }) => uses.late);
    const chances = nodes.filter(({ uses }) => uses.chance);
    const random = this.following(typed, true)(chances);
    const unsure = workOutLate(this.workbook, late, random, chances.length > 0);
    if (random.size === 0) return unsure.map(nodeKey);
    // The file keeps the random numbers it has, which are others than the engine has now.
    const changed = new Set<FormulaNode>([...typed, ...this.reached(this.writtenPlaces())]);
    return [...unsure, ...[...random].filter((node) => changed.has(node))].map(nodeKey);
  }
  private special: readonly KnownFormula[] | undefined;

  private remember(change: Omit<Change, "before" | "waited">, waits = this.waits): void {
    this.forget();
    const before = new Map<string, Written | undefined>();
    for (const [cell, written] of change.after) {
      const key = `${change.sheet}!${cell}`;
      before.set(cell, this.written.get(key));
      this.written.set(key, written);
    }
    this.done.push({ ...change, before, waited: [this.waits, waits] });
    this.waits = waits;
    this.undone.length = 0;
  }

  /** Writes what goes over several cells at once. None of them may be out of sight. */
  private writeAll(
    sheet: number,
    box: CellBox,
    pending: readonly Pending[],
    contexts: ReadonlyMap<number, ReadingContext>,
  ): SheetResult {
    const locks = this.locksOf(sheet);
    const hidden = boxCells(box) > 1 ? pending.filter(({ at }) => locks?.hidden(at)) : [];
    if (hidden.length > 0)
      return refusal(
        hidden.map(({ at }) => ({
          cell: cellName(at),
          reason: "This cell is hidden",
          why: "hidden-cells",
        })),
      );
    return this.write(sheet, box, pending, contexts);
  }

  /** A formula with its tables spelled as in a file, or as it is where that cannot be: it is refused then. */
  private withTables(one: Pending): Pending {
    const { value } = one.reading;
    if (value.kind !== "formula") return one;
    const tight = tightCalls(value.formula);
    const formula = withTablesSpelled(tight, this.tables) ?? tight;
    return formula === value.formula
      ? one
      : { ...one, reading: { ...one.reading, value: { ...value, formula } } };
  }

  private problemOf(formula: string): string | undefined {
    return withTablesSpelled(formula, this.tables) === undefined
      ? "Excel cannot read a reference to a table here"
      : formulaProblem(formula);
  }

  /** Checks everything first, then writes it as one step to undo. Any refusal means nothing is written. */
  private write(
    sheet: number,
    box: CellBox,
    pending: readonly Pending[],
    contexts: ReadonlyMap<number, ReadingContext>,
  ): SheetResult {
    if (pending.length === 0) return { ok: true, sheet, box: undefined, notes: [] };
    const rules = this.rulesOf(sheet);
    const read = this.reader(sheet, pending);
    const refused: Refusal[] = [];
    const unchecked: { at: CellPoint; reading: Reading; reason: string }[] = [];
    const cells = pending.map((given): Pending => {
      const one = this.withTables(given);
      const { value } = one.reading;
      if (value.kind === "formula" && needsArrayMark(value.formula, this.names(sheet)) === true) {
        refused.push({
          cell: cellName(one.at),
          reason: "Formulas that work on several cells at once cannot be saved for Excel yet",
          why: "array-formula",
        });
        return one;
      }
      const rule = ruleAt(rules, one.at);
      if (!rule) return one;
      const context = contexts.get(one.at.col) ?? { region: this.region };
      const verdict = checkRule(rule, one, read, context);
      if (verdict.kind === "refused") {
        refused.push({ cell: cellName(one.at), reason: verdict.reason, why: "data-rule" });
        return one;
      }
      if (verdict.kind === "unchecked")
        unchecked.push({ at: one.at, reading: verdict.reading, reason: verdict.reason });
      return one.put ? one : { ...one, reading: verdict.reading };
    });
    const styles = this.stylesIn(sheet, box);
    const locks = this.locksOf(sheet);
    for (const { at, reading } of cells) {
      const { protection } = styles(at).captured;
      const locked = locks && lockReason(locks, at, protection?.locked === false);
      const { value } = reading;
      if (locked) refused.push({ cell: cellName(at), ...locked });
      else if (value.kind === "formula") {
        const reason = this.problemOf(value.formula);
        if (reason !== undefined) refused.push({ cell: cellName(at), reason, why: "formula" });
      }
    }
    if (refused.length > 0) return refusal(refused);

    const readings = new Map<string, { at: CellPoint; reading: Reading }>();
    const fresh = new Map<string, FreshStyle>();
    const chosen = new Set<string>();
    const placed = cells.map(({ at, reading, style: given, chosen: brought, put, look }) => {
      const wanted =
        put || look
          ? this.styleWith(styles(at), look)
          : given === undefined
            ? this.styleFor(sheet, at, styles(at), reading)
            : given;
      // Typing leaves a chosen format chosen for as long as it does not bring one of its own.
      const typed = !put && !look && given === undefined;
      if (typed ? wanted === styles(at).index && this.isChosen(sheet, at) : brought)
        chosen.add(cellName(at));
      if (reading.others.length > 0) readings.set(cellName(at), { at, reading });
      if (typeof wanted !== "object" || wanted === null) return { at, reading, style: wanted };
      const known = fresh.get(wanted.key);
      if (known) known.cells.push(at);
      else fresh.set(wanted.key, { ...wanted, cells: [at] });
      return { at, reading, style: wanted.base.index, key: wanted.key };
    });
    const changed = new Map(
      placed.map(({ at, reading: { value } }) => [cellName(at), { value, style: null }]),
    );
    const steps = (waiting: Waiting) => [
      ...this.emptied(waiting, sheet, changed),
      ...this.givenBack(waiting, sheet, changed),
      ...placed.map(({ at, reading: { value }, style }) => ({
        type: "setCell",
        sheet,
        at,
        cell: {
          ...(waiting.has(`${sheet}!${cellName(at)}`)
            ? { value: { kind: "empty" } }
            : value.kind === "formula"
              ? { value: { kind: "empty" }, formula: value.formula }
              : { value }),
          ...(style === null ? {} : { style }),
        },
      })),
      // The engine makes a style only by formatting cells, so a new one comes with the values, in the same step.
      ...[...fresh.values()].flatMap((one) =>
        columnRuns(one.cells).map((run) => ({
          type: "applyRangeFormat",
          sheet,
          range: rangeOf(run),
          format: { rows: 1, columns: 1, formats: [one.format] },
        })),
      ),
    ];
    let { waits, check } = this.waitingAfter(sheet, changed);
    let stepped = this.apply(steps(waits.all));
    // Whether a result can be trusted shows only once it is there. If not, the step is made anew without it.
    for (;;) {
      // A formula replaced in this step has nothing more to do with the one the file has there.
      const { unsure, more } = this.withWritten(sheet, changed, () => ({
        unsure: this.workOut(),
        more: this.doubtful(check),
      }));
      for (const key of unsure) if (!waits.all.has(key)) more.add(key);
      if (more.size === 0) break;
      const doubts = new Set([...waits.doubted, ...more]);
      ({ waits, check } = this.waitingAfter(sheet, changed, doubts));
      if (stepped) this.workbook.undo();
      stepped = this.apply(steps(waits.all));
    }
    for (const [
      key,
      {
        base,
        whole,
        over,
        cells: [first],
      },
    ] of fresh) {
      if (!first) continue;
      const made = this.styleAt(sheet, first).index;
      this.styles.set(key, made);
      if (over !== undefined) {
        if (made !== null && over) this.goBy(made, over);
        continue;
      }
      if (made !== null && !whole) this.madeFrom.set(made, base.index);
      this.captured.set(base.index, base);
    }
    const after = new Map(
      placed.map(({ at, reading, style, key }): [string, Written] => [
        cellName(at),
        {
          value: reading.value,
          style: key === undefined ? style : (this.styles.get(key) ?? null),
          ...(chosen.has(cellName(at)) ? { chosen: true } : {}),
        },
      ]),
    );
    const stopped = [...waits.all.keys()].filter((key) => !this.waiting.has(key));
    this.remember({ sheet, box, after, readings, stepped }, waits);
    return {
      ok: true,
      sheet,
      box,
      notes: [
        ...notesOf([...readings.values()]),
        ...uncheckedNotes(unchecked),
        ...this.waitingNotes(stopped),
      ],
    };
  }

  /** Empties the cells that start to wait, so that no result is shown that no longer holds. */
  private emptied(waiting: Waiting, on?: number, changed?: ReadonlyMap<string, Written>) {
    const cells = [...waiting.keys()].flatMap((key) => {
      const [sheetText = "", cell = ""] = key.split("!");
      const sheet = Number(sheetText);
      if (this.waiting.has(key) || (sheet === on && changed?.has(cell))) return [];
      const own = this.written.get(key);
      const box =
        (own && !own.styleOnly ? undefined : this.engine.formulas.get(key)?.box) ?? parseBox(cell);
      if (!box) return [];
      const styles = this.stylesIn(sheet, box);
      const points: { sheet: number; at: CellPoint; style: number | null }[] = [];
      for (let row = box.top; row <= box.bottom; row++)
        for (let col = box.left; col <= box.right; col++)
          points.push({ sheet, at: { row, col }, style: styles({ row, col }).index });
      return points;
    });
    return cells.map(({ sheet, at, style }) => ({
      type: "setCell",
      sheet,
      at,
      cell: { value: { kind: "empty" }, ...(style === null ? {} : { style }) },
    }));
  }

  /** Gives the engine the formulas that no longer wait. */
  private givenBack(waiting: Waiting, sheet: number, changed: ReadonlyMap<string, Written>) {
    return [...this.waiting].flatMap(([key, formula]) => {
      const [on = "", cell = ""] = key.split("!");
      const at = parseCell(cell);
      if (!at || waiting.has(key) || (Number(on) === sheet && changed.has(cell))) return [];
      const style = this.styleAt(Number(on), at).index;
      return [
        {
          type: "setCell",
          sheet: Number(on),
          at,
          cell: { value: { kind: "empty" }, formula, ...(style === null ? {} : { style }) },
        },
      ];
    });
  }

  /** Tells what is left to Excel now, and on which sheet it starts. */
  get left(): { readonly sheet: number; readonly notes: readonly SheetNote[] } {
    const keys = [...this.waiting.keys()];
    return { sheet: Number(keys[0]?.split("!")[0] ?? 0), notes: this.waitingNotes(keys) };
  }

  private waitingNotes(keys: readonly string[]): SheetNote[] {
    const [first] = keys;
    if (first === undefined) return [];
    const [sheet = "", cell = ""] = first.split("!");
    const box = this.engine.formulas.get(first)?.box ?? parseBox(cell);
    const name = this.source.sheets[Number(sheet)]?.name;
    return box
      ? [
          {
            kind: "waiting",
            boxes: [box],
            box,
            cells: keys.length,
            as: "formula",
            label: name === undefined ? cell : `${name}!${cell}`,
            others: [],
          },
        ]
      : [];
  }

  /** The cell's style with the reading's format and text mark, or how to make it. Nothing else about it changes. */
  private styleFor(
    sheet: number,
    at: CellPoint,
    current: CellStyle,
    reading: ReadingChoice,
  ): number | null | Omit<FreshStyle, "cells"> {
    if (reading.value.kind === "empty") return current.index;
    const quoted = reading.value.kind === "text" && reading.protect === true;
    const over = this.typedOver(sheet, at, current);
    if (over && !this.madeFrom.has(current.index ?? -1)) {
      const format = reading.format ?? over.format;
      const quote = quoted && formatKind(format) !== "text";
      const wanted = this.styleWith(current, { format, quote });
      const own = sameFormat(format, over.format) && quote === over.quote;
      if (typeof wanted === "object" && wanted !== null)
        return { ...wanted, over: own ? null : over };
      if (wanted !== null && !own) this.goBy(wanted, over);
      return wanted;
    }
    const base = over ? this.unmade(current) : current;
    const format = reading.format ?? base.format;
    const quote = quoted && formatKind(format) !== "text";
    if (sameFormat(format, base.format) && quote === (base.captured.quotePrefix ?? false))
      return base.index;
    const key = JSON.stringify([base.index, format, quote]);
    const known = this.styles.get(key);
    if (known !== undefined) return known;
    return { key, base, format: { ...base.captured, numberFormat: format, quotePrefix: quote } };
  }

  /** The cell's style with this look, or how to make it. */
  private styleWith(
    base: CellStyle,
    look: Look | undefined,
  ): number | null | Omit<FreshStyle, "cells"> {
    if (!look) return base.index;
    const whole = "whole" in look;
    const { captured } = base;
    const format: Captured = whole
      ? look.whole
      : { ...captured, numberFormat: look.format, quotePrefix: look.quote };
    const same = whole
      ? JSON.stringify(format) === JSON.stringify(captured)
      : sameFormat(look.format, base.format) && look.quote === (captured.quotePrefix ?? false);
    if (same) return base.index;
    const key = JSON.stringify(["put", whole ? null : base.index, format]);
    const known = this.styles.get(key);
    return known !== undefined ? known : { key, base, format, whole };
  }

  /** The style a cell had before reading its input gave it a format. */
  private unmade(style: CellStyle): CellStyle {
    if (style.index === null || !this.madeFrom.has(style.index)) return style;
    return this.captured.get(this.madeFrom.get(style.index) ?? null) ?? style;
  }

  /** What typing over a cell goes by, unless that is the format it shows. */
  private typedOver(sheet: number, at: CellPoint, style: CellStyle): TypedOver | undefined {
    if (style.index === null || this.isChosen(sheet, at)) return undefined;
    if (!this.madeFrom.has(style.index)) return this.underneath.get(style.index);
    const { format, captured } = this.unmade(style);
    return { format, quote: captured.quotePrefix ?? false };
  }

  private typedFormat(sheet: number, at: CellPoint, style: CellStyle): NumberFormat {
    return this.typedOver(sheet, at, style)?.format ?? style.format;
  }

  private goBy(style: number, over: TypedOver): void {
    if (!this.madeFrom.has(style)) this.underneath.set(style, over);
  }

  private isChosen(sheet: number, at: CellPoint): boolean {
    return this.written.get(`${sheet}!${cellName(at)}`)?.chosen ?? false;
  }

  private context(sheet: number, at: CellPoint): ReadingContext {
    const own = this.typedFormat(sheet, at, this.styleAt(sheet, at));
    const top = Math.max(0, at.row - 200);
    const bottom = Math.min(lastRow, at.row + 50);
    const box = { top, left: at.col, bottom, right: at.col };
    const cells = this.read(sheet, box);
    const styles = this.stylesIn(sheet, box);
    const near: (ColumnCell & { distance: number })[] = [];
    for (const [index, [cell] = []] of cells.entries()) {
      const row = top + index;
      if (!cell || row === at.row || cell.formula !== null || cell.value.kind === "empty") continue;
      near.push({
        value: valueOf(cell),
        format: styles({ row, col: at.col }).format,
        // The cells above come first: a table grows downwards.
        distance: row < at.row ? at.row - row : 1_000 + row - at.row,
      });
    }
    near.sort((a, b) => a.distance - b.distance);
    const isText = (row: number) =>
      row >= top && formatKind(styles({ row, col: at.col }).format) === "text";
    // A column marked as text goes on below the cells that carry the mark, as it does in Excel.
    const marked =
      formatKind(own) === "general" &&
      ((isText(at.row - 1) && isText(at.row - 2)) ||
        (at.row > Math.max(this.usedTo(sheet), 0) && this.isMarked(sheet, at.col)));
    return {
      region: this.region,
      date1904: this.source.date1904,
      format: marked ? textFormat : own,
      ...existingEvidence(near),
      ...(this.year === undefined ? {} : { year: this.year }),
    };
  }

  private styleAt(sheet: number, at: CellPoint): CellStyle {
    return this.stylesIn(sheet, boxOf(at))(at);
  }

  private stylesIn(sheet: number, box: CellBox): (at: CellPoint) => CellStyle {
    const width = box.right - box.left + 1;
    const rows = this.blockRows(box);
    // Taken before anything is written, but only where it is asked for: some boxes are mostly empty.
    const parts = new Map<number, ReturnType<WorkbookHandle["captureFormat"]>>();
    const block = (index: number) => {
      const known = parts.get(index);
      if (known) return known;
      const top = box.top + index * rows;
      const bottom = Math.min(top + rows - 1, box.bottom);
      const part = this.workbook.captureFormat(sheet, boxName({ ...box, top, bottom }));
      parts.set(index, part);
      return part;
    };
    return (at) => {
      const down = at.row - box.top;
      const part = block(Math.floor(down / rows));
      const index = (down % rows) * width + at.col - box.left;
      const captured = part?.formats[index] as Captured | undefined;
      if (!captured) throw new Error(`The workbook has no format for ${cellName(at)}`);
      return {
        index: part?.sourceStyles?.[index] ?? null,
        captured,
        format: (captured.numberFormat as NumberFormat | null) ?? general,
      };
    };
  }

  private read(sheet: number, box: CellBox): XlsxCellRead[][] {
    const rows: XlsxCellRead[][] = [];
    for (let top = box.top; top <= box.bottom; top += this.blockRows(box)) {
      const bottom = Math.min(top + this.blockRows(box) - 1, box.bottom);
      const result = this.workbook.readCells({
        ranges: [this.target(sheet, { ...box, top, bottom })],
      });
      if (!result.ok) throw new Error(result.failure.message);
      rows.push(...(result.ranges[0]?.cells ?? []));
    }
    if (!this.engine.anyKept && this.waiting.size === 0) return rows;
    // The engine holds only the result of these, or nothing. The formula is still there.
    return rows.map((row, down) =>
      row.map((cell, across) => {
        const at = { row: box.top + down, col: box.left + across };
        const formula = this.hiddenFormula(`${sheet}!${cellName(at)}`);
        return formula === undefined ? cell : { ...cell, formula };
      }),
    );
  }

  private hiddenFormula(key: string): string | undefined {
    const waits = this.waiting.get(key);
    const own = this.written.get(key);
    if (waits !== undefined || (own && !own.styleOnly)) return waits;
    const known = this.engine.formulas.get(key);
    return known?.kept === true ? known.text() : undefined;
  }

  private points(sheet: number, box: CellBox): { at: CellPoint; cell: XlsxCellRead }[] {
    return this.read(sheet, box).flatMap((row, down) =>
      row.map((cell, across) => ({ at: { row: box.top + down, col: box.left + across }, cell })),
    );
  }

  private blockRows(box: CellBox): number {
    return Math.max(1, Math.floor(blockCells / (box.right - box.left + 1)));
  }

  /** The last row in use. Rows where only a look was given here do not count: nothing goes on below those. */
  private usedTo(sheet: number): number {
    const known = this.lowest.get(sheet);
    if (known !== undefined) return known;
    if (!this.formattedSheets.has(sheet)) return this.usedBox(sheet)?.bottom ?? -1;
    let bottom = this.openedTo[sheet] ?? -1;
    const prefix = `${sheet}!`;
    for (const [key, own] of this.written) {
      if (own.dressed || !key.startsWith(prefix) || (own.value.kind === "empty" && !own.style))
        continue;
      bottom = Math.max(bottom, parseCell(key.slice(prefix.length))?.row ?? -1);
    }
    bottom = Math.min(bottom, this.usedBox(sheet)?.bottom ?? -1);
    this.lowest.set(sheet, bottom);
    return bottom;
  }
  /** Forgotten at each step. */
  private readonly lowest = new Map<number, number>();

  private usedBox(sheet: number): CellBox | undefined {
    return this.workbook.selectionData(sheet, 0, 0, "usedRange").usedRange ?? undefined;
  }

  private within(sheet: number, box: CellBox): CellBox | undefined {
    const used = this.usedBox(sheet);
    if (!used) return undefined;
    const cut = {
      top: Math.max(box.top, used.top),
      left: Math.max(box.left, used.left),
      bottom: Math.min(box.bottom, used.bottom),
      right: Math.min(box.right, used.right),
    };
    return cut.top > cut.bottom || cut.left > cut.right ? undefined : cut;
  }

  private target(sheet: number, box: CellBox) {
    const sheetId = this.workbook.sheetInfo().sheetIds[sheet];
    if (sheetId === undefined) throw new Error(`The workbook has no sheet ${sheet}`);
    return {
      sheetId,
      range: {
        kind: "rowCol" as const,
        start: { row: box.top, col: box.left },
        end: { row: box.bottom, col: box.right },
      },
    };
  }

  private rulesOf(sheet: number): readonly CellRule[] {
    const known = this.rules.get(sheet);
    if (known) return known;
    const part = this.source.sheets[sheet]?.part;
    const rules = part === undefined ? [] : readRules(this.source.text(part));
    this.rules.set(sheet, rules);
    return rules;
  }

  private locksOf(sheet: number): SheetLocks | undefined {
    const known = this.locks.get(sheet);
    const part = this.source.sheets[sheet]?.part;
    if (known || part === undefined) return known;
    const arrays = [...this.engine.formulas.values()].flatMap((one) =>
      one.sheet === sheet && boxCells(one.box) > 1 ? [one.box] : [],
    );
    const locks = readLocks(this.source, part, arrays);
    this.locks.set(sheet, locks);
    return locks;
  }

  /** Reads the cells a rule names, with what is about to be written in them. Relative references move with the cell in Excel, so only fixed ones are read. */
  private reader(sheet: number, pending: readonly Pending[] = []) {
    const known = new Map<string, readonly ListedValue[] | undefined>();
    return (reference: string): readonly ListedValue[] | undefined => {
      if (!known.has(reference)) known.set(reference, this.listed(sheet, reference, pending));
      return known.get(reference);
    };
  }

  private listed(
    sheet: number,
    reference: string,
    pending: readonly Pending[],
    depth = 0,
  ): readonly ListedValue[] | undefined {
    const match =
      /^(?:(?:'((?:[^']|'')+)'|([^'!:()\s]+))!)?(\$[A-Z]+\$\d+(?::\$[A-Z]+\$\d+)?)$/i.exec(
        reference.replace(/^=/, ""),
      );
    if (!match) {
      if (depth > 0 || !/^[\p{L}_\\][\p{L}\p{N}_.]*$/u.test(reference)) return undefined;
      const names = this.workbook
        .listDefinedNames()
        .items.filter((one) => one.name.toLowerCase() === reference.toLowerCase());
      const name =
        names.find((one) => one.scope === sheet) ?? names.find((one) => one.scope === null);
      return name && this.listed(sheet, name.refersTo, pending, 1);
    }
    const title = match[1]?.replaceAll("''", "'") ?? match[2];
    const names = this.workbook.sheetInfo().sheetNames;
    const from =
      title === undefined
        ? sheet
        : names.findIndex((name) => name.toLowerCase() === title.toLowerCase());
    const box = parseBox(match[3] ?? "");
    if (from < 0 || !box) return undefined;
    const coming = from === sheet ? pending.filter(({ at }) => inBox(at, box)) : [];
    // What a new formula comes to is not known yet.
    if (coming.some(({ reading }) => reading.value.kind === "formula")) return undefined;
    const next = coming.map(({ input, reading: { value, format, label } }) => ({
      value,
      shown: value.kind === "text" ? value.value : (input ?? label).trim(),
      ...(format ? { format } : {}),
    }));
    const used = this.within(from, box);
    if (!used) return next;
    const over = new Set(coming.map(({ at }) => pointKey(at)));
    const styles = this.stylesIn(from, used);
    const there = this.points(from, used).filter(({ at }) => !over.has(pointKey(at)));
    return [
      ...there.map(({ at, cell }) => ({
        value: cell.formula === null ? valueOf(cell) : resultOf(cell),
        shown: cell.displayText,
        format: styles(at).format,
      })),
      ...next,
    ];
  }
}

const cornersOf = (box: CellBox): readonly CellPoint[] => [
  { row: box.top, col: box.left },
  { row: box.bottom, col: box.right },
];

function rangeOf(box: CellBox) {
  return { start: { row: box.top, col: box.left }, end: { row: box.bottom, col: box.right } };
}

/** Cells one under another as one range, so that a pasted column is formatted at once. */
function columnRuns(cells: readonly CellPoint[]): CellBox[] {
  const runs: CellBox[] = [];
  const sorted = cells.toSorted((a, b) => a.col - b.col || a.row - b.row);
  for (const at of sorted) {
    const last = runs.at(-1);
    if (last && last.left === at.col && last.bottom === at.row - 1)
      runs[runs.length - 1] = { ...last, bottom: at.row };
    else runs.push(boxOf(at));
  }
  return runs;
}

function blockBox(at: CellPoint, rows: number, columns: number): CellBox | undefined {
  const bottom = at.row + rows - 1;
  const right = at.col + columns - 1;
  return bottom > lastRow || right > lastCol || rows < 1 || columns < 1
    ? undefined
    : { top: at.row, left: at.col, bottom, right };
}

const widthOf = (rows: readonly (readonly unknown[])[]): number =>
  rows.reduce((most, row) => Math.max(most, row.length), 0);

function outside(at: CellPoint): SheetResult {
  return refusal([
    { cell: cellName(at), reason: "The sheet ends before the data does", why: "sheet-edge" },
  ]);
}

export function refusal(refused: readonly Refusal[]): SheetResult {
  return { ok: false, refused: refused.slice(0, 20), count: refused.length };
}

/** What the engine shows for a formula, which may be nothing. */
function engineValue(rows: readonly (readonly XlsxCellRead[])[]): CellValue {
  const cell = rows[0]?.[0];
  return cell ? resultOf(cell) : { kind: "empty" };
}

function styleCount(styles: string): number {
  const list = child(styles, rootElement(styles), "cellXfs");
  return list ? [...children(styles, list.contentStart, list.contentEnd)].length : 0;
}

function valueOf(cell: XlsxCellRead | undefined): CellValue {
  if (!cell) return { kind: "empty" };
  return cell.formula === null ? resultOf(cell) : { kind: "formula", formula: cell.formula };
}

function resultOf({ value }: XlsxCellRead): CellValue {
  return value;
}

/** A value that is what it is, with nothing to choose. */
function settled(value: CellValue): Reading {
  const label =
    "value" in value ? String(value.value) : value.kind === "formula" ? `=${value.formula}` : "";
  const as = value.kind === "bool" ? "logical" : value.kind;
  const protect = value.kind === "text" && excelWouldConvert(value.value);
  return { as, value, label, others: [], ...(protect ? { protect } : {}) };
}

/** Days between the two dates that files count from. */
const days1904 = 1462;
const maybeDate = "The files count days differently, and this may be one";

/** Reads what an agent or a program said outright, or tells why it cannot be. */
function settle(value: SetValue, context: ReadingContext, date1904: boolean): Reading | string {
  if (value === null) return settled({ kind: "empty" });
  if (typeof value === "string") return readTyped(value, context);
  if ("text" in value) return settled({ kind: "text", value: value.text });
  if ("logical" in value) return settled({ kind: "bool", value: value.logical });
  if ("error" in value) return settled({ kind: "error", value: value.error });
  if ("formula" in value)
    return settled({ kind: "formula", formula: value.formula.replace(/^=/, "") });
  const kind = formatKind(context.format ?? general);
  if ("number" in value) {
    if (!Number.isFinite(value.number)) return "Not a number a cell can hold";
    if (value.format) {
      const days = date1904 ? showsDays(value.format) : false;
      if (days === undefined) return maybeDate;
      const number = value.number - (days ? days1904 : 0);
      if (days && number < 0) return "Not a date a cell can hold";
      return { ...settled({ kind: "number", value: number }), format: value.format };
    }
    const shows = kind === "general" || kind === "number" || kind === "percent";
    return {
      ...settled({ kind: "number", value: value.number }),
      ...(shows ? {} : { format: general }),
    };
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.date);
  const serial =
    parts &&
    dateSerial(
      { year: Number(parts[1]), month: Number(parts[2]), day: Number(parts[3]) },
      date1904,
    );
  if (serial === undefined || serial === null)
    return "Not a date a cell can hold; write 2026-03-04";
  return {
    ...settled({ kind: "number", value: serial }),
    as: "date",
    label: value.date,
    ...(kind === "date" ? {} : { format: context.dateFormat ?? custom("d mmm yyyy") }),
  };
}

function notesOf(cells: readonly { at: CellPoint; reading: Reading }[]): SheetNote[] {
  const groups = new Map<string, { at: CellPoint; reading: Reading }[]>();
  for (const one of cells) {
    const { reading, at } = one;
    const ways = [reading, ...reading.others].map((one) => `${one.as} ${one.way ?? ""}`);
    const key = [at.col, ...ways].join("|");
    const group = groups.get(key);
    if (group) group.push(one);
    else groups.set(key, [one]);
  }
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (!first) return [];
    const { as, label, others } = first.reading;
    return [
      {
        kind: "reading" as const,
        ...placeOf(group),
        cells: group.length,
        as,
        label,
        others: others.map((other) => ({
          as: other.as,
          ...(other.way === undefined ? {} : { way: other.way }),
          label: other.label,
        })),
      },
    ];
  });
}

function uncheckedNotes(
  cells: readonly { at: CellPoint; reading: Reading; reason: string }[],
): SheetNote[] {
  const groups = new Map<string, (typeof cells)[number][]>();
  for (const one of cells) groups.set(one.reason, [...(groups.get(one.reason) ?? []), one]);
  return [...groups].map(([reason, group]) => ({
    kind: "unchecked",
    ...placeOf(group),
    cells: group.length,
    as: group[0]?.reading.as ?? "text",
    label: group[0]?.reading.label ?? "",
    others: [],
    reason,
  }));
}

/** Whether two cells hold the same: what was entered, or what the formula says. */
export function sameContent(a: CellValue, b: CellValue): boolean {
  return contentKey(a) === contentKey(b);
}

function contentKey(value: CellValue): string {
  if (value.kind === "formula") return `=${value.formula}`;
  return "value" in value ? `${value.kind} ${value.value}` : "";
}

function put<K>(lines: Map<K, Map<number, string>>, line: K, place: number, key: string) {
  const known = lines.get(line);
  if (known) known.set(place, key);
  else lines.set(line, new Map([[place, key]]));
}

function placeOf(group: readonly { readonly at: CellPoint }[]): Pick<SheetNote, "boxes" | "box"> {
  const cells = group.map((one) => one.at);
  return { boxes: columnRuns(cells), box: around(cells) };
}

function around(cells: readonly CellPoint[]): CellBox {
  let box = { top: lastRow, left: lastCol, bottom: 0, right: 0 };
  for (const { row, col } of cells)
    box = {
      top: Math.min(box.top, row),
      left: Math.min(box.left, col),
      bottom: Math.max(box.bottom, row),
      right: Math.max(box.right, col),
    };
  return box;
}
