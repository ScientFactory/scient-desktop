// The theme editor is a floating panel placed by its left edge and resized by growing to the
// right, so its resize grip stays at the bottom right in either reading direction.
import "~/index.css";

import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThemeEditorPanel } from "./ThemeEditorPanel";

it.each(["ltr", "rtl"] as const)("keeps the resize grip at the bottom right (%s)", async (dir) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using screen = await render(
    <ThemeEditorPanel
      open
      onOpenChange={() => {}}
      onSaved={() => true}
      editingTheme={null}
      initialAppearance="dark"
      restoreTheme={() => {}}
    />,
  );
  const panel = screen.getByRole("dialog", { name: "Create theme" });
  await expect.element(panel).toBeVisible();
  const box = panel.element().getBoundingClientRect();
  const grip = panel.element().querySelector(".cursor-se-resize")!.getBoundingClientRect();
  expect(grip.right).toBe(box.right - 1);
  expect(grip.bottom).toBe(box.bottom - 1);
});
