import {
  type CapturedCellFormat,
  translateFormulasOn,
  type WorkbookHandle,
  type XlsxCellRead,
  type XlsxEditStep,
} from "@betteroffice/xlsx";

import type { CellValue, Reading, ReadingChoice, ReadingContext } from "./choices.ts";
import { blockEvidence, type ColumnCell, existingEvidence, mergeEvidence } from "./column.ts";
import { dateSerial, serialDate } from "./dates.ts";
import { type FillHow, fillLine } from "./fill.ts";
import { custom, formatKind, general, type NumberFormat, textFormat } from "./formats.ts";
import { needsArrayMark } from "./formulas.ts";
import { plain } from "./numbers.ts";
import { openPackage, type WorkbookPackage } from "./package.ts";
import { excelWouldConvert, readTyped } from "./reading.ts";
import {
  boxCells,
  boxName,
  type CellBox,
  cellName,
  type CellPoint,
  inBox,
  lastCol,
  lastRow,
  parseBox,
} from "./refs.ts";
import type { Region } from "./region.ts";
import { checkSaved, type SaveProblem } from "./saveCheck.ts";
import {
  type CellRule,
  checkRule,
  listValues,
  type ListedValue,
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
  | { readonly number: number }
  /** An ISO date, 2026-03-04. */
  | { readonly date: string }
  | { readonly logical: boolean }
  | { readonly formula: string }
  | null;

/** Everything that can change a workbook. People and agents use the same ones. */
export type SheetCommand =
  | {
      readonly kind: "enter";
      readonly sheet: number;
      readonly at: CellPoint;
      readonly text: string;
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
  /** Takes another of the readings a note offered, for every cell in the box that has one. */
  | {
      readonly kind: "choose";
      readonly sheet: number;
      readonly box: CellBox;
      readonly other: number;
    }
  | { readonly kind: "undo" }
  | { readonly kind: "redo" };

/** Something worth showing about cells just written. */
export interface SheetNote {
  readonly kind: "reading" | "unchecked";
  readonly box: CellBox;
  readonly cells: number;
  /** How the first of them was read. */
  readonly as: Reading["as"];
  readonly label: string;
  readonly others: readonly { readonly as: Reading["as"]; readonly label: string }[];
  readonly reason?: string;
}

export interface Refusal {
  readonly cell: string;
  readonly reason: string;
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
}

interface Pending {
  readonly at: CellPoint;
  readonly input?: string;
  readonly reading: Reading;
  /** The whole style to take, as a filled cell does, instead of the cell's own. */
  readonly style?: number | null;
}

interface Change {
  readonly sheet: number;
  readonly box: CellBox;
  readonly before: ReadonlyMap<string, Written | undefined>;
  readonly after: ReadonlyMap<string, Written>;
  readonly readings: ReadonlyMap<string, { readonly at: CellPoint; readonly reading: Reading }>;
}

/** The engine captures the mark for text typed with an apostrophe, though its types leave it out. */
type Captured = CapturedCellFormat & { readonly quotePrefix?: boolean };

interface CellStyle {
  readonly index: number | null;
  readonly captured: Captured;
  readonly format: NumberFormat;
}

const blockCells = 50_000;
const maximumSteps = 128;
/** How far a column marked as text reaches below its last value. */
const markedAhead = 1_000;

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
  private readonly rules = new Map<number, readonly CellRule[]>();
  private readonly original: Uint8Array;
  private readonly source: WorkbookPackage;

  readonly workbook: WorkbookHandle;
  private readonly region: Region;
  private readonly year: number | undefined;

  constructor(
    workbook: WorkbookHandle,
    original: Uint8Array,
    options: { readonly region: Region; readonly year?: number },
  ) {
    this.workbook = workbook;
    this.original = original;
    this.source = openPackage(original);
    this.region = options.region;
    this.year = options.year;
  }

  run(command: SheetCommand): SheetResult {
    switch (command.kind) {
      case "enter":
        return this.enter(command.sheet, command.at, command.text);
      case "paste":
        return this.paste(command.sheet, command.at, command.rows);
      case "set":
        return this.set(command.sheet, command.at, command.rows);
      case "fill":
        return this.fill(command.sheet, command.from, command.to, command.how ?? "auto");
      case "clear":
        return this.clear(command.sheet, command.box);
      case "replace":
        return this.replace(command);
      case "markText":
        return this.markText(command.sheet, command.col);
      case "choose":
        return this.choose(command.sheet, command.box, command.other);
      case "undo":
        return this.step(this.done, this.undone);
      case "redo":
        return this.step(this.undone, this.done);
    }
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

  /** Saves, and compares the result with the original part by part. A problem means the file must not be replaced. */
  save(): SaveOutcome {
    const { bytes, warnings } = this.workbook.saveWithWarnings();
    const problems = checkSaved(this.original, bytes, this.expected());
    for (const warning of warnings)
      problems.push({ part: "workbook", what: JSON.stringify(warning) });
    return problems.length > 0 ? { ok: false, problems } : { ok: true, bytes };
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

  private enter(sheet: number, at: CellPoint, text: string): SheetResult {
    if (text === this.editText(sheet, at)) return { ok: true, sheet, box: undefined, notes: [] };
    const [[current] = []] = this.read(sheet, boxOf(at));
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
    const width = Math.max(0, ...rows.map((row) => row.length));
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
      Array.from({ length: width }, (_, across): Pending => {
        const input = row[across] ?? "";
        const cell = { row: at.row + down, col: at.col + across };
        const context = contexts.get(cell.col) ?? { region: this.region };
        const own = this.unmade(formats(cell)).format;
        const format = formatKind(own) === "general" ? (context.format ?? own) : own;
        return { at: cell, input, reading: readTyped(input, { ...context, format }) };
      }),
    );
    return this.write(sheet, box, pending, contexts);
  }

  private set(sheet: number, at: CellPoint, rows: readonly (readonly SetValue[])[]): SheetResult {
    if (rows.every((row) => row.every((value) => typeof value === "string")))
      return this.paste(sheet, at, rows as readonly (readonly string[])[]);
    const width = Math.max(0, ...rows.map((row) => row.length));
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
        const own = this.unmade(formats(cell)).format;
        const reading = settle(value, { ...context, format: own }, this.source.date1904);
        if (typeof reading !== "string")
          return [{ at: cell, ...(typeof value === "string" ? { input: value } : {}), reading }];
        refused.push({ cell: cellName(cell), reason: reading });
        return [];
      }),
    );
    if (refused.length > 0) return refusal(refused);
    return this.write(sheet, box, pending, contexts);
  }

  private fill(sheet: number, from: CellBox, to: CellBox, how: FillHow): SheetResult {
    const down = from.left === to.left && from.right === to.right;
    const across = from.top === to.top && from.bottom === to.bottom;
    const backwards = down ? to.bottom === from.top - 1 : to.right === from.left - 1;
    const next = down ? to.top === from.bottom + 1 : to.left === from.right + 1;
    if (down === across || !(backwards || next))
      return refusal([{ cell: boxName(to), reason: "Fill goes to the cells beside the source" }]);
    const source = this.read(sheet, from);
    const styles = this.stylesIn(sheet, from);
    const pending: Pending[] = [];
    const moves: { from: CellPoint; to: CellPoint; formula: string }[] = [];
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
        pending.push({ at, reading: settled(value), style: styles(origin.at).index });
      }
    }
    const moved = moves.length > 0 ? translateFormulasOn(this.workbook, moves) : [];
    const formulas = new Map(moves.map(({ to: at }, index) => [cellName(at), moved[index]]));
    const refused: Refusal[] = [];
    const translated = pending.map((one) => {
      const name = cellName(one.at);
      const formula = formulas.get(name);
      if (!formula) return one;
      if (formula.ok)
        return { ...one, reading: settled({ kind: "formula", formula: formula.formula }) };
      refused.push({ cell: name, reason: formula.error });
      return one;
    });
    if (refused.length > 0) return refusal(refused);
    return this.write(sheet, to, translated, new Map());
  }

  private clear(sheet: number, box: CellBox): SheetResult {
    const used = this.within(sheet, box);
    if (!used) return { ok: true, sheet, box: undefined, notes: [] };
    const pending = this.points(sheet, used).flatMap(({ at, cell }) =>
      cell.value.kind === "empty" && cell.formula === null
        ? []
        : [{ at, reading: settled({ kind: "empty" }) }],
    );
    return this.write(sheet, used, pending, new Map());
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
    return this.write(sheet, box, pending, contexts);
  }

  private markText(sheet: number, col: number): SheetResult {
    const used = this.usedBox(sheet);
    const bottom = Math.min((used?.bottom ?? 0) + markedAhead, lastRow);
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
    const step = (run: CellBox): XlsxEditStep => ({
      op: "setNumberFormat",
      target: this.target(sheet, run),
      format: { type: "custom", pattern: "@" },
    });
    const refused = this.validate(
      runs.map((run) => ({ at: { row: run.top, col }, step: step(run) })),
    );
    if (refused.length > 0) return refusal(refused);
    this.workbook.applyOps(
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
          value: valueOf(cells[row]?.[0]),
          style: marked({ row, col }).index,
        });
    this.remember({ sheet, box, after, readings: new Map() });
    return { ok: true, sheet, box, notes: [] };
  }

  private choose(sheet: number, box: CellBox, other: number): SheetResult {
    const readings = this.done
      .toReversed()
      .find((change) => change.sheet === sheet && change.readings.size > 0)?.readings;
    const pending = [...(readings?.values() ?? [])].flatMap(({ at, reading }): Pending[] => {
      const choice = reading.others[other];
      if (!choice || !inBox(at, box)) return [];
      const { others, ...first } = reading;
      const rest = [first, ...others.filter((one) => one !== choice)];
      return [{ at, reading: { ...choice, others: rest } }];
    });
    if (pending.length === 0) return { ok: true, sheet, box: undefined, notes: [] };
    return this.write(sheet, box, pending, new Map());
  }

  private step(from: Change[], to: Change[]): SheetResult {
    const change = from.pop();
    if (!change) return { ok: true, sheet: 0, box: undefined, notes: [] };
    const back = from === this.done;
    if (back) this.workbook.undo();
    else this.workbook.redo();
    to.push(change);
    for (const [cell, state] of back ? change.before : change.after) {
      const key = `${change.sheet}!${cell}`;
      if (state) this.written.set(key, state);
      else this.written.delete(key);
    }
    return { ok: true, sheet: change.sheet, box: change.box, notes: [] };
  }

  private remember(change: Omit<Change, "before">): void {
    const before = new Map<string, Written | undefined>();
    for (const [cell, written] of change.after) {
      const key = `${change.sheet}!${cell}`;
      before.set(cell, this.written.get(key));
      this.written.set(key, written);
    }
    this.done.push({ ...change, before });
    this.undone.length = 0;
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
    const read = this.reader(sheet);
    const refused: Refusal[] = [];
    const unchecked: { at: CellPoint; reading: Reading; reason: string }[] = [];
    const cells = pending.map((one): Pending => {
      const { value } = one.reading;
      if (value.kind === "formula" && needsArrayMark(value.formula)) {
        refused.push({
          cell: cellName(one.at),
          reason: "Formulas that work on several cells at once cannot be saved for Excel yet",
        });
        return one;
      }
      const rule = ruleAt(rules, one.at);
      if (!rule) return one;
      const context = contexts.get(one.at.col) ?? { region: this.region };
      const verdict = checkRule(rule, one.input, one.reading, read, context);
      if (verdict.kind === "refused") {
        refused.push({ cell: cellName(one.at), reason: verdict.reason });
        return one;
      }
      if (verdict.kind === "unchecked")
        unchecked.push({ at: one.at, reading: verdict.reading, reason: verdict.reason });
      return { ...one, reading: verdict.reading };
    });
    if (refused.length > 0) return refusal(refused);
    // One request may not write a cell twice, so a block and the formulas inside it are asked about apart.
    for (const steps of this.steps(sheet, box, cells)) {
      const [failed] = this.validate(steps);
      if (failed) return refusal([failed]);
    }

    const styles = this.stylesIn(sheet, box);
    const after = new Map<string, Written>();
    const readings = new Map<string, { at: CellPoint; reading: Reading }>();
    const ops = cells.map(({ at, reading, style: given }) => {
      const style = given === undefined ? this.styleFor(sheet, at, styles(at), reading) : given;
      const { value } = reading;
      const name = cellName(at);
      after.set(name, { value, style });
      if (reading.others.length > 0) readings.set(name, { at, reading });
      return {
        type: "setCell",
        sheet,
        at,
        cell: {
          ...(value.kind === "formula"
            ? { value: { kind: "empty" }, formula: value.formula }
            : { value }),
          ...(style === null ? {} : { style }),
        },
      };
    });
    this.workbook.applyOps(ops);
    this.remember({ sheet, box, after, readings });
    return {
      ok: true,
      sheet,
      box,
      notes: [...notesOf([...readings.values()]), ...uncheckedNotes(unchecked)],
    };
  }

  /** The engine's own checks: locked, merged and array cells, and formulas it cannot read. */
  private steps(
    sheet: number,
    box: CellBox,
    cells: readonly Pending[],
  ): { at: CellPoint; step: XlsxEditStep }[][] {
    const steps: { at: CellPoint; step: XlsxEditStep }[] = [];
    const formulas: { at: CellPoint; step: XlsxEditStep }[] = [];
    if (cells.length === boxCells(box) && cells.length > 1)
      for (let top = box.top; top <= box.bottom; top += this.blockRows(box)) {
        const part = { ...box, top, bottom: Math.min(top + this.blockRows(box) - 1, box.bottom) };
        steps.push({
          at: { row: top, col: box.left },
          step: {
            op: "setCellValues",
            target: this.target(sheet, part),
            values: Array.from({ length: part.bottom - top + 1 }, () =>
              Array.from({ length: box.right - box.left + 1 }, () => ({
                kind: "number",
                value: 0,
              })),
            ),
          },
        });
      }
    else
      for (const { at, reading } of cells)
        if (reading.value.kind !== "formula")
          steps.push({
            at,
            step: {
              op: "setCellValues",
              target: this.target(sheet, boxOf(at)),
              values: [[{ kind: "number", value: 0 }]],
            },
          });
    for (const { at, reading } of cells)
      if (reading.value.kind === "formula")
        formulas.push({
          at,
          step: {
            op: "setFormulas",
            target: this.target(sheet, boxOf(at)),
            formulas: [[reading.value.formula]],
          },
        });
    return [steps, formulas];
  }

  private validate(steps: readonly { at: CellPoint; step: XlsxEditStep }[]): Refusal[] {
    for (let from = 0; from < steps.length; from += maximumSteps) {
      const some = steps.slice(from, from + maximumSteps);
      const result = this.workbook.validateEdits({
        expectVersion: this.workbook.version(),
        steps: some.map((one) => one.step),
      });
      if (!result.ok) {
        const at = some[result.failure.stepIndex ?? 0]?.at ?? { row: 0, col: 0 };
        return [{ cell: cellName(at), reason: result.failure.message }];
      }
    }
    return [];
  }

  /** The cell's style with the reading's format and text mark. Nothing else about it changes. */
  private styleFor(
    sheet: number,
    at: CellPoint,
    current: CellStyle,
    reading: ReadingChoice,
  ): number | null {
    if (reading.value.kind === "empty") return current.index;
    const base = this.unmade(current);
    const format = reading.format ?? base.format;
    const quote =
      reading.value.kind === "text" && reading.protect === true && formatKind(format) !== "text";
    const same = JSON.stringify(format) === JSON.stringify(base.format);
    if (same && quote === (base.captured.quotePrefix ?? false)) return base.index;
    const key = JSON.stringify([base.index, format, quote]);
    const known = this.styles.get(key);
    if (known !== undefined) return known;
    // The engine makes a style only by formatting a cell, so this one is formatted, read and put back. The style
    // stays in the workbook, and the undo leaves no step behind once the real change is made.
    this.workbook.applyOps([
      {
        type: "applyRangeFormat",
        sheet,
        range: rangeOf(boxOf(at)),
        format: {
          rows: 1,
          columns: 1,
          formats: [{ ...base.captured, numberFormat: format, quotePrefix: quote }],
        },
      },
    ]);
    const made = this.workbook.captureFormat(sheet, cellName(at)).sourceStyles?.[0] ?? null;
    this.workbook.undo();
    this.styles.set(key, made);
    if (made !== null) this.madeFrom.set(made, base.index);
    this.captured.set(base.index, base);
    return made;
  }

  /** The style a cell had before reading its input gave it a format. */
  private unmade(style: CellStyle): CellStyle {
    if (style.index === null || !this.madeFrom.has(style.index)) return style;
    return this.captured.get(this.madeFrom.get(style.index) ?? null) ?? style;
  }

  private context(sheet: number, at: CellPoint): ReadingContext {
    const own = this.unmade(this.styleAt(sheet, at)).format;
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
    const marked = formatKind(own) === "general" && isText(at.row - 1) && isText(at.row - 2);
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
    const parts = Array.from(
      { length: Math.ceil((box.bottom - box.top + 1) / rows) },
      (_, index) => {
        const top = box.top + index * rows;
        return this.workbook.captureFormat(
          sheet,
          boxName({ ...box, top, bottom: Math.min(top + rows - 1, box.bottom) }),
        );
      },
    );
    return (at) => {
      const down = at.row - box.top;
      const part = parts[Math.floor(down / rows)];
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
    return rows;
  }

  private points(sheet: number, box: CellBox): { at: CellPoint; cell: XlsxCellRead }[] {
    return this.read(sheet, box).flatMap((row, down) =>
      row.map((cell, across) => ({ at: { row: box.top + down, col: box.left + across }, cell })),
    );
  }

  private blockRows(box: CellBox): number {
    return Math.max(1, Math.floor(blockCells / (box.right - box.left + 1)));
  }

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

  /** Reads the cells a rule names. Relative references move with the cell in Excel, so only fixed ones are read. */
  private reader(sheet: number) {
    const known = new Map<string, readonly ListedValue[] | undefined>();
    return (reference: string): readonly ListedValue[] | undefined => {
      if (!known.has(reference)) known.set(reference, this.listed(sheet, reference));
      return known.get(reference);
    };
  }

  private listed(sheet: number, reference: string, depth = 0): readonly ListedValue[] | undefined {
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
      return name && this.listed(sheet, name.refersTo, 1);
    }
    const title = match[1]?.replaceAll("''", "'") ?? match[2];
    const names = this.workbook.sheetInfo().sheetNames;
    const from =
      title === undefined
        ? sheet
        : names.findIndex((name) => name.toLowerCase() === title.toLowerCase());
    const box = parseBox(match[3] ?? "");
    if (from < 0 || !box) return undefined;
    const used = this.within(from, box);
    if (!used) return [];
    const styles = this.stylesIn(from, used);
    return this.points(from, used).map(({ at, cell }) => ({
      value: cell.formula === null ? valueOf(cell) : resultOf(cell),
      shown: cell.displayText,
      format: styles(at).format,
    }));
  }
}

