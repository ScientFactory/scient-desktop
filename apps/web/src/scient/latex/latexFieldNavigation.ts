/** Each field owns its Enter semantics. Arrow keys move only at an empty selection on the edge. */
export const latexFieldNavigation = {
  inline: {
    Tab: "next",
    "Shift+Tab": "previous",
    Enter: "next",
    ArrowLeft: "start",
    ArrowRight: "end",
  },
  description: { Enter: "split" },
  title: { Tab: "next", "Shift+Tab": "previous", Enter: "exit" },
} as const;

export function fieldNavigation<T extends keyof typeof latexFieldNavigation>(
  field: T,
  event: Pick<KeyboardEvent, "key" | "shiftKey">,
) {
  const keys = latexFieldNavigation[field];
  const key = event.shiftKey && event.key === "Tab" ? "Shift+Tab" : event.key;
  return Object.hasOwn(keys, key) ? keys[key as keyof typeof keys] : undefined;
}

interface TableCellPosition {
  readonly row: number;
  readonly column: number;
}

/**
 * The editable cell Up or Down reaches from `from` in its own column, or null at the table's
 * edge. A merged cell is entered at the cell that owns it; a spanned row, a locked cell and a
 * short row are passed over, never wrapped into another column.
 */
export function latexTableCellVertically(
  editable: readonly TableCellPosition[],
  layout: readonly (readonly (
    | (TableCellPosition & { readonly rowSpan: number })
    | null
    | undefined
  )[])[],
  rowCount: number,
  from: TableCellPosition,
  direction: -1 | 1,
): TableCellPosition | null {
  const span = layout[from.row]?.[from.column];
  let row = direction > 0 ? from.row + Math.max(1, span?.rowSpan ?? 1) : from.row - 1;
  while (row >= 0 && row < rowCount) {
    const owner = layout[row]?.[from.column];
    const cell = owner ? { row: owner.row, column: owner.column } : { row, column: from.column };
    if (
      (cell.row !== from.row || cell.column !== from.column) &&
      editable.some((item) => item.row === cell.row && item.column === cell.column)
    )
      return cell;
    // Past the rows a merged cell covers, and always at least one row on.
    row =
      direction > 0
        ? Math.max(row + 1, owner ? owner.row + owner.rowSpan : 0)
        : Math.min(row - 1, owner ? owner.row - 1 : row - 1);
  }
  return null;
}
