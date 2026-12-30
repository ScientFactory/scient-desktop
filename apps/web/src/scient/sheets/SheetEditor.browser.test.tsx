import { makeWorkbook, numberCell } from "@scientfactory/scient-sheets/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
import { randomUUID } from "~/lib/utils";
import { moveWorkspaceFocus } from "~/lib/workspaceFocus";
import { openSheet, until } from "../../../test/openSheet";
import { ownClipboard } from "../../../test/ownClipboard";
import { render } from "../../../test/render";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";
import { ScientDocumentShelf, ShelfItem } from "../documentShelf/ScientDocumentShelf";
import { surfaceOwnsShortcut } from "../keyboard/ownership";
import { SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";
import { SheetEditor } from "./SheetEditor";
import { SheetToolbar } from "./SheetToolbar";

const typing = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("scient:sheet-typing:"));

it("offers the other readings of every column that was pasted, also to the keyboard", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const field = root.querySelector("textarea")!;
  root.focus();
  grid.select({ row: 2, col: 1 });
  const data = new DataTransfer();
  data.setData("text/plain", Array.from({ length: 6 }, () => "1e5").join("\t"));
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  const notes = await until(() => {
    const status = root.querySelector('[role="status"]')!;
    expect(status.querySelectorAll("button")).toHaveLength(6);
    return status;
  });
  expect(notes.scrollHeight).toBeGreaterThan(notes.clientHeight);
  moveWorkspaceFocus(1);
  const buttons = [...notes.querySelectorAll("button")];
  expect(document.activeElement).toBe(buttons[0]);
  buttons.at(-1)!.focus();
  expect(buttons.at(-1)!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    notes.getBoundingClientRect().bottom + 1,
  );
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(field);
  moveWorkspaceFocus(1);
  await userEvent.keyboard("{Enter}");
  await until(() => expect(notes.querySelectorAll("button")[0]!.textContent).toBe("Text"));
  expect(grid.active()).toEqual({ row: 2, col: 1 });
  expect(document.activeElement).toBe(field);
});

it("copies what was there, though it is deleted right after", async () => {
  using _ = ownClipboard();
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}{Delete}");
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  await until(() => expect(cell("B3")?.textContent).toBe(""));
  await userEvent.keyboard("{ArrowDown}{ControlOrMeta>}v{/ControlOrMeta}");
  await until(() => expect(cell("B4")?.textContent).toBe("302"));
});

it("pastes the blanks that were selected, and a cut column once", async () => {
  using _ = ownClipboard();
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const select = (top: number, left: number, bottom: number, right: number) =>
    grid.select({ anchor: { row: top, col: left }, focus: { row: bottom, col: right } });
  root.focus();
  select(59, 0, 60, 0);
  await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
  select(1, 1, 2, 1);
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  await until(() => expect(cell("B2")?.textContent).toBe("6001"));
  expect(cell("B3")?.textContent).toBe("");
  // The sheet's 60 rows and the one just put below, though the selection has room for them twice.
  select(60, 0, 60, 0);
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  select(0, 0, 1_048_575, 0);
  await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
  select(0, 2, 139, 2);
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  await until(() => expect(grid.range()).toEqual({ top: 0, left: 2, bottom: 60, right: 2 }));
});

it("writes down what is typed with every key, until it is entered or given up", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  root.focus();
  grid.select({ row: 2, col: 1 });
  for (const [key, text] of [
    ["4", "4"],
    ["2", "42"],
  ] as const) {
    await userEvent.keyboard(key);
    expect(JSON.parse(localStorage.getItem(typing()[0] ?? "") ?? "{}")).toMatchObject({
      entries: [{ kind: "enter", sheet: 0, at: { row: 2, col: 1 }, text }],
    });
  }
  await userEvent.keyboard("{Escape}");
  expect(typing()).toEqual([]);
  await userEvent.keyboard("43{Enter}");
  await until(() => expect(typing()).toEqual([]));
});

