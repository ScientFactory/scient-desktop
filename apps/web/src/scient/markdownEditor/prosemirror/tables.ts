import { DOMSerializer, type Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, type Command } from "prosemirror-state";
import { CellSelection, findTable, TableMap, TableView } from "prosemirror-tables";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { guardPresentationMutations } from "../nodes/presentationMutations";
import { changedTopLevelBlocksOf, changedTopLevelBlocksOfAll } from "./changedBlocks";
import {
  resolveProseMirrorTableColumnDirections,
  resolveProseMirrorTableDirection,
} from "./directionPresentation";

/** Reuse the normal cell selection so formatting, copying, and table commands agree. */
export const selectMarkdownTable: Command = (state, dispatch) => {
  const table = findTable(state.selection.$from);
  if (!table) return false;
  const map = TableMap.get(table.node);
  const first = map.map[0];
  const last = map.map.at(-1);
  if (first === undefined || last === undefined) return false;
  dispatch?.(
    state.tr.setSelection(CellSelection.create(state.doc, table.start + first, table.start + last)),
  );
  return true;
};

/** Add owned chrome around, not in place of, the upstream table view. */
export function markdownTableView(
  node: ProseMirrorNode,
  view: EditorView,
  messages: () => MessageResolver,
): NodeView {
  const m = messages();
  const tableView = new TableView(node, 25);
  const dom = document.createElement("div");
  dom.className = "scient-markdown-table";
  const button = document.createElement("button");
  button.type = "button";
  button.contentEditable = "false";
  button.className = "scient-markdown-table-select";
  button.setAttribute("aria-label", m(msg("Select whole table")));
  button.title = m(msg("Select whole table"));
  button.append(
    DOMSerializer.renderSpec(document, [
      "http://www.w3.org/2000/svg svg",
      {
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 1.5,
        "aria-hidden": "true",
      },
      ["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }],
      ["path", { d: "M3 9h18M9 3v18" }],
    ]).dom,
  );
  button.addEventListener("mousedown", (event) => {
    if (event.button === 0) event.preventDefault();
  });
  button.addEventListener("click", () => {
    if (!view.editable || !dom.classList.contains("is-active-table")) return;
    selectMarkdownTable(view.state, view.dispatch);
    view.focus();
  });
  dom.append(button, tableView.dom);
  let currentNode = node;
  let appliedColumnKey: string | null = null;
  let columnSyncScheduled = false;
  let destroyed = false;
  const syncDirection = (current: ProseMirrorNode) => {
    if (current.attrs.dir === "ltr" || current.attrs.dir === "rtl")
      tableView.table.dir = current.attrs.dir;
    else tableView.table.removeAttribute("dir");
  };
  const scheduleColumnAlignmentSync = () => {
    if (columnSyncScheduled) return;
    columnSyncScheduled = true;
    queueMicrotask(() => {
      columnSyncScheduled = false;
      if (destroyed) return;
      const documentDirection = view.dom.dir === "rtl" ? "rtl" : "ltr";
      const tableDirection = resolveProseMirrorTableDirection(currentNode, documentDirection);
      const columnDirections = resolveProseMirrorTableColumnDirections(currentNode, tableDirection);
      const firstRow = currentNode.firstChild;
      const alignmentKey = [
        columnDirections.join(""),
        currentNode.childCount,
        firstRow?.childCount ?? 0,
        ...(firstRow
          ? Array.from({ length: firstRow.childCount }, (_, column) =>
              String(firstRow.child(column).attrs.alignment ?? ""),
            )
          : []),
      ].join(":");
      if (alignmentKey === appliedColumnKey) return;

      const domRows = tableView.table.querySelectorAll("tr");
      currentNode.forEach((row, _rowOffset, rowIndex) => {
        const domRow = domRows.item(rowIndex);
        if (!domRow) return;
        const domCells = Array.from(domRow.children).filter(
          (child): child is HTMLTableCellElement =>
            child.tagName === "TH" || child.tagName === "TD",
        );
        row.forEach((cell, _cellOffset, column) => {
          const domCell = domCells[column];
          if (!domCell) return;
          const direction = cell.attrs.alignment == null ? columnDirections[column] : undefined;
          if (direction) domCell.setAttribute("data-scient-table-column-direction", direction);
          else domCell.removeAttribute("data-scient-table-column-direction");
        });
      });
      appliedColumnKey = alignmentKey;
    });
  };
  syncDirection(node);
  scheduleColumnAlignmentSync();
  return guardPresentationMutations({
    dom,
    contentDOM: tableView.contentDOM,
    update(current) {
      if (!tableView.update(current)) return false;
      currentNode = current;
      syncDirection(current);
      scheduleColumnAlignmentSync();
      return true;
    },
    destroy() {
      destroyed = true;
    },
    stopEvent: (event) =>
      event.type !== "contextmenu" &&
      event.target instanceof globalThis.Node &&
      button.contains(event.target),
    ignoreMutation: (record) =>
      button.contains(record.target) ||
      (record.type === "attributes" &&
        record.attributeName === "data-scient-table-column-direction") ||
      tableView.ignoreMutation(record),
  });
}

/** Keep the editable table model within the GFM representation we publish. */
export function markdownTablePlugin(): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const table = findTable(state.selection.$from);
        return table
          ? DecorationSet.create(state.doc, [
              Decoration.node(table.pos, table.pos + table.node.nodeSize, {
                class: "is-active-table",
              }),
            ])
          : DecorationSet.empty;
      },
    },
    filterTransaction(transaction) {
      if (!transaction.docChanged) return true;
      let supported = true;
      const visit = (node: ProseMirrorNode) => {
        if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell") {
          if (node.attrs.colspan !== 1 || node.attrs.rowspan !== 1 || node.attrs.colwidth !== null)
            supported = false;
        }
        // Cells hold inline content, so no cell sits inside a textblock.
        return supported && !node.isTextblock;
      };
      // Only a changed block can have gained a merged or sized cell.
      const changed = changedTopLevelBlocksOf(transaction);
      if (changed === null) transaction.doc.descendants(visit);
      else
        for (const block of changed) {
          if (!supported) break;
          if (visit(block.node)) block.node.descendants(visit);
        }
      // This also covers pasted HTML and commands invoked outside the menus.
      // Reject the transaction rather than silently dropping covered cells.
      return supported;
    },
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((transaction) => transaction.docChanged)) return null;
      const transaction = state.tr;
      const normalize = (table: ProseMirrorNode, tablePos: number) => {
        if (table.type.spec.tableRole !== "table") return !table.isTextblock;
        const alignments: unknown[] = [];
        table.forEach((row) =>
          row.forEach((cell, _offset, column) => {
            alignments[column] ??= cell.attrs.alignment;
          }),
        );
        table.forEach((row, rowOffset, rowIndex) =>
          row.forEach((cell, cellOffset, column) => {
            const type =
              rowIndex === 0 ? state.schema.nodes.table_header! : state.schema.nodes.table_cell!;
            const alignment = alignments[column] ?? null;
            if (cell.type !== type || cell.attrs.alignment !== alignment) {
              transaction.setNodeMarkup(tablePos + 2 + rowOffset + cellOffset, type, {
                ...cell.attrs,
                alignment,
              });
            }
          }),
        );
        return false;
      };
      // A table's header row and column alignments can only drift where a transaction changed it.
      const changed = changedTopLevelBlocksOfAll(transactions, state.doc);
      if (changed === null) state.doc.descendants(normalize);
      else
        for (const block of changed) {
          if (normalize(block.node, block.position) !== false)
            block.node.descendants((node, offset) => normalize(node, block.position + 1 + offset));
        }
      return transaction.docChanged ? transaction.setMeta("addToHistory", false) : null;
    },
  });
}
