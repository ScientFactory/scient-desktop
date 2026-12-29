import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { openSheet } from "../../../../test/openSheet";
import { parseRange } from "./sheet-cells";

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
