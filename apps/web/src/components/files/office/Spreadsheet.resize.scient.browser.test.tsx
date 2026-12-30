import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { openSheet, until } from "../../../../test/openSheet";
import { parseRange } from "./sheet-cells";

it("pans just enough to keep a visible edit on screen while narrowing", async () => {
  await using sheet = await openSheet();
  const { root, grid, resize } = sheet;
  root.scrollTop = 407;
  const cell = parseRange("J24")!;
  await until(() => expect(grid.rect(cell)?.top).toBeLessThan(120));
  const at = grid.rect(cell)!;
  await userEvent.click(root, { position: { x: at.left + 10, y: at.top + 10 } });
  await userEvent.keyboard("42");
  const input = root.querySelector("textarea")!;
  await until(() => expect(input.style.opacity).toBe("1"));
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
  await until(() => expect(grid.rect(parseRange("A1")!)?.top).toBe(grid.headers.height));
  await resize(340);
  expect([root.scrollLeft, root.scrollTop]).toEqual([0, 0]);
  await userEvent.keyboard("{Escape}");
  // The same cell is visible and selected, but the edit has ended.
  await resize(720);
  root.scrollTop = 407;
  await until(() => expect(grid.rect(cell)).toEqual(at));
  await resize(340);
  expect([root.scrollLeft, root.scrollTop]).toEqual([0, 407]);
});
