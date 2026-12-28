import { makeWorkbook, numberCell } from "@scientfactory/scient-sheets/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { randomUUID } from "~/lib/utils";
import type { SheetDocument } from "~/scient/sheets/sheetDocument";
import { SheetEditContext } from "~/scient/sheets/sheetEditContext";
import { render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";
import { parseRange } from "./sheet-cells";

import "~/index.css";

async function openSheet() {
  const rows = Array.from(
    { length: 60 },
    (_, i) =>
      `<row r="${i + 1}">${Array.from("ABCDEFGHIJKLMNOPQRST", (col, j) => numberCell(col + (i + 1), (i + 1) * 100 + j + 1)).join("")}</row>`,
  );
  const bytes = new Uint8Array(
    makeWorkbook({ Measurements: `<sheetData>${rows.join("")}</sheetData>` }),
  ).buffer;
  const panel = document.createElement("div");
  panel.style.cssText = "display:flex;width:720px;height:440px";
  panel.className = "bg-background text-foreground";
  document.body.append(panel);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => panel.remove());
  let sheet: SheetDocument | null = null;
  cleanup.use(
    await render(
      <SheetEditContext
        value={{
          file: {
            environmentId: EnvironmentId.make("local"),
            cwd: "/project",
            relativePath: `resize-${randomUUID()}.xlsx`,
          },
          resolve: "ask",
          reload: vi.fn(),
          onDocument: (opened) => {
            sheet = opened;
          },
        }}
      >
        <Spreadsheet
          bytes={bytes}
          original={bytes}
          view={{ digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } }}
          onDetails={vi.fn()}
          onError={(error) => {
            throw error;
          }}
        />
      </SheetEditContext>,
      { container: panel },
    ),
  );
  const grid = await vi.waitFor(() => {
    const handle = sheet?.snapshot().grid;
    if (!handle?.rect(parseRange("A1")!)) throw new Error("Waiting for cells");
    return handle;
  });
  const root = grid.root;
  const canvas = root.querySelector("canvas")!;
  const resize = async (width: number) => {
    panel.style.width = `${width}px`;
    await vi.waitFor(() => expect(canvas.clientWidth).toBe(root.clientWidth));
  };
  const dispose = cleanup.move();
  return { root, grid, resize, [Symbol.asyncDispose]: () => dispose.disposeAsync() };
}

it("holds the first visible cell and its offsets on every paint as the panel widens", async () => {
  await using sheet = await openSheet();
  const { root, grid, resize } = sheet;
  await resize(340);
  expect(root.scrollTop).toBe(0);
  root.scrollTo(321, 407);
  // F21 is one pixel behind the row headers and seven behind the column headers.
  const box = parseRange("F21")!;
  const place = () => grid.rect(box);
  await vi.waitFor(() =>
    expect(place()).toMatchObject({ left: grid.headers.width - 1, top: grid.headers.height - 7 }),
  );
  const start = place();
  const paints: ReturnType<typeof place>[] = [];
  using _stop = { [Symbol.dispose]: grid.watch(() => paints.push(place())) };
  await resize(840);
  await resize(390);
  expect([root.scrollLeft, root.scrollTop]).toEqual([321, 407]);
  expect(paints.length).toBeGreaterThan(0);
  for (const painted of paints) expect(painted).toEqual(start);
});

it("pans just enough to keep a visible edit on screen while narrowing", async () => {
  await using sheet = await openSheet();
  const { root, grid, resize } = sheet;
  root.scrollTop = 407;
  const cell = parseRange("J24")!;
  await vi.waitFor(() => expect(grid.rect(cell)?.top).toBeLessThan(120));
  const at = grid.rect(cell)!;
  await userEvent.click(root, { position: { x: at.left + 10, y: at.top + 10 } });
  await userEvent.keyboard("42");
  const input = root.querySelector("textarea")!;
  await vi.waitFor(() => expect(input.style.opacity).toBe("1"));
  let expectedLeft = 0;
  for (const width of [600, 480, 340, 720]) {
    await resize(width);
    expectedLeft = Math.max(expectedLeft, at.left + at.width + 1 - root.clientWidth);
    expect(root.scrollLeft).toBe(expectedLeft);
    expect(root.scrollTop).toBe(407);
    expect(input.value).toBe("42");
    expect(input.style.opacity).toBe("1");
    expect(input.getBoundingClientRect().right).toBeLessThanOrEqual(
      root.getBoundingClientRect().left + root.clientWidth,
    );
  }

  // Still editing J24, but reading the first rows. Narrowing must leave them alone.
  root.scrollTo(0, 0);
  await vi.waitFor(() => expect(grid.rect(parseRange("A1")!)?.top).toBe(grid.headers.height));
  await resize(340);
  expect([root.scrollLeft, root.scrollTop]).toEqual([0, 0]);
  await userEvent.keyboard("{Escape}");
  // The same cell is visible and selected, but the edit has ended.
  await resize(720);
  root.scrollTop = 407;
  await vi.waitFor(() => expect(grid.rect(cell)).toEqual(at));
  await resize(340);
  expect([root.scrollLeft, root.scrollTop]).toEqual([0, 407]);
});

it("keeps the horizontal offset near the end of the used range on a large expansion", async () => {
  await using sheet = await openSheet();
  const { root, grid, resize } = sheet;
  await resize(320);
  root.scrollTo(1261, 407);
  await vi.waitFor(() => expect(grid.rect(parseRange("U21")!)?.left).toBe(grid.headers.width + 19));
  await resize(1050);
  expect(root.scrollLeft).toBe(1261);
});

it("keeps the same place when reversing a resize before the worker catches up", async () => {
  await using sheet = await openSheet();
  const { root, grid, resize } = sheet;
  const cell = parseRange("J4")!;
  const at = grid.rect(cell)!;
  await userEvent.click(root, { position: { x: at.left + 10, y: at.top + 10 } });
  await userEvent.keyboard("{F2}");
  const input = root.querySelector("textarea")!;
  await vi.waitFor(() => expect(input.style.opacity).toBe("1"));
  using _busy = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(() => {});
  await resize(340);
  const narrow = grid.rect(cell);
  await resize(720);
  expect(grid.rect(cell)).toEqual(narrow);
  await userEvent.keyboard("{Escape}");
});