it("shows what the cell holds in the formula bar, where it can be typed as well", async () => {
  await using sheet = await openSheet();
  const { root, grid, panel } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const inCell = root.querySelector("textarea")!;
  const bar = panel.querySelector<HTMLTextAreaElement>("[data-sheet-toolbar] textarea")!;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await until(() => expect(bar.value).toBe("302"));
  await userEvent.keyboard("=SUM(A1:A3)");
  expect(bar.value).toBe("=SUM(A1:A3)");
  await userEvent.keyboard("{Enter}{ArrowUp}");
  await until(() => expect(cell("B3")?.textContent).toBe("603"));
  await until(() => expect(bar.value).toBe("=SUM(A1:A3)"));

  await userEvent.click(bar);
  await until(() => expect(inCell.value).toBe("=SUM(A1:A3)"));
  await userEvent.keyboard("{End}*2");
  expect(inCell.value).toBe("=SUM(A1:A3)*2");
  expect(JSON.parse(localStorage.getItem(typing()[0]!)!)).toMatchObject({
    entries: [{ at: { row: 2, col: 1 }, text: "=SUM(A1:A3)*2" }],
  });
  await userEvent.keyboard("{Escape}");
  expect(typing()).toEqual([]);
  expect(document.activeElement).toBe(inCell);
  await until(() => expect(bar.value).toBe("=SUM(A1:A3)"));

  await userEvent.click(bar);
  await until(() => expect(inCell.value).toBe("=SUM(A1:A3)"));
  await userEvent.keyboard("{End}/3{Enter}");
  await until(() => expect(cell("B3")?.textContent).toBe("201"));
  expect(grid.active()).toEqual({ row: 3, col: 1 });
  expect(document.activeElement).toBe(inCell);
});

it("puts the cells that are pointed at in a formula, where they can stand", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const field = root.querySelector("textarea")!;
  const mouse = (type: string, row: number, col: number, more: PointerEventInit = {}) => {
    const at = grid.rect({ top: row, left: col, bottom: row, right: col })!;
    const { left, top } = root.getBoundingClientRect();
    const clientX = left + at.left + at.width / 2;
    const clientY = top + at.top + at.height / 2;
    const how = { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY };
    root.dispatchEvent(new PointerEvent(type, { ...how, ...more }));
  };
  const click = (row: number, col: number, more?: PointerEventInit) => {
    mouse("pointerdown", row, col, more);
    mouse("pointerup", row, col, more);
  };
  root.setPointerCapture = () => undefined;
  root.focus();
  grid.select({ row: 4, col: 1 });
  await userEvent.keyboard("=");
  click(2, 1);
  await until(() => expect(field.value).toBe("=B3"));
  // Another cell takes its place until something else is typed.
  click(0, 0);
  await until(() => expect(field.value).toBe("=A1"));
  await userEvent.keyboard("+SUM(");
  mouse("pointerdown", 0, 1);
  mouse("pointermove", 2, 2);
  mouse("pointerup", 2, 2);
  await until(() => expect(field.value).toBe("=A1+SUM(B1:C3"));
  expect(JSON.parse(localStorage.getItem(typing()[0]!)!)).toMatchObject({
    entries: [{ at: { row: 4, col: 1 }, text: "=A1+SUM(B1:C3" }],
  });
  await userEvent.keyboard(")+{ArrowUp}{Shift>}{ArrowUp}{/Shift}");
  await until(() => expect(field.value).toBe("=A1+SUM(B1:C3)+B3:B4"));
  await userEvent.keyboard("{ArrowRight}");
  await until(() => expect(field.value).toBe("=A1+SUM(B1:C3)+C3"));
  await userEvent.keyboard("{Enter}");
  await until(() => expect(cell("B5")?.textContent).toBe(`${101 + 1215 + 303}`));
  expect(grid.active()).toEqual({ row: 5, col: 1 });
  // After a whole reference a click enters the formula, as it did.
  await userEvent.keyboard("=A1");
  click(8, 3);
  await until(() => expect(cell("B6")?.textContent).toBe("101"));
  expect(grid.active()).toEqual({ row: 8, col: 3 });
});

