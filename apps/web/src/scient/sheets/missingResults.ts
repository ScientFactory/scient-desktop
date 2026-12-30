import type { CellBox } from "@scientfactory/scient-sheets";

import type { Frame } from "~/components/files/office/sheet-frame";

/** Stands where a formula has no result, as only Excel can work it out. An empty cell would say there is nothing. */
export const missingResult = "?";

/** The frame with the mark in the cells whose result is missing. */
export function markMissing(frame: Frame, missing: readonly CellBox[]): Frame {
  if (missing.length === 0) return frame;
  return {
    ...frame,
    tiles: frame.tiles.map((tile) => {
      const { grid } = tile.list;
      if (!grid) return tile;
      const rows = tracks(grid.rowOffsets, grid.startRow, grid.rowIndices);
      const cols = tracks(grid.colOffsets, grid.startCol, grid.colIndices);
      const marks = missing.flatMap((box) =>
        rows
          .filter(({ index }) => index >= box.top && index <= box.bottom)
          .flatMap((row) =>
            cols
              .filter(({ index }) => index >= box.left && index <= box.right)
              .map((col) => ({
                op: "text" as const,
                x: col.start + col.size / 2,
                y: row.start + row.size - 5,
                text: missingResult,
                fontSize: 11,
                color: "#737373",
                clip: { x: col.start, y: row.start, w: col.size, h: row.size },
                align: "center" as const,
              })),
          ),
      );
      return { ...tile, list: { ...tile.list, commands: [...tile.list.commands, ...marks] } };
    }),
  };
}

/** The rows or columns that are drawn, and where. */
function tracks(offsets: readonly number[], first: number, indices?: readonly number[]) {
  return offsets.slice(1).flatMap((end, n) => {
    const start = offsets[n] ?? end;
    return end > start ? [{ index: indices?.[n] ?? first + n, start, size: end - start }] : [];
  });
}
