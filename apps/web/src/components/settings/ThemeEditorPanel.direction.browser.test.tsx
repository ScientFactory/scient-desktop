// The theme editor in a right-to-left interface: the floating panel is placed by its left edge
// and grows to the right, so its resize grip stays at the bottom right; colour values are code and
// read left to right.
import "~/index.css";

import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThemeEditorPanel } from "./ThemeEditorPanel";

function renderPanel() {
  return render(
    <ThemeEditorPanel
      open
      onOpenChange={() => {}}
      onSaved={() => true}
      editingTheme={null}
      initialAppearance="dark"
      restoreTheme={() => {}}
    />,
  );
}

function setDirection(dir: "ltr" | "rtl") {
  document.documentElement.dir = dir;
  return { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
}

it.each(["ltr", "rtl"] as const)("keeps the resize grip at the bottom right (%s)", async (dir) => {
  using _direction = setDirection(dir);
  await using screen = await renderPanel();
  const panel = screen.getByRole("dialog", { name: "Create theme" });
  await expect.element(panel).toBeVisible();
  const box = panel.element().getBoundingClientRect();
  const grip = panel.element().querySelector(".cursor-se-resize")!.getBoundingClientRect();
  expect(grip.right).toBe(box.right - 1);
  expect(grip.bottom).toBe(box.bottom - 1);
});

it("shows colour values left to right in a right-to-left interface", async () => {
  using _direction = setDirection("rtl");
  await using _view = await renderPanel();
  await userEvent.click(page.getByRole("button", { name: "Choose Accent color" }));
  const fields = [
    page.getByRole("textbox", { name: "Accent hex value" }),
    page.getByRole("textbox", { name: "Accent picker hex value" }),
    page.getByRole("textbox", { name: "Accent picker RGB value" }),
  ];
  for (const field of fields) {
    await expect.element(field).toBeVisible();
    expect(getComputedStyle(field.element()).direction).toBe("ltr");
  }
});