it("marks a formula whose result only Excel can work out, until it has one", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const b5 = () => root.querySelector('[role="gridcell"][aria-label="B5"]')?.textContent;
  root.focus();
  grid.select({ row: 4, col: 1 });
  await userEvent.keyboard("=SUM(INDIRECT(D1)*2){Enter}");
  await until(() => expect(b5()).toBe("?"));
  grid.select({ row: 4, col: 1 });
  await userEvent.keyboard("{Delete}");
  await until(() => expect(b5()).toBe(""));
});

it("points at cells of another sheet, and goes back to enter the formula", async () => {
  await using sheet = await openSheet();
  const { root, grid, panel } = sheet;
  const tab = (name: string) =>
    [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (one) => one.textContent === name,
    )!;
  const shows = (index: string) =>
    until(() => {
      const now = panel.querySelector<HTMLElement>('[role="grid"]')!;
      expect(now.dataset.sheet).toBe(index);
      expect(document.activeElement).toBe(now.querySelector("textarea"));
    });
  const b5 = () => panel.querySelector('[role="gridcell"][aria-label="B5"]')?.textContent;
  root.focus();
  grid.select({ row: 4, col: 1 });
  await userEvent.keyboard("={ArrowUp}");
  tab("Mia's mice").click();
  await shows("1");
  await userEvent.keyboard("{Escape}");
  await shows("0");
  expect(panel.querySelector('[aria-label="Undo"]')!.ariaDisabled).toBe("true");
  await userEvent.keyboard("=A1+");
  tab("Mia's mice").click();
  await shows("1");
  const text = () =>
    panel.querySelector<HTMLTextAreaElement>("[data-sheet-toolbar] textarea")!.value;
  expect(text()).toBe("=A1+");
  expect(typing()).toHaveLength(1);
  await userEvent.keyboard("{ArrowRight}");
  await until(() => expect(text()).toBe("=A1+'Mia''s mice'!B1"));
  await userEvent.keyboard("{Enter}");
  await shows("0");
  await until(() => expect(b5()).toBe("109"));
  await until(() => expect(typing()).toEqual([]));
  // After a click on a tab the keys go to the cells. Arrow keys on the tabs stay there.
  await userEvent.click(tab("Mia's mice"));
  await shows("1");
  tab("Mia's mice").focus();
  await userEvent.keyboard("{ArrowLeft}");
  await until(() =>
    expect(panel.querySelector<HTMLElement>('[role="grid"]')!.dataset.sheet).toBe("0"),
  );
  expect(document.activeElement).toBe(tab("Measurements"));
});

