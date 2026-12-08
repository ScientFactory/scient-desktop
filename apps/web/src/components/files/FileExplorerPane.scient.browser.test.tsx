import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FileExplorerPane } from "./FileExplorerPane";

// The handle stands on the pane's start edge, the right one right to left: the arrow pointing
// away from the pane drags that edge outward and widens it.
it.each([
  ["ltr", "{ArrowLeft}", "{ArrowRight}"],
  ["rtl", "{ArrowRight}", "{ArrowLeft}"],
] as const)(
  "in a %s layout, %s widens the file explorer and %s narrows it",
  async (dir, widen, narrow) => {
    const storageKey = `test.fileExplorerWidth.${dir}`;
    try {
      await using _screen = await render(
        <div dir={dir} style={{ display: "flex", width: 1000 }}>
          <div style={{ flex: 1 }} />
          <FileExplorerPane resizable storageKey={storageKey} defaultWidth={256}>
            <div />
          </FileExplorerPane>
        </div>,
      );
      const handle = page.getByRole("separator", { name: "Resize file explorer" });
      await expect.element(handle).toHaveAttribute("aria-valuenow", "256");
      (handle.element() as HTMLElement).focus();
      await userEvent.keyboard(widen);
      await expect.element(handle).toHaveAttribute("aria-valuenow", "272");
      await userEvent.keyboard(narrow);
      await userEvent.keyboard(narrow);
      await expect.element(handle).toHaveAttribute("aria-valuenow", "240");
    } finally {
      localStorage.removeItem(storageKey);
    }
  },
);
