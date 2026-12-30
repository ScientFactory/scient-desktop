import type { OpenWorkbook } from "./engineCopy.ts";
import { CannotMove, isDeleted, type LineChange, movedLine, type Obstacle } from "./lines.ts";
import { fits, moveLines } from "./moveLines.ts";
import { openPackage } from "./package.ts";
import { type CellBox, columnName, lastCol, lastRow } from "./refs.ts";
import type { Region } from "./region.ts";
import {
  type CellCommand,
  refusal,
  type SaveOutcome,
  type SheetCommand,
  type SheetResult,
  SheetSession,
  type SizeCommand,
} from "./session.ts";

/** The edits between two times that rows or columns were added or deleted. */
interface Stretch {
  /** The file as it was at the start of it. */
  readonly base: Uint8Array;
  /** What it started with. Undefined for the first one, which starts with the file that was opened. */
  readonly change: LineChange | undefined;
  readonly sizes: readonly SizeCommand[];
  /** Its steps, with those that were undone. */
  readonly commands: CellCommand[];
  /** How many of these are done. */
  done: number;
}

/**
 * A workbook open for editing. Adding and deleting rows and columns writes a new file and opens that in place of the
 * one before, so `session` and `workbook` are others after it.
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
        return this.change(command);
      case "undo":
        if (now.canUndo) stretch.done--;
        else if (stretch.change) return this.goTo(this.index - 1, stretch.change);
        return now.run(command);
      case "redo": {
        const next = this.stretches[this.index + 1];
        if (now.canRedo) stretch.done++;
        else if (next?.change) return this.goTo(this.index + 1, next.change);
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

  private change(change: LineChange): SheetResult {
    const { now } = this;
    const sheet = now.sheets[change.sheet]?.name ?? "";
    const refuse = (reason: string, cell = sheet) => refusal([{ cell, reason }]);
    if (!fits(change)) return refuse("The sheet has no such rows or columns");
    const saved = now.save();
    if (!saved.ok) return refuse(saved.problems[0]?.what ?? "The workbook cannot be written");
    const sizes = movedSizes(this.sizes, change);
    let next: SheetSession;
    try {
      const { bytes, stale } = moveLines(openPackage(saved.bytes), change, now.excels);
      next = new SheetSession(this.open, bytes, { ...this.options, stale, sizes });
    } catch (error) {
      if (!(error instanceof CannotMove)) throw error;
      const { obstacle, detail } = error;
      return refuse(reasons[obstacle], obstacle === "arrayFormula" ? `${sheet}!${detail}` : sheet);
    }
    this.forget();
    this.stretches.push({ base: next.base, change, sizes, commands: [], done: 0 });
    this.index++;
    const before = now.left.notes[0]?.cells ?? 0;
    this.show(next);
    const notes = next.left.notes.filter(({ cells }) => cells > before);
    return { ok: true, sheet: change.sheet, box: linesOf(change), notes };
  }

  /** The sizes that are only on the screen now. */
  private get sizes(): readonly SizeCommand[] {
    const { sizes, commands, done } = this.stretch;
    return [...sizes, ...commands.slice(0, done).filter((one) => one.kind === "size")];
  }

  /** Opens another stretch where it was left: with its steps done, or all of them undone. */
  private goTo(index: number, change: LineChange): SheetResult {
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
    return { ok: true, sheet: change.sheet, box: linesOf(change), notes: [] };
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
  name: "A name in the workbook uses these cells in a way that cannot be moved",
  picture: "A picture or chart lies on these cells alone",
  pivotTable: "A pivot table uses this sheet",
  protected: "The file protects this sheet",
  queryTable: "A table here is filled from another source",
  rule: "A conditional format or validation rule here cannot be moved",
  scenarios: "The sheet has what-if scenarios",
  tableColumn: "A formula uses a table column that would go",
  tableRows: "A table would lose its headings, its totals or all its rows",
  tracked: "The workbook keeps track of changes",
  unknown: "The sheet has something Scient cannot move",
  views: "The sheet has custom views",
  whatIf: "The sheet has a what-if data table",
  xml: "The sheet is linked to XML data",
};
