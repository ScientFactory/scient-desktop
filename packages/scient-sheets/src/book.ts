import type { OpenWorkbook } from "./engineCopy.ts";
import { CannotMove, isDeleted, type LineChange, movedLine, type Obstacle } from "./lines.ts";
import { contains, type FileChange, shifted } from "./blocks.ts";
import { type ChartNote, chartNotes } from "./charts.ts";
import { moveBlock } from "./moveBlock.ts";
import { fits, moveLines } from "./moveLines.ts";
import { openPackage } from "./package.ts";
import { boxName, type CellBox, cellName, columnName, lastCol, lastRow } from "./refs.ts";
import type { Region } from "./region.ts";
import {
  type CellCommand,
  refusal,
  type RefusalWhy,
  type SaveOutcome,
  type SheetCommand,
  type SheetResult,
  SheetSession,
  type SizeCommand,
} from "./session.ts";

/** The edits between two such changes. */
interface Stretch {
  /** The file as it was at the start of it. */
  readonly base: Uint8Array;
  /** What it started with. Undefined for the first one, which starts with the file that was opened. */
  readonly change: FileChange | undefined;
  readonly sizes: readonly SizeCommand[];
  /** Its steps, with those that were undone. */
  readonly commands: CellCommand[];
  /** How many of these are done. */
  done: number;
}

/**
 * A workbook open for editing. Adding and deleting rows and columns and moving cells write a new file and open that in
 * place of the one before, so `session` and `workbook` are others after it.
 */
export class SheetBook {
  private readonly open: OpenWorkbook;
  private readonly options: { readonly region: Region; readonly year?: number };
  private readonly stretches: Stretch[];
  private index = 0;
  private now: SheetSession;

  constructor(
    open: OpenWorkbook,
    original: Uint8Array,
    options: { readonly region: Region; readonly year?: number },
  ) {
    this.open = open;
    this.options = options;
    this.now = new SheetSession(open, original, options);
    this.stretches = [{ base: original, change: undefined, sizes: [], commands: [], done: 0 }];
  }

  get session(): SheetSession {
    return this.now;
  }
  get workbook(): SheetSession["workbook"] {
    return this.now.workbook;
  }
  private get stretch(): Stretch {
    const one = this.stretches[this.index];
    if (!one) throw new Error("The workbook has no edits to go on from");
    return one;
  }

  run(command: SheetCommand): SheetResult {
    const { now, stretch } = this;
    switch (command.kind) {
      case "insert":
      case "remove":
      case "move":
        return this.change(command);
      case "undo":
        if (now.canUndo) stretch.done--;
        else if (stretch.change) return this.goTo(this.index - 1, backTo(stretch.change));
        return now.run(command);
      case "redo": {
        const next = this.stretches[this.index + 1];
        if (now.canRedo) stretch.done++;
        else if (next?.change) return this.goTo(this.index + 1, placeOf(next.change));
        return now.run(command);
      }
      default: {
        const { steps } = now;
        const result = now.run(command);
        if (now.steps > steps) {
          this.forget();
          stretch.commands.push(command);
          stretch.done++;
        }
        return result;
      }
    }
  }

  /** What was undone cannot be done again after another step. */
  private forget(): void {
    this.stretches.length = this.index + 1;
    this.stretch.commands.length = this.stretch.done;
  }

