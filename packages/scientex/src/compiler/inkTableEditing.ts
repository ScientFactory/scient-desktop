import { acceptsNumber } from "../latexTableSyntax";
import type { TableCellOwner } from "./inkFields";
import type { InkAction } from "../display";
import { editLatexTable, latexTableEditGrid, type LatexTableAction } from "../latexTableAuthoring";
import type { EditContext, EditTarget } from "./inkEditContext";
import { rawCellRange } from "./inkFloats";
import type { Entry } from "./inkProjection";

const operations: Partial<Record<InkAction, LatexTableAction>> = {
  addRow: { kind: "row", operation: "insert-after" },
  insertRowAbove: { kind: "row", operation: "insert-before" },
  deleteRow: { kind: "row", operation: "delete" },
  addColumn: { kind: "column-structure", operation: "insert-after" },
  insertColumnLeft: { kind: "column-structure", operation: "insert-before" },
  deleteColumn: { kind: "column-structure", operation: "delete" },
  alignLeft: { kind: "column", alignment: "left", width: "", wrapping: "natural" },
  alignCenter: { kind: "column", alignment: "center", width: "", wrapping: "natural" },
  alignRight: { kind: "column", alignment: "right", width: "", wrapping: "natural" },
  mergeRight: { kind: "merge" },
  unmerge: { kind: "split" },
};

/** Validate the complete cell after a field edit, including the text on both sides. */
export function allowsCellEdit(
  cell: TableCellOwner | undefined,
  source: string,
  from: number,
  to: number,
  text: string,
) {
  if (!cell) return true;
  const { loc, numeric } = cell;
  if (from < loc.from || to > loc.to || from > to) return false;
  return !numeric || acceptsNumber(source.slice(loc.from, from) + text + source.slice(to, loc.to));
}

// The display stacks several tabulars in a single float. The source writer
// addresses one tabular at a time. Resolve both coordinate systems together.
function selectedGrid(entry: Entry, field: number) {
  const owner = entry.owners[field];
  const cells = entry.view.table?.cells;
  if (!cells || !owner) return;
  const { row, column, loc } = owner;
  const own = cells[row]?.find((c) => c.column === column);
  if (!own) return;
  const grid = rawCellRange(own)?.grid;
  const first = grid?.firstRow ?? 0;
  const from = grid?.from ?? 0;
  const to = grid?.to ?? entry.source.length;
  const rows = grid ? cells.slice(first, first + grid.rowCount) : cells;
  return {
    from,
    to,
    row: row - first,
    column,
    first,
    rows,
    own,
    loc,
    numeric: owner.numeric,
    shared: rows.length !== cells.length,
    types: grid?.types,
    source: entry.source.slice(from, to),
  };
}

export function tableActions(edit: EditContext, entry: Entry, field: number, actions: InkAction[]) {
  const scope = selectedGrid(entry, field);
  if (!scope) return;
  const { row, column, rows, own, loc, from, source } = scope;
  if (!entry.view.fields[field]!.math && !scope.numeric) actions.push("inlineMath");
  // deleteTable removes the whole float. Never offer it on a child grid.
  if (!scope.shared) actions.push("deleteTable");
  const grid = latexTableEditGrid(source, scope.types ?? edit.doc.setup?.tableColumnTypes);
  const physical = grid?.rows[row];
  // If the display omitted a row or a band, a display index cannot authorize a write.
  if (
    !grid ||
    !physical ||
    grid.rows.length !== rows.length ||
    loc.from < from + physical.from ||
    loc.to > from + physical.to
  )
    return;
  const line = rows[row]!;
  if (grid.structural) {
    actions.push(
      "addRow",
      "insertRowAbove",
      "addColumn",
      "insertColumnLeft",
      "alignLeft",
      "alignCenter",
      "alignRight",
    );
    if (rows.length > 1 && !line.some((c) => c.locked)) actions.push("deleteRow");
    if (
      line.length > 1 &&
      !rows.some((cells) => cells.some((c) => c.column === column && c.locked))
    )
      actions.push("deleteColumn");
  }
  if (own.colSpan > 1 || own.rowSpan > 1) actions.push("unmerge");
  else if (
    line.some((c) => c.column === column + 1 && !c.locked && c.colSpan === 1 && c.rowSpan === 1)
  )
    actions.push("mergeRight");
}

export function editTable(edit: EditContext, target: EditTarget, action: InkAction) {
  const operation = operations[action];
  const { i, k, current, before } = target;
  const scope = selectedGrid(current, k);
  if (!operation || !scope) return false;
  const { row, column, rows, source, from, to, first } = scope;
  const types = scope.types ?? edit.doc.setup?.tableColumnTypes;
  const change = editLatexTable(
    source,
    {
      firstRow: row,
      lastRow: row,
      firstColumn: column,
      lastColumn: column + Number(action === "mergeRight"),
    },
    operation,
    {
      ...(types ? { types } : {}),
      locked: (_, r, c) => !!rows[r]?.find((cell) => cell.column === c)?.locked,
    },
  );
  if ("error" in change) return false;
  const next = edit.compile(
    current,
    current.source.slice(0, from) + change.source + current.source.slice(to),
  );
  if (!next?.view.table) return false;
  // After a deletion keep the caret on a surviving neighbour in this grid.
  const wantedRow = first + row + Number(action === "addRow");
  const wantedColumn = column + Number(action === "addColumn");
  let field = -1;
  let distance = Infinity;
  for (const [index, owner] of next.owners.entries()) {
    if (!owner || owner.loc.from < from || owner.loc.to > from + change.source.length) continue;
    const delta = Math.abs(owner.row - wantedRow) + Math.abs(owner.column - wantedColumn);
    if (delta >= distance) continue;
    field = index;
    distance = delta;
    if (!delta) break;
  }
  return (
    field >= 0 &&
    edit.commit({
      at: i,
      before,
      after: { items: [next], point: { block: i, field, caret: 0 } },
    })
  );
}
