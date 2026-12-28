import type { ContextMenuItem } from "@t3tools/contracts/ipc";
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
  // Tailwind sizes the check in the app but not on this test page, so compare
  // structure: each row leads with its check or the check's spacer.
  const leading = [...document.querySelectorAll("[data-context-menu] button")].map((button) => [
    button.firstElementChild?.tagName.toLowerCase(),
    button.firstElementChild?.getAttribute("aria-hidden"),
  ]);
  expect(leading).toEqual([
    ["span", "true"],
    ["svg", "true"],
  ]);
  const [, checked] = rows();
  expect(checked!.checkLeft).toBeLessThan(checked!.labelLeft);
});
