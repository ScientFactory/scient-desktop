import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { moveWorkspaceFocus } from "~/lib/workspaceFocus";
import { openSheet } from "../../../test/openSheet";

const typing = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("scient:sheet-typing:"));

it("can be left and used with the keyboard alone", async () => {
  await using sheet = await openSheet();
  const { root, panel } = sheet;
  const field = root.querySelector("textarea")!;
  expect(root.getAttribute("aria-readonly")).toBe("false");
  root.focus();
  await vi.waitFor(() => expect(document.activeElement).toBe(field));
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
  const notes = await vi.waitFor(() => {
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
  await vi.waitFor(() => expect(notes.querySelectorAll("button")[0]!.textContent).toBe("Text"));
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
  await vi.waitFor(() =>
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
  await vi.waitFor(() => expect(typing()).toEqual([]));
});
