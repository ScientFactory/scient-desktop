import { boxCells, type CellBox } from "./refs.ts";
import type { CellState, Refusal, SheetCommand, SheetResult, SheetSession } from "./session.ts";

/** Whether rows or columns were selected to the end of the sheet. A copy of them ends where the sheet does. */
export interface Cut {
  readonly rows: boolean;
  readonly columns: boolean;
}

/** The cells that a copy takes, or nothing if they are too many. */
export function copyable(
  { workbook }: SheetSession,
  sheet: number,
  box: CellBox,
  cut: Cut,
): CellBox | undefined {
  const used = workbook.selectionData(sheet, 0, 0, "usedRange").usedRange;
  const { bottom, right } = used ?? { bottom: 0, right: 0 };
  const cells = {
    ...box,
    ...(cut.rows && { bottom: Math.min(box.bottom, Math.max(box.top, bottom)) }),
    ...(cut.columns && { right: Math.min(box.right, Math.max(box.left, right)) }),
  };
  return boxCells(cells) > 200_000 ? undefined : cells;
}

/** Cells that were copied, to be pasted in the same workbook as they were then. */
export class TakenCells {
  readonly sheet: number;
  readonly box: CellBox;
  /** What was in them, unless there are very many. */
  private readonly cells: readonly CellState[] | undefined;
  /** Whether any of them was edited since. */
  private changed = false;

  constructor(session: SheetSession, sheet: number, box: CellBox) {
    this.sheet = sheet;
    this.box = box;
    this.cells = boxCells(box) > 20_000 ? undefined : session.snapshot(sheet, box);
  }

  /** To be told of everything that is done after the copy. */
  edited(result: SheetResult) {
    if (result.ok && result.box && result.sheet === this.sheet)
      this.changed ||= touching(result.box, this.box);
  }

  /** The paste with these cells. Undefined when what was in them is not known any more. */
  pasted(command: SheetCommand & { readonly kind: "copy" }): SheetCommand | undefined {
    const { sheet, box, cells } = this;
    const pasted = { ...command, from: { sheet, box } };
    if (!this.changed) return pasted;
    return cells && { ...pasted, was: cells };
  }
}

export const copyAgain: Refusal = {
  cell: "",
  reason: "Copy these cells again",
  why: "copied-cells",
};

const touching = (a: CellBox, b: CellBox) =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
