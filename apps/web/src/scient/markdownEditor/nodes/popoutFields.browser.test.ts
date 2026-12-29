import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ScientMarkdownEditorView } from "../prosemirror/view";

/** The editor as a thread pop-out has it: this page's nodes, that window's events. */
function mountInPopout(source: string) {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  const host = popout.document.createElement("div");
  popout.document.body.append(host);
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    mode: "write",
    ariaLabel: "Document",
  });
  const view = controller.mount(host);
  const { InputEvent, KeyboardEvent, MouseEvent } = popout as typeof window;
  return {
    controller,
    view,
    InputEvent,
    KeyboardEvent,
    MouseEvent,
    [Symbol.dispose]() {
      controller.destroy();
      popout.close();
    },
  };
}

it.each([
  ["an equation", "Energy $x$ here", ".scient-markdown-math-source"],
  ["a citation", "Shown before [@key] here", ".scient-markdown-reference-source"],
  ["a footnote", "Shown[^1] here\n\n[^1]: Text", "textarea.scient-markdown-reference-source"],
  ["a definition", "[note]: https://example.org", ".scient-markdown-source-island-editor"],
])("opens and leaves the field of %s in a thread pop-out", async (_name, source, selector) => {
  using popout = mountInPopout(source);
  const { view, KeyboardEvent, MouseEvent } = popout;
  const field = view.dom.querySelector<HTMLTextAreaElement>(selector)!;
  const rendered = field.hidden ? view.dom.querySelector(".scient-markdown-math-render")! : null;
  for (const type of ["mousedown", "mouseup", "click"])
    (rendered ?? field).dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }),
    );
  if (rendered === null) field.focus();
  expect(field.hidden).toBe(false);
  expect(field.ownerDocument.activeElement).toBe(field);

  const pressEscape = (isComposing: boolean) => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing,
    });
    field.dispatchEvent(event);
    return event;
  };
  // The input method's own Escape cancels its text and stays in the field.
  expect(pressEscape(true).defaultPrevented).toBe(false);
  expect(field.ownerDocument.activeElement).toBe(field);
  pressEscape(false);
  expect(field.ownerDocument.activeElement).toBe(view.dom);
});

it("writes composed text once, when its composition ends, in a thread pop-out", () => {
  using popout = mountInPopout("Energy $x$ here");
  const { controller, view, InputEvent, MouseEvent } = popout;
  const field = view.dom.querySelector<HTMLTextAreaElement>(".scient-markdown-math-source")!;
  view.dom
    .querySelector(".scient-markdown-math-render")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  const dispatch = vi.spyOn(view, "dispatch");
  const writes = () => dispatch.mock.calls.filter(([tr]) => tr.docChanged).length;
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  field.value = "xs";
  field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  expect(writes()).toBe(0);
  field.value = "xש";
  field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(writes()).toBe(1);
  expect(controller.session.session.draftSource).toContain("xש");
});
