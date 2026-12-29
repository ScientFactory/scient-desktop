import { CHROME_GROUPS, chromeSlotId, placeSubmenu } from "@docx-editor.dev/core/editor";
import {
  DocxEditor,
  useChromeTranslate,
  useDocxEditor,
  useEditorCommand,
} from "@docx-editor.dev/react";
import { useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { observeResize } from "~/lib/observeResize";
import {
  INITIAL_TABLE_SIZE_PICKER_DIMENSIONS,
  TABLE_PICKER_LIMIT,
  expandedTableSizePickerDimensions,
  tableSizeForKey,
  type TableSize,
} from "../writing/tableSizePicker";

const { Menu } = DocxEditor;
const slot = "table.insert";
const table = CHROME_GROUPS.flatMap((group) =>
  group.controls.filter((control) => chromeSlotId(group, control) === slot),
)[0];

// Override only the packaged 6×6 picker, leaving the rest of Insert in its original order.
export function WordTableMenu() {
  const { isEnabled } = useEditorCommand(slot);
  if (!isEnabled || !table) return <Menu.Item slotId={slot} />;
  return (
    <Menu.Submenu labelKey={table.labelKey} paths={table.paths} className="scient-word-table">
      <TableGrid />
    </Menu.Submenu>
  );
}
WordTableMenu.docxSlot = slot;

function attachGrid(node: HTMLDivElement | null) {
  if (!node) return;
  const panel = node.parentElement!;
  const trigger = panel.previousElementSibling as HTMLButtonElement;
  const menu = trigger.closest('[role="menu"]');
  const view = node.ownerDocument.defaultView!;
  const rtl = view.getComputedStyle(trigger).direction === "rtl";
  // Pick the side with room for the fully expanded grid. Otherwise a popup
  // opened to the right could flip to the left and lose hover while growing.
  const cells = node.querySelectorAll("button");
  const pitch = Math.abs(cells[1]!.offsetLeft - cells[0]!.offsetLeft);
  const width =
    panel.offsetWidth + pitch * (TABLE_PICKER_LIMIT - INITIAL_TABLE_SIZE_PICKER_DIMENSIONS.columns);
  const bounds = trigger.getBoundingClientRect();
  const right = view.innerWidth - bounds.right;
  const leftSide = rtl
    ? bounds.left >= width + 8 || bounds.left > right
    : right < width + 8 && bounds.left > right;
  node.dir = leftSide ? "rtl" : "ltr";
  const place = () => {
    const row = trigger.getBoundingClientRect();
    const { top } = placeSubmenu(
      row,
      panel.getBoundingClientRect(),
      { width: view.innerWidth, height: view.innerHeight },
      rtl,
    );
    const left = leftSide ? row.left - panel.offsetWidth : row.right;
    panel.style.setProperty(
      "--word-table-left",
      Math.max(8, Math.min(left, view.innerWidth - panel.offsetWidth - 8)) + "px",
    );
    panel.style.top = top + "px";
  };
  const enter = (event: globalThis.KeyboardEvent) => {
    if (
      event.key !== (rtl ? "ArrowLeft" : "ArrowRight") &&
      event.key !== "Enter" &&
      event.key !== " "
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    node.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
  };
  place();
  const stop = observeResize(panel, place);
  view.addEventListener("resize", place);
  menu?.addEventListener("scroll", place, { passive: true });
  trigger.addEventListener("keydown", enter);
  return () => {
    stop();
    view.removeEventListener("resize", place);
    menu?.removeEventListener("scroll", place);
    trigger.removeEventListener("keydown", enter);
  };
}

function TableGrid() {
  const editor = useDocxEditor();
  const translate = useChromeTranslate();
  const [size, setSize] = useState<TableSize>(INITIAL_TABLE_SIZE_PICKER_DIMENSIONS);
  const [active, setActive] = useState<TableSize>({ columns: 3, rows: 3 });

  const select = (next: TableSize) => {
    setActive(next);
    setSize((current) => expandedTableSizePickerDimensions(current, next));
  };
  const move = (event: KeyboardEvent<HTMLButtonElement>, cell: TableSize) => {
    const grid = event.currentTarget.closest<HTMLElement>('[role="grid"]')!;
    const next = tableSizeForKey(event.key, cell, grid.dir === "rtl");
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    // End can land on a cell that has not been mounted yet.
    if (next.columns > size.columns || next.rows > size.rows) {
      flushSync(() => setSize((current) => expandedTableSizePickerDimensions(current, next)));
    }
    grid.querySelector<HTMLButtonElement>(`[data-cell="${next.rows}x${next.columns}"]`)?.focus();
  };
  const insert = (target: HTMLButtonElement, { columns, rows }: TableSize) => {
    const command = { type: "insertTable", rows, cols: columns } as const;
    if (!editor?.can(command).ok || !editor.exec(command).ok) return;
    target
      .closest('[data-menu="insert"]')
      ?.querySelector<HTMLButtonElement>(".docx-menubar__trigger")
      ?.click();
    editor.focus();
  };
  return (
    <div
      ref={attachGrid}
      role="grid"
      aria-label={translate("toolbar.insertTable")}
      className="docx-menubar__grid"
    >
      <div className="docx-menubar__grid-cells">
        {Array.from({ length: size.rows }, (_, r) => (
          <div key={r} role="row" className="docx-menubar__grid-row">
            {Array.from({ length: size.columns }, (_, c) => {
              const cell = { columns: c + 1, rows: r + 1 };
              const selected = c < active.columns && r < active.rows;
              return (
                <button
                  key={c}
                  type="button"
                  role="gridcell"
                  aria-label={`${cell.columns} × ${cell.rows}`}
                  aria-selected={selected}
                  className="docx-menubar__grid-cell"
                  data-cell={`${cell.rows}x${cell.columns}`}
                  tabIndex={active.columns === cell.columns && active.rows === cell.rows ? 0 : -1}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => select(cell)}
                  onFocus={() => select(cell)}
                  onKeyDown={(event) => move(event, cell)}
                  onClick={(event) => insert(event.currentTarget, cell)}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div dir="ltr" aria-live="polite" className="docx-menubar__grid-caption">
        {active.columns} × {active.rows}
      </div>
    </div>
  );
}