it("keeps what is typed right after a formula out of the sheet it took cells from", async () => {
  await using sheet = await openSheet();
  const { root, grid, panel } = sheet;
  const tab = (name: string) =>
    [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (one) => one.textContent === name,
    )!;
  const cell = (name: string) =>
    panel.querySelector(`[role="gridcell"][aria-label="${name}"]`)?.textContent;
  const shows = (index: string) =>
    until(() =>
      expect(panel.querySelector<HTMLElement>('[role="grid"]')!.dataset.sheet).toBe(index),
    );
  // All in the same moment, before the grid paints or another sheet can be on show.
  const press = (keys: readonly string[]) => {
    const field = panel.querySelector<HTMLTextAreaElement>('[role="grid"] textarea')!;
    for (const key of keys) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      if (key.length > 1 || event.defaultPrevented) continue;
      field.setRangeText(key, field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, data: key }));
    }
  };
  const bar = () => panel.querySelector<HTMLTextAreaElement>("[data-sheet-toolbar] textarea")!;
  root.focus();
  grid.select({ row: 4, col: 1 });
  await userEvent.keyboard("=");
  tab("Mia's mice").click();
  await shows("1");
  await userEvent.keyboard("{ArrowRight}");
  press(["Enter", "9", "9", "Enter", "7"]);
  await shows("0");
  await until(() => expect(cell("B6")).toBe("99"));
  expect(cell("B5")).toBe("8");
  await userEvent.keyboard("{Enter}");
  await until(() => expect(cell("B7")).toBe("7"));

  // The last arrow counts, also when Enter comes before the grid paints.
  sheet.shown().select({ row: 7, col: 1 });
  press(["=", "ArrowUp"]);
  await until(() => expect(bar().value).toBe("=B7"));
  press(["ArrowUp", "Enter"]);
  await until(() => expect(cell("B8")).toBe("99"));

  // What was selected in the bar is replaced from the other sheet, though nothing was typed yet.
  sheet.shown().select({ row: 4, col: 1 });
  await until(() => expect(bar().value).toBe("='Mia''s mice'!B1"));
  await userEvent.click(bar());
  await until(() => expect(bar().readOnly).toBe(false));
  bar().setSelectionRange(1, bar().value.length);
  tab("Mia's mice").click();
  await shows("1");
  await until(() => expect(cell("B1")).toBe("8"));
  press(["ArrowRight"]);
  await until(() => expect(bar().value).toMatch(/^='Mia''s mice'![A-C]1$/));
});

it("goes on in the formula bar with what was begun in the cell, and types nothing before the cell has answered", async () => {
  await using sheet = await openSheet();
  const { root, grid, panel } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const bar = panel.querySelector<HTMLTextAreaElement>("[data-sheet-toolbar] textarea")!;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await until(() => expect(bar.value).toBe("302"));
  await userEvent.keyboard("7");
  await userEvent.click(bar);
  await userEvent.keyboard("{End}8{Enter}");
  await until(() => expect(cell("B3")?.textContent).toBe("78"));

  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("5");
  await userEvent.click(bar);
  await userEvent.keyboard("{Backspace}{Enter}");
  await until(() => expect(cell("B3")?.textContent ?? "").toBe(""));

  grid.select({ row: 0, col: 0 });
  bar.focus();
  for (const key of ["Backspace", "b"]) {
    const press = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    bar.dispatchEvent(press);
  }
  expect(bar.readOnly).toBe(true);
  await until(() => expect(bar.readOnly).toBe(false));
  expect(bar.value).toBe("101");
  expect(cell("A1")?.textContent).toBe("101");
});

it("keeps keys for formatting and finding from the rest of the app", async () => {
  await using sheet = await openSheet();
  const field = sheet.root.querySelector("textarea")!;
  const mac = navigator.platform.startsWith("Mac");
  const press = (key: string) =>
    new KeyboardEvent("keydown", {
      key,
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    });
  const owned: string[] = [];
  const listen = (event: KeyboardEvent) => {
    if (surfaceOwnsShortcut(event)) owned.push(event.key);
  };
  window.addEventListener("keydown", listen, true);
  for (const key of ["b", "i", "u", "f", "k"]) field.dispatchEvent(press(key));
  window.removeEventListener("keydown", listen, true);
  expect(owned).toEqual(["b", "i", "u", "f"]);
});

