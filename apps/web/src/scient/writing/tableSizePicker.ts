export interface TableSize {
  readonly columns: number;
  readonly rows: number;
}

export const TABLE_PICKER_LIMIT = 15;
export const INITIAL_TABLE_SIZE_PICKER_DIMENSIONS = {
  columns: 8,
  rows: 8,
} as const satisfies TableSize;

export function expandedTableSizePickerDimensions(
  visibleDimensions: TableSize,
  activeDimensions: TableSize,
): TableSize {
  const expand = (visible: number, active: number) =>
    active >= visible - 1
      ? Math.min(TABLE_PICKER_LIMIT, Math.max(visible + 1, active + 1))
      : visible;
  return {
    columns: expand(visibleDimensions.columns, activeDimensions.columns),
    rows: expand(visibleDimensions.rows, activeDimensions.rows),
  };
}

/** Keep arrow keys moving visually even when the first column is on the right. */
export function tableSizeForKey(
  key: string,
  { columns, rows }: TableSize,
  opensToLeft: boolean,
): TableSize | null {
  const step = opensToLeft ? -1 : 1;
  const clamp = (value: number) => Math.max(1, Math.min(TABLE_PICKER_LIMIT, value));
  switch (key) {
    case "ArrowLeft":
      return { columns: clamp(columns - step), rows };
    case "ArrowRight":
      return { columns: clamp(columns + step), rows };
    case "ArrowUp":
      return { columns, rows: clamp(rows - 1) };
    case "ArrowDown":
      return { columns, rows: clamp(rows + 1) };
    case "Home":
      return { columns: 1, rows: 1 };
    case "End":
      return { columns: TABLE_PICKER_LIMIT, rows: TABLE_PICKER_LIMIT };
    default:
      return null;
  }
}
