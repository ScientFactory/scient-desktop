import type { ContextMenuItem } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";

function open(items: readonly ContextMenuItem[]) {
  void showContextMenuFallback(items);
  return { [Symbol.dispose]: () => dismissContextMenu() };
}

function rows() {
  return [...document.querySelectorAll<HTMLButtonElement>("[data-context-menu] button")].map(
    (button) => ({
      labelLeft: button.querySelector("span.flex-1")!.getBoundingClientRect().left,
      checkLeft: button.querySelector("svg")?.getBoundingClientRect().left,
    }),
  );
}

it("starts every label at one edge when only some rows are checkable", () => {
  using _menu = open([
    { id: "pin", label: "Pin" },
    { id: "keep-awake", label: "Keep computer awake until done", checked: false },
    { id: "follow", label: "Follow settings", checked: true },
    { id: "rename", label: "Rename…" },
  ]);
  const [pin, keepAwake, follow, rename] = rows();
  expect(new Set(rows().map((row) => row.labelLeft)).size).toBe(1);
  expect(keepAwake!.checkLeft).toBeUndefined();
  expect(follow!.checkLeft).toBeGreaterThan(follow!.labelLeft);
  expect([pin, rename].every((row) => row!.checkLeft === undefined)).toBe(true);
});

it("keeps the leading check column when every row is checkable", () => {
  using _menu = open([
    { id: "default", label: "Project default", checked: false },
    { id: "work", label: "Work", checked: true },
  ]);
  const [unchecked, checked] = rows();
  expect(unchecked!.labelLeft).toBe(checked!.labelLeft);
  expect(checked!.checkLeft).toBeLessThan(checked!.labelLeft);
});