it("moves cut cells where they are pasted, and formulas follow them", async () => {
  using _ = ownClipboard();
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const cut = () => root.querySelector<HTMLElement>("[data-cut-cells]")?.style.visibility;
  root.focus();
  grid.select({ row: 2, col: 3 });
  await userEvent.keyboard("=B3*2{Enter}");
  await until(() => expect(cell("D3")?.textContent).toBe("604"));
  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("{ControlOrMeta>}x{/ControlOrMeta}");
  await until(() => expect(cut()).toBe("visible"));
  expect(cell("B3")?.textContent).toBe("302");
  grid.select({ row: 5, col: 4 });
  // What is typed right after it is for the cells as they are then.
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}7{Enter}");
  await until(() => expect(cell("D3")?.textContent).toBe("14"));
  expect([cell("B3")?.textContent, cut()]).toEqual(["", "hidden"]);
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await until(() => expect(cell("D3")?.textContent).toBe("604"));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await until(() => expect(cell("B3")?.textContent).toBe("302"));
  expect(cell("D3")?.textContent).toBe("604");
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  await until(() => expect(root.textContent).toContain("Copy these cells again"));
  await userEvent.keyboard("{ControlOrMeta>}x{/ControlOrMeta}{Escape}");
  await until(() => expect(cut()).toBe("hidden"));
});

it("takes what was being typed, and no more, while a stopped workbook opens again", async () => {
  const workers: Worker[] = [];
  const Real = Worker;
  vi.stubGlobal(
    "Worker",
    class extends Real {
      constructor(...how: ConstructorParameters<typeof Worker>) {
        super(...how);
        workers.push(this);
      }
    },
  );
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => void vi.unstubAllGlobals());
  const sheet = cleanup.use(await openSheet(vi.fn()));
  const { root, grid, panel } = sheet;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("42");
  workers.at(-1)!.dispatchEvent(new Event("messageerror"));
  // Clicking its tab opens the workbook again.
  panel.querySelector<HTMLElement>('[role="tab"]')!.click();
  await until(() => expect(root.querySelector("textarea")).toBeNull());
  const tools = [...panel.querySelectorAll<HTMLElement>("[data-sheet-toolbar] button")];
  expect(tools.map((tool) => tool.ariaDisabled ?? `${tool.matches(":disabled")}`)).toEqual(
    tools.map(() => "true"),
  );
  await until(() => {
    const cell = panel.querySelector('[role="gridcell"][aria-label="B3"]');
    expect(cell?.textContent).toBe("42");
    expect(panel.querySelector("[data-sheet-editor] textarea")).not.toBeNull();
  });
  expect(workers).toHaveLength(2);
});

it("goes on where it was left once another file was shown", async () => {
  const file = {
    environmentId: EnvironmentId.make("local"),
    cwd: "/project",
    relativePath: `left-${randomUUID()}.xlsx`,
  };
  const sheet = `<sheetData><row r="1">${numberCell("A1", 118)}</row></sheetData>`;
  const src = URL.createObjectURL(new Blob([new Uint8Array(makeWorkbook({ Visits: sheet }))]));
  let editing: SheetDocument | null = null;
  const host = {
    file,
    open: (original: ArrayBuffer) => new SheetDocument(original, file, "ask", vi.fn(), randomUUID),
    Editor: SheetEditor,
    Toolbar: SheetToolbar,
    reload: vi.fn(),
    onDocument: (opened: SheetDocument | null) => {
      editing = opened;
    },
  };
  const shown = (name: string) => (
    <div style={{ display: "flex", width: 720, height: 440 }}>
      <ScientDocumentShelf className="flex min-w-0 flex-1 flex-col">
        {name === "workbook" ? (
          <ShelfItem shelfKey={name}>
            <SheetEditContext value={host}>
              <DocumentIdentityContext value={file.relativePath}>
                <OfficeFilePreview src={src} name={file.relativePath} kind="xlsx" isLocalFile />
              </DocumentIdentityContext>
            </SheetEditContext>
          </ShelfItem>
        ) : (
          <p>{name}</p>
        )}
      </ScientDocumentShelf>
    </div>
  );
  await using screen = await render(shown("workbook"));
  const grid = await until(() => {
    const handle = editing?.snapshot().grid;
    if (!handle) throw new Error("Waiting for the workbook");
    return handle;
  });
  grid.root.focus();
  await userEvent.keyboard("120{Enter}");
  await until(() => expect(editing!.snapshot().canUndo).toBe(true));
  const before = editing;

  await screen.rerender(shown("another file"));
  await screen.rerender(shown("workbook"));
  expect(editing).toBe(before);
  expect(grid.active()).toEqual({ row: 1, col: 0 });
  await screen.getByRole("button", { name: "Undo" }).click();
  await until(() => expect(editing!.snapshot()).toMatchObject({ dirty: false, canRedo: true }));
  URL.revokeObjectURL(src);
});

