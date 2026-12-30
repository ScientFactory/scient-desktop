import type { CellAddr, CellRange, Selection } from "@betteroffice/xlsx/headless";
import type { SheetLayout } from "~/components/files/office/sheet-protocol";

/** Pixels from the top left of the grid's visible part. */
export interface SheetRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** What the editor needs of the grid that shows a sheet. */
export interface SheetGridHandle {
  readonly sheet: number;
  readonly name: string;
  /** The scrolling element. It has the focus while the sheet does. */
  readonly root: HTMLDivElement;
  readonly headers: { readonly width: number; readonly height: number };
  /** The cell that typing goes to. */
  active(): CellAddr;
  range(): CellRange;
  /** The selected cells as a formula names them: a merged cell by its first. */
  picked(): CellRange;
  used(): CellRange | undefined;
  /** The charts on the sheet that do not show what their cells hold. */
  charts(): SheetLayout["charts"];
  /** Where cells are now, which may be past the edges; undefined when they are far away. A merged cell is one whole. */
  rect(cells: CellRange, exactly?: boolean): SheetRect | undefined;
  cellAt(event: MouseEvent): CellAddr | undefined;
  /** The row or column whose heading it is on. */
  headingAt(
    event: MouseEvent,
  ): { readonly axis: "row" | "column"; readonly at: number } | undefined;
  /** Offers Ask in chat for the selected cells. Undefined where there is no chat to ask in. */
  asking(): ((left: number | null) => void) | undefined;
  /** Copies the selected cells. False when there are too many. */
  copy(as?: "copy" | "cut"): boolean;
  select(next: CellAddr | Selection): void;
  /** Moves one cell on, past a merged cell and hidden ones. */
  step(down: number, across: number): void;
  /** Draws the cells again after they changed, without losing the place. */
  refresh(layout: SheetLayout): void;
  /** Keep a visible edit on screen when the grid narrows, until the edit ends. */
  keepEditing(cell: CellRange): () => void;
  /** Calls `drawn` each time the grid paints. */
  watch(drawn: () => void): () => void;
}