function boxOf({ row, col }: CellPoint): CellBox {
  return { top: row, left: col, bottom: row, right: col };
}

function rangeOf(box: CellBox) {
  return { start: { row: box.top, col: box.left }, end: { row: box.bottom, col: box.right } };
}

function blockBox(at: CellPoint, rows: number, columns: number): CellBox | undefined {
  const bottom = at.row + rows - 1;
  const right = at.col + columns - 1;
  return bottom > lastRow || right > lastCol || rows < 1 || columns < 1
    ? undefined
    : { top: at.row, left: at.col, bottom, right };
}

function outside(at: CellPoint): SheetResult {
  return refusal([{ cell: cellName(at), reason: "The sheet ends before the data does" }]);
}

function refusal(refused: readonly Refusal[]): SheetResult {
  return { ok: false, refused: refused.slice(0, 20), count: refused.length };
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

/** Reads what an agent or a program said outright, or tells why it cannot be. */
function settle(value: SetValue, context: ReadingContext, date1904: boolean): Reading | string {
  if (value === null) return settled({ kind: "empty" });
  if (typeof value === "string") return readTyped(value, context);
  if ("text" in value) return settled({ kind: "text", value: value.text });
  if ("logical" in value) return settled({ kind: "bool", value: value.logical });
  if ("formula" in value)
    return settled({ kind: "formula", formula: value.formula.replace(/^=/, "") });
  const kind = formatKind(context.format ?? general);
  if ("number" in value) {
    if (!Number.isFinite(value.number)) return "Not a number a cell can hold";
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
    const key = [at.col, reading.as, ...reading.others.map((other) => other.as)].join(" ");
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
        box: around(group.map((one) => one.at)),
        cells: group.length,
        as,
        label,
        others: others.map((other) => ({ as: other.as, label: other.label })),
      },
    ];
  });
}

function uncheckedNotes(
  cells: readonly { at: CellPoint; reading: Reading; reason: string }[],
): SheetNote[] {
  const groups = Map.groupBy(cells, (one) => one.reason);
  return [...groups].map(([reason, group]) => ({
    kind: "unchecked",
    box: around(group.map((one) => one.at)),
    cells: group.length,
    as: group[0]?.reading.as ?? "text",
    label: group[0]?.reading.label ?? "",
    others: [],
    reason,
  }));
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