it("adds rows from a heading's menu, takes what is typed meanwhile, and undoes it", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const cell = (name: string) => root.querySelector(`[role="gridcell"][aria-label="${name}"]`);
  const item = (name: string) =>
    until(() => {
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      const found = items.find((one) => one.textContent === name);
      expect(found).toBeTruthy();
      return found!;
    });
  const heading = (row: number) => {
    const { left, top } = root.getBoundingClientRect();
    const { top: y, height } = grid.rect({ top: row, left: 0, bottom: row, right: 0 })!;
    return { clientX: left + 10, clientY: top + y + height / 2, bubbles: true, cancelable: true };
  };
  const press = (row: number, shiftKey = false) => {
    const init = { ...heading(row), shiftKey, pointerId: 1 };
    root.dispatchEvent(new PointerEvent("pointerdown", init));
    root.dispatchEvent(new PointerEvent("pointerup", init));
  };
  const menu = (row: number) =>
    root.dispatchEvent(new MouseEvent("contextmenu", { ...heading(row), button: 2 }));

  press(2);
  expect(grid.active()).toEqual({ row: 2, col: 0 });
  press(3, true);
  menu(3);
  (await item("Insert 2 rows below")).click();
  await userEvent.keyboard("nex{Backspace}w{Tab}5{Enter}{ArrowRight}late{Enter}");
  await until(() => expect(cell("A5")?.textContent).toBe("new"));
  await until(() => expect(cell("B5")?.textContent).toBe("5"));
  await until(() => expect(cell("B6")?.textContent).toBe("late"));
  expect(cell("A4")?.textContent).toBe("401");
  expect(cell("A7")?.textContent).toBe("501");

  menu(6);
  (await item("Delete row")).click();
  await until(() => expect(cell("A7")?.textContent).toBe("601"));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await until(() => expect(cell("A7")?.textContent).toBe("501"));
});

it("types in the first cell of a row whose heading was clicked, not in the sheet's last", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const { left, top } = root.getBoundingClientRect();
  const row = grid.rect({ top: 2, left: 0, bottom: 2, right: 0 })!;
  const at = { clientX: left + 10, clientY: top + row.top + row.height / 2, pointerId: 1 };
  root.dispatchEvent(new PointerEvent("pointerdown", { ...at, bubbles: true, cancelable: true }));
  root.dispatchEvent(new PointerEvent("pointerup", { ...at, bubbles: true }));
  expect(grid.range()).toEqual({ top: 2, left: 0, bottom: 2, right: 16_383 });
  await userEvent.keyboard("5{Enter}");
  const cell = root.querySelector('[role="gridcell"][aria-label="A3"]');
  await until(() => expect(cell?.textContent).toBe("5"));
  expect(grid.active()).toEqual({ row: 3, col: 0 });
});

