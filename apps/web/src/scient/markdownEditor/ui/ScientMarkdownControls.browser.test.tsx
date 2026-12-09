import { page } from "vitest/browser";
import "../../../index.css";

import { render as _fixtureRender, act } from "../../../../test/render";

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
  async function _cleanupFixture0(_fixture: _Fixture) {
    for (const cleanup of _fixture.cleanups.splice(0)) await cleanup();
    _clearOwnedDOM(_fixture);
    vi.unstubAllGlobals();
  }

  async function fixture(_fixture: _Fixture, source = "A paragraph\n") {
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 900);
    _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
    const lifetime = _fixture.stack.use(new AsyncDisposableStack());
    const controller = new ScientMarkdownEditorView({
      source,
      revision: "r0",
      mode: "write",
      ariaLabel: "Document",
    });
    lifetime.defer(() => controller.destroy());
    const editorHost = document.createElement("div");
    const controlsHost = document.createElement("div");
    document.body.append(_ownDOM(_fixture, controlsHost), _ownDOM(_fixture, editorHost));
    const view = controller.mount(editorHost);
    expect(view.hasFocus(), "mounted editable document must accept focus").toBe(true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    const root = lifetime.use(
      await _fixtureRender(null, { container: controlsHost, router: false }),
    );
    _fixture.cleanups.push(() => lifetime.disposeAsync());
    await act(
      async () =>
        await root.rerender(
          <ScientMarkdownControls
            controller={controller}
            expanded
            onExpandedChange={() => undefined}
          />,
        ),
    );
    return { view, controller, controlsHost };
  }

  // The size label reads like a formula, columns first, left to right, in a right-to-left
  // interface too: "6 × 3" is six columns, three rows.
  it("keeps the table size label left to right in a right-to-left interface", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    document.documentElement.dir = "rtl";
    _fixture.stack.defer(() => document.documentElement.removeAttribute("dir"));

    const { controlsHost } = await fixture(_fixture);
    await act(() =>
      controlsHost.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!.click(),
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

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    cleanups: [] as Array<() => Promise<void>>,
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
