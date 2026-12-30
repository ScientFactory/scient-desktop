import { makeWorkbook, numberCell } from "@scientfactory/scient-sheets/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
import { randomUUID } from "~/lib/utils";
import { moveWorkspaceFocus } from "~/lib/workspaceFocus";
import { openSheet, until } from "../../../test/openSheet";
import { render } from "../../../test/render";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";
import { ScientDocumentShelf, ShelfItem } from "../documentShelf/ScientDocumentShelf";
import { SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";
import { SheetEditor } from "./SheetEditor";
import { SheetToolbar } from "./SheetToolbar";

const typing = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("scient:sheet-typing:"));

it("can be left and used with the keyboard alone", async () => {
  await using sheet = await openSheet();
  const { root, panel } = sheet;
  const field = root.querySelector("textarea")!;
  expect(root.getAttribute("aria-readonly")).toBe("false");
  root.focus();
  await until(() => expect(document.activeElement).toBe(field));
  moveWorkspaceFocus(1);
  const toolbar = panel.querySelector("[data-sheet-toolbar]")!;
  expect(toolbar.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(field);
});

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

it("goes on past the filled cells with the arrow and page keys", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  root.focus();
  grid.select({ row: 2, col: 1 });
  const before = grid.used()!;
  for (let step = 0; step <= before.right + 1; step++) await userEvent.keyboard("{ArrowRight}");
  expect(grid.active().col).toBe(before.right + 3);
  for (let page = 0; page < 5; page++) await userEvent.keyboard("{PageDown}");
  expect(grid.active().row).toBeGreaterThan(before.bottom + 1);
});

it("shows why a formula was refused without covering the formula", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  const field = root.querySelector("textarea")!;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("=COUNTBLANK(A1:A3,2,3,4,5){Enter}");
  await until(() =>
    expect(root.querySelector('[role="status"]')?.textContent).toContain("COUNTBLANK"),
  );
  const [typed, said] = [field, root.querySelector('[role="status"]')].map((one) =>
    one!.getBoundingClientRect(),
  );
  expect(
    said!.left >= typed!.right || said!.top >= typed!.bottom || said!.bottom <= typed!.top,
  ).toBe(true);
});

it("writes down what is typed with every key, until it is entered or given up", async () => {
  await using sheet = await openSheet();
  const { root, grid } = sheet;
  root.focus();
  grid.select({ row: 2, col: 1 });
  await userEvent.keyboard("42");
  const [key = ""] = typing();
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
    entries: [{ kind: "enter", sheet: 0, at: { row: 2, col: 1 }, text: "42" }],
  });
  await userEvent.keyboard("{Escape}");
  expect(typing()).toEqual([]);
  await userEvent.keyboard("43{Enter}");
  await until(() => expect(typing()).toEqual([]));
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