  private change(change: FileChange): SheetResult {
    const { now } = this;
    const sheet = now.sheets[change.sheet]?.name ?? "";
    const refuse = (reason: string, why: RefusalWhy, cell = sheet) =>
      refusal([{ cell, reason, why }]);
    const place = placeOf(change);
    if (change.kind === "move") {
      const whole = { top: 0, left: 0, bottom: lastRow, right: lastCol };
      if (!now.sheets[place.sheet] || !contains(whole, place.box))
        return refuse("The sheet has no room for these cells there", "sheet-edge");
      const { row, col } = change.to.at;
      if (place.sheet === change.sheet && row === change.box.top && col === change.box.left)
        return { ok: true, sheet: change.sheet, box: undefined, notes: [] };
    } else if (!fits(change)) return refuse("The sheet has no such rows or columns", "sheet-edge");
    const saved = now.save();
    if (!saved.ok)
      return refuse(saved.problems[0]?.what ?? "The workbook cannot be written", "would-damage");
    const sizes = change.kind === "move" ? this.sizes : movedSizes(this.sizes, change);
    let next: SheetSession;
    try {
      const file = openPackage(saved.bytes);
      const { bytes, stale } =
        change.kind === "move"
          ? moveBlock(file, change, now.excels)
          : moveLines(file, change, now.excels);
      next = new SheetSession(this.open, bytes, { ...this.options, stale, sizes });
    } catch (error) {
      if (!(error instanceof CannotMove)) throw error;
      const { obstacle, detail } = error;
      const on = obstacle === "hidden" ? (now.sheets[place.sheet]?.name ?? "") : sheet;
      const named = obstacle === "arrayFormula" || obstacle === "hidden";
      return refuse(
        reasons[obstacle],
        obstacleCodes[obstacle] ?? "unsupported",
        named ? `${on}!${detail}` : sheet,
      );
    }
    this.forget();
    this.stretches.push({ base: next.base, change, sizes, commands: [], done: 0 });
    this.index++;
    const before = now.left.notes[0]?.cells ?? 0;
    this.show(next);
    const notes = next.left.notes.filter(({ cells }) => cells > before);
    return { ok: true, ...place, notes };
  }

  /** The sizes that are only on the screen now. */
  private get sizes(): readonly SizeCommand[] {
    const { sizes, commands, done } = this.stretch;
    return [...sizes, ...commands.slice(0, done).filter((one) => one.kind === "size")];
  }

  /** Opens another stretch where it was left: with its steps done, or all of them undone. */
  private goTo(index: number, place: Place): SheetResult {
    const stretch = this.stretches[index];
    if (!stretch) throw new Error("There is no such step");
    const { base, sizes, commands, done } = stretch;
    const next = new SheetSession(this.open, base, { ...this.options, sizes });
    try {
      for (const command of commands) {
        const { steps } = next;
        if (!next.run(command).ok || next.steps !== steps + 1)
          throw new Error("An earlier edit cannot be repeated");
      }
      for (let left = commands.length; left > done; left--) next.run({ kind: "undo" });
    } catch (error) {
      next.workbook.dispose();
      throw error;
    }
    this.index = index;
    this.show(next);
    return { ok: true, ...place, notes: [] };
  }

  private show(next: SheetSession): void {
    const { activeSheet } = this.now.workbook.sheetInfo();
    this.now.workbook.dispose();
    this.now = next;
    next.workbook.setActiveSheet(activeSheet);
  }

  get steps(): number {
    // Each stretch but the first started with a step.
    const before = this.stretches.slice(0, this.index);
    return before.reduce((sum, { done }) => sum + done, this.index) + this.now.steps;
  }

  /** What the last step came to, in short. */
  get outcome(): string {
    const { change } = this.stretch;
    if (this.now.steps > 0 || !change) return this.now.outcome;
    if (change.kind === "move") {
      const { sheet, box, to } = change;
      return ["move", sheet, boxName(box), to.sheet, cellName(to.at)].join(" ");
    }
    const { kind, sheet, axis, at, count } = change;
    return [kind, sheet, axis, at, count].join(" ");
  }

  /** Undoes the last step as if it was never made. */
  takeBack(): void {
    if (this.now.steps === 0) {
      this.run({ kind: "undo" });
      this.stretches.length = this.index + 1;
      return;
    }
    this.now.takeBack();
    this.stretch.done--;
    this.stretch.commands.length = this.stretch.done;
  }

