// The writing tools in a thread pop-out, which this page draws into another window: what React
// makes there is not an instance of this window's classes.
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

import { PortalContainerContext } from "~/components/ui/portal-container";
import { OwnerWindowContext } from "~/lib/ownerWindow";

import { act, render } from "../../../test/render";
import type { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";
import { useDocumentShortcuts } from "../markdownEditor/useDocumentShortcuts";
import { DockOverflowRow } from "./dockChrome";
import { DocumentReaderControls } from "./DocumentReaderControls";
import { InsertMenu } from "./InsertMenu";
import { isTextTarget, openFieldNow } from "./menuCommand";
import { ReaderBarHostContext, useHostedReaderShortcuts } from "./readerBarHost";

async function renderInPopout(ui: (body: HTMLElement) => ReactNode) {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  const { body } = popout.document;
  const resources = new AsyncDisposableStack();
  resources.defer(() => popout.close());
  // The app's stylesheet is not in this window.
  popout.document.head.innerHTML = "<style>.flex{display:flex}.shrink-0{flex-shrink:0}</style>";
  resources.use(
    await render(
      createPortal(
        <OwnerWindowContext value={popout}>
          <PortalContainerContext value={body}>{ui(body)}</PortalContainerContext>
        </OwnerWindowContext>,
        body,
      ),
      { router: false },
    ),
  );
  const find = <T extends HTMLElement>(selector: string) => {
    const element = body.querySelector<T>(selector);
    if (element === null) throw new Error(`expected ${selector} in the pop-out`);
    return element;
  };
  /** Dispatches an event of the pop-out's own; whether its default action still happens. */
  const { KeyboardEvent, MouseEvent, PointerEvent } = popout as typeof window;
  const press = (target: Element, init: KeyboardEventInit) =>
    act(() =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      ),
    );
  const mouseDown = (target: Element) =>
    act(() =>
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
    );
  const pointerMove = (target: Element, clientX: number, clientY: number) =>
    act(() =>
      target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX, clientY })),
    );
  return {
    body,
    find,
    press,
    mouseDown,
    pointerMove,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

it("focuses the field a command opens", async () => {
  function Caption() {
    const [editing, setEditing] = useState(false);
    return (
      <div>
        <button
          type="button"
          onClick={(event) => {
            const root = event.currentTarget.parentElement!;
            openFieldNow(
              () => setEditing(true),
              () => root.querySelector("input"),
            );
          }}
        />
        {editing ? <input /> : null}
      </div>
    );
  }
  await using popout = await renderInPopout(() => <Caption />);
  await act(() => popout.find("button").click());
  const field = popout.find("input");
  expect(field.ownerDocument.activeElement).toBe(field);
  expect(isTextTarget(field)).toBe(true);
});

it("moves toolbar groups that do not fit into More", async () => {
  await using popout = await renderInPopout(() => (
    <DockOverflowRow
      label="Tools"
      expanded
      onExpandedChange={() => undefined}
      groups={[1, 2, 3].map((priority) => ({
        id: `group-${priority}`,
        priority,
        estimatedWidth: 20,
        bar: <span style={{ display: "inline-block", width: 400 }} />,
        overflow: <span />,
      }))}
    />
  ));
  const shown = () =>
    [...popout.body.querySelectorAll("[data-dock-group]")].map((group) =>
      group.getAttribute("data-dock-group"),
    );
  await vi.waitFor(() => expect(shown()).toEqual(["group-3"]));
});

it("grows the table size grid as the pointer passes its edge", async () => {
  await using popout = await renderInPopout(() => (
    <InsertMenu actions={[]} layout={(_item, table) => table} onInsertTable={() => undefined} />
  ));
  await act(() => popout.find('button[aria-label="Insert"]').click());
  await act(() => popout.find('[data-slot="menu-sub-trigger"]').click());
  const rows = () =>
    Number(popout.find("[data-scient-table-size-rows]").dataset.scientTableSizeRows);
  await vi.waitFor(() => expect(rows()).toBeGreaterThan(0));
  const before = rows();
  await popout.pointerMove(popout.find("[data-scient-table-size-cell]"), 0, 0);
  const { bottom, left } = popout.find("[data-scient-table-size-viewport]").getBoundingClientRect();
  await popout.pointerMove(popout.body, left, bottom + 2);
  expect(rows()).toBeGreaterThan(before);
});

it("leaves a press in the reader's search field to the field", async () => {
  await using popout = await renderInPopout((body) => (
    <DocumentReaderControls
      sidebarPane={{ current: body }}
      label="PDF"
      ready
      page={1}
      pageCount={3}
      scale={1}
      sidebarOpen={false}
      searchOpen={false}
      onPage={() => undefined}
      focusDocument={() => undefined}
      onZoom={() => undefined}
      onActualSize={() => undefined}
      onFitWidth={() => undefined}
      onToggleSidebar={() => undefined}
      onToggleSearch={() => undefined}
      onShowSearch={() => undefined}
      shortcutLabel={() => ""}
      search={{
        query: "dose",
        current: 1,
        total: 2,
        notFound: false,
        focusRequest: 0,
        onQuery: () => undefined,
        onNavigate: () => undefined,
        onClear: () => undefined,
      }}
    />
  ));
  expect(await popout.mouseDown(popout.find(".scient-reader-search input"))).toBe(true);
});

it("keeps reader zoom keys out of the fields in a hosted bar", async () => {
  const execute = vi.fn(() => true);
  function Shortcuts() {
    useHostedReaderShortcuts({ current: execute });
    return null;
  }
  await using popout = await renderInPopout((body) => (
    <ReaderBarHostContext value={{ slot: body, onHosted: () => undefined }}>
      <Shortcuts />
      <input />
      <button type="button" />
    </ReaderBarHostContext>
  ));
  await popout.press(popout.find("input"), { key: "ArrowUp", code: "ArrowUp", altKey: true });
  expect(execute).not.toHaveBeenCalled();
  await popout.press(popout.find("button"), { key: "ArrowUp", code: "ArrowUp", altKey: true });
  expect(execute).toHaveBeenCalledExactlyOnceWith("pdf.zoomIn");
});

it("leaves Select all and Undo to a field beside the Markdown document", async () => {
  const controller = { selectAll: vi.fn(() => true), executeKeyboardCommand: vi.fn(() => true) };
  function Chrome() {
    const { shortcutHost, onShortcutKeyDown } = useDocumentShortcuts(
      controller as unknown as ScientMarkdownEditorView,
    );
    return (
      <div ref={shortcutHost} onKeyDown={onShortcutKeyDown}>
        <input />
      </div>
    );
  }
  await using popout = await renderInPopout(() => <Chrome />);
  const mod = /mac/iu.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const field = popout.find("input");
  expect(await popout.press(field, { key: "a", code: "KeyA", ...mod })).toBe(true);
  expect(await popout.press(field, { key: "z", code: "KeyZ", ...mod })).toBe(true);
  expect(await popout.press(field, { key: "b", code: "KeyB", ...mod })).toBe(true);
  expect(controller.selectAll).not.toHaveBeenCalled();
  expect(controller.executeKeyboardCommand).not.toHaveBeenCalled();
});