it("changes the look of the selected cells from the keyboard and the toolbar, and shows it", async () => {
  await using sheet = await openSheet();
  sheet.panel.style.width = "1100px";
  const look = () => sheet.snapshot().look;
  const button = (name: string) =>
    until(() => {
      const found = [...sheet.panel.querySelectorAll<HTMLButtonElement>("button")].find(
        (one) => one.getAttribute("aria-label") === name && one.offsetParent !== null,
      );
      if (!found) throw new Error(name);
      return found;
    });
  const command = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
  sheet.grid.select({ anchor: { row: 1, col: 1 }, focus: { row: 2, col: 1 } });
  sheet.grid.root.focus();
  await userEvent.keyboard(`{${command}>}b{/${command}}`);
  const bold = await button("Bold");
  await until(() => expect(bold.getAttribute("aria-pressed")).toBe("true"));
  await userEvent.click(await button("Italic"));
  await until(() => expect(look()).toMatchObject({ bold: true, italic: true }));
  // The keys go to the cells again.
  await userEvent.keyboard("5{Enter}");
  await until(() => expect(sheet.snapshot().canUndo).toBe(true));
  sheet.grid.select({ row: 1, col: 1 });
  await userEvent.click(await button("Fill color"));
  await userEvent.click(
    await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="Yellow"]')!),
  );
  await until(() => expect(look()).toMatchObject({ bold: true, fillColor: "#ffd633" }));
  // Pressed twice in a row it is as before.
  bold.click();
  bold.click();
  await until(() => expect(look()?.bold).toBe(true));
  sheet.grid.select({ row: 8, col: 3 });
  await until(() => expect(look()).toMatchObject({ bold: false, fillColor: undefined }));
});

it("goes by the cell that was just selected, and says when it cannot format", async () => {
  await using sheet = await openSheet();
  sheet.panel.style.width = "1100px";
  const bold = await until(() => {
    const found = [...sheet.panel.querySelectorAll<HTMLElement>('button[aria-label="Bold"]')];
    return found.find((one) => one.checkVisibility()) ?? Promise.reject(new Error("No button"));
  });
  const look = () => sheet.snapshot().look;
  sheet.grid.select({ row: 1, col: 1 });
  await until(() => expect(look()?.bold).toBe(false));
  bold.click();
  await until(() => expect(sheet.snapshot().canUndo).toBe(true));
  await until(() => expect(look()?.bold).toBe(true));
  // The bold cell is still the one whose look is known.
  sheet.grid.select({ row: 3, col: 3 });
  bold.click();
  await until(() => expect(sheet.snapshot().version).toBe(2));
  await until(() => expect(look()?.bold).toBe(true));
  // Taken back before anything is known of the cell, it is that step and no other.
  sheet.grid.select({ row: 5, col: 5 });
  bold.click();
  sheet.panel.querySelector<HTMLElement>('button[aria-label="Undo"]')!.click();
  await until(() => expect(sheet.snapshot().version).toBe(4));
  expect(sheet.snapshot().canRedo).toBe(true);
  await until(() => expect(look()?.bold).toBe(false));
  sheet.grid.select({ row: 3, col: 3 });
  await until(() => expect(look()?.bold).toBe(true));
  sheet.grid.select({ anchor: { row: 0, col: 0 }, focus: { row: 20_000, col: 25 } });
  await until(() => expect(look()?.bold).toBe(false));
  bold.click();
  await until(() => expect(sheet.panel.textContent).toContain("Not formatted: A1:Z20001"));
  await until(() => expect(look()?.bold).toBe(false));
});

it("keeps the tools behind one button where there is no room", async () => {
  await using sheet = await openSheet();
  sheet.panel.style.width = "480px";
  const visible = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(`button[aria-label="${name}"]`)].find((one) =>
      one.checkVisibility(),
    );
  await until(() => expect(visible("Bold")).toBeUndefined());
  sheet.grid.select({ row: 1, col: 1 });
  await userEvent.click(await until(() => visible("Format") ?? Promise.reject(new Error())));
  const bold = await until(() => {
    const found = visible("Bold");
    if (!found) throw new Error("Not open yet");
    return found;
  });
  await userEvent.click(bold);
  await until(() => expect(sheet.snapshot().look?.bold).toBe(true));
  // It stays for the next one, and gives the keys back once it is closed.
  expect(visible("Bold")).toBe(bold);
  await userEvent.keyboard("{Escape}");
  await until(() => expect(visible("Bold")).toBeUndefined());
  await until(() => expect(sheet.root.contains(document.activeElement)).toBe(true));
});