  get canUndo(): boolean {
    return this.now.canUndo || this.index > 0;
  }
  get canRedo(): boolean {
    return this.now.canRedo || this.index + 1 < this.stretches.length;
  }
  get edited(): boolean {
    return this.now.edited || this.index > 0;
  }
  /** The charts on this sheet that do not show what their cells hold. */
  charts(sheet: number): readonly ChartNote[] {
    return chartNotes(this.workbook, this.now.charts[sheet]);
  }
  save(): SaveOutcome {
    return this.now.save();
  }
}

/** The rows or columns a change is about, as 5:6 or B:B. */
export function linesName({ axis, at, count }: LineChange): string {
  const name = (line: number) => (axis === "row" ? String(line + 1) : columnName(line));
  return `${name(at)}:${name(at + count - 1)}`;
}

function linesOf({ axis, at, count }: LineChange): CellBox {
  const last = at + count - 1;
  return axis === "row"
    ? { top: at, left: 0, bottom: last, right: lastCol }
    : { top: 0, left: at, bottom: lastRow, right: last };
}

interface Place {
  readonly sheet: number;
  readonly box: CellBox;
}
/** The cells a change puts somewhere, or takes away. */
function placeOf(change: FileChange): Place {
  if (change.kind !== "move") return { sheet: change.sheet, box: linesOf(change) };
  const { box, to } = change;
  const by = { rows: to.at.row - box.top, columns: to.at.col - box.left };
  return { sheet: to.sheet, box: shifted(box, by) };
}
/** The cells to look at once it is undone. */
const backTo = (change: FileChange): Place =>
  change.kind === "move" ? { sheet: change.sheet, box: change.box } : placeOf(change);

function movedSizes(sizes: readonly SizeCommand[], change: LineChange): SizeCommand[] {
  return sizes.flatMap((one) => {
    if (one.sheet !== change.sheet || one.axis !== change.axis) return [one];
    if (isDeleted(change, one.index)) return [];
    const moved = { ...one, index: movedLine(change, one.index) };
    // New lines are as wide or high as the one before them.
    if (change.kind !== "insert" || one.index !== change.at - 1) return [moved];
    const added = Array.from({ length: change.count }, (_, step) => ({
      ...one,
      index: change.at + step,
    }));
    return [moved, ...added];
  });
}

const reasons: Readonly<Record<Obstacle, string>> = {
  arrayFormula: "It is part of a formula that fills several cells",
  controls: "The sheet has buttons or other controls",
  end: "Cells at the end of the sheet would be lost",
  filter: "The sheet is filtered by headings that would go",
  hidden: "This cell is hidden",
  link: "A link here cannot be moved to another sheet",
  merged: "Merged cells would be parted",
  name: "A name in the workbook uses these cells in a way that cannot be moved",
  note: "Notes cannot be moved to another sheet",
  overlap: "A formula takes a range that holds some of these cells and some of where they go",
  picture: "A picture or chart lies on these cells alone",
  pivotTable: "A pivot table uses this sheet",
  protected: "The file protects this sheet",
  queryTable: "A table here is filled from another source",
  range: "A formula takes a range between two cells that would be parted",
  rule: "A conditional format or validation rule here cannot be moved",
  scenarios: "The sheet has what-if scenarios",
  table: "A table would lose its headings or go to another sheet",
  tableColumn: "A formula uses a table column that would go",
  tableRows: "A table would lose its headings, its totals or all its rows",
  tableRow: "A formula here takes values from its own row of a table",
  tracked: "The workbook keeps track of changes",
  unknown: "The sheet has something Scient cannot move",
  views: "The sheet has custom views",
  whatIf: "The sheet has a what-if data table",
  xml: "The sheet is linked to XML data",
};
const obstacleCodes: Partial<Record<Obstacle, RefusalWhy>> = {
  arrayFormula: "array-formula",
  end: "sheet-edge",
  hidden: "hidden-cells",
  merged: "merged-cells",
  picture: "chart",
  pivotTable: "pivot-table",
  protected: "locked",
  queryTable: "table",
  rule: "conditional-format",
  table: "table",
  tableColumn: "table",
  tableRows: "table",
  tableRow: "table",
  whatIf: "array-formula",
};
