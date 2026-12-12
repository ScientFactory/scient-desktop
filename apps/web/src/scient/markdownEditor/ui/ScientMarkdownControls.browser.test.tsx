import { page } from "vitest/browser";
import "../../../index.css";

import { act, render } from "../../../../test/render";

import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { ScientMarkdownControls } from "./ScientMarkdownControls";

/**
 * The table picker once the menu's opening focus has landed. The menu moves focus into the grid a
 * frame after the picker appears, and the picker sends it on to 3 × 3; a pointer arriving first
 * would be overruled by that focus.
 */
async function openedTableSizePicker() {
  return vi.waitFor(() => {
    const picker = document.body.querySelector<HTMLElement>("[data-scient-table-size-picker]");
    expect(picker).not.toBeNull();
    expect(document.activeElement).toBe(
      picker!.querySelector('[aria-label="Insert table with 3 columns × 3 rows"]'),
    );
    return picker!;
  });
}

describe("table size picker", () => {
  // The size label reads like a formula, columns first, left to right, in a right-to-left
  // interface too: "6 × 3" is six columns, three rows.
  it("keeps the table size label left to right in a right-to-left interface", async () => {
    await using resources = new AsyncDisposableStack();
    const previousDirection = document.documentElement.getAttribute("dir");
    resources.defer(() => {
      if (previousDirection === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.dir = previousDirection;
    });
    document.documentElement.dir = "rtl";
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 900);
    resources.defer(() => page.viewport(previousViewport.width, previousViewport.height));

    const editorHost = document.createElement("div");
    document.body.append(editorHost);
    resources.defer(() => editorHost.remove());
    const controller = new ScientMarkdownEditorView({
      source: "A paragraph\n",
      revision: "r0",
      mode: "write",
      ariaLabel: "Document",
    });
    resources.defer(() => controller.destroy());
    const view = controller.mount(editorHost);
    expect(view.hasFocus(), "mounted editable document must accept focus").toBe(true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    // Controls work directly with the editor, without a route.
    await using screen = await render(
      <ScientMarkdownControls
        controller={controller}
        expanded
        onExpandedChange={() => undefined}
      />,
      { router: false },
    );
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!.click(),
    );
    const tableTrigger = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.trim() === "Table")!;
    await act(() => {
      tableTrigger.focus();
      tableTrigger.click();
    });

    const picker = await openedTableSizePicker();
    const sizeLabel = picker.querySelector<HTMLElement>("[data-scient-table-size-label]")!;
    expect(sizeLabel.dir).toBe("ltr");
    await act(() => {
      picker
        .querySelector<HTMLElement>('[aria-label="Insert table with 6 columns × 3 rows"]')!
        .dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(sizeLabel.textContent).toBe("6 × 3");
  });
});
