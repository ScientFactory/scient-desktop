import { EditorView as CodeMirrorView } from "@codemirror/view";
import { mSource } from "gt-react";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../../index.css";
import "../scient-markdown-editor.css";
import { act } from "../../../../test/render";
import { ScientMarkdownEditorView } from "./view";

/**
 * The caret moves between Source and the fields nested in Rendered (code blocks, image
 * captions, equations) at the same character, and the first key typed after switching lands
 * there.
 */

const CARET = "|";

/** The source with its caret marker removed, and the caret's offset. */
function marked(text: string): { source: string; caret: number } {
  const caret = text.indexOf(CARET);
  expect(caret).toBeGreaterThanOrEqual(0);
  return { source: text.slice(0, caret) + text.slice(caret + 1), caret };
}

function createFixture() {
  const stack = new AsyncDisposableStack();
  return {
    stack,
    async [Symbol.asyncDispose]() {
      await act(async () => {
        await stack.disposeAsync();
      });
    },
  };
}
type Fixture = ReturnType<typeof createFixture>;

function mount(fixture: Fixture, source: string) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: vi.fn(),
  });
  fixture.stack.defer(() => controller.destroy());
  const scroller = document.createElement("div");
  scroller.style.cssText = "height:400px;width:600px;overflow-y:auto;";
  const host = document.createElement("div");
  scroller.append(host);
  // Stands in for the host's switch button: focus leaves the editor for it.
  const button = document.createElement("button");
  button.textContent = "Source";
  document.body.append(scroller, button);
  fixture.stack.defer(() => {
    scroller.remove();
    button.remove();
  });
  const view = controller.mount(host);
  return {
    controller,
    view,
    scroller,
    button,
    source: () => controller.session.session.draftSource,
    capture: () => controller.captureViewAnchor(scroller)?.selection ?? null,
    /** Continues from Source's selection, with focus on the switch button as in the app. */
    apply: async (anchor: number, head = anchor) => {
      button.focus();
      await act(() =>
        controller.applyViewAnchor({ selection: { anchor, head }, top: null }, scroller),
      );
    },
  };
}

function positionOf(view: EditorView, type: string): number {
  let found = -1;
  view.state.doc.descendants((node, position) => {
    if (found < 0 && node.type.name === type) found = position;
    return found < 0;
  });
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
}

function expectNodeSelected(view: EditorView, position: number): void {
  const selection = view.state.selection;
  expect(selection).toBeInstanceOf(NodeSelection);
  expect(selection.from).toBe(position);
}

function codeMirror(view: EditorView, position: number): CodeMirrorView {
  const content = (view.nodeDOM(position) as HTMLElement).querySelector<HTMLElement>(".cm-content");
  expect(content).not.toBeNull();
  return CodeMirrorView.findFromDOM(content!)!;
}

function codeSelection(editor: CodeMirrorView) {
  const { anchor, head } = editor.state.selection.main;
  return { anchor, head };
}

function caption(view: EditorView): HTMLTextAreaElement {
  const field = view.dom.querySelector<HTMLTextAreaElement>(
    "textarea.scient-markdown-image-caption",
  );
  expect(field).not.toBeNull();
  return field!;
}

describe("caret in a code block across views", () => {
  it("opens the code at Source's caret without focus, then takes the first key there", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\n\n```js\nlet al|pha = 1;\nnext();\n```\n");
    const t = mount(fixture, source);
    const position = positionOf(t.view, "code_block");
    await t.apply(caret);
    expectNodeSelected(t.view, position);
    const editor = codeMirror(t.view, position);
    expect(codeSelection(editor)).toEqual({ anchor: 6, head: 6 });
    // Placing the caret takes no focus.
    expect(document.activeElement).toBe(t.button);

    await act(() => t.controller.focus());
    expect(editor.hasFocus).toBe(true);
    await userEvent.keyboard("Q");
    expect(t.source()).toBe("Intro\n\n```js\nlet alQpha = 1;\nnext();\n```\n");
    expect(t.capture()).toEqual({ anchor: caret + 1, head: caret + 1 });
  });

  it("hands the code its caret through the host's switch to a hidden view", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\n\n```js\nlet al|pha = 1;\n```\n");
    const t = mount(fixture, source);
    const editor = codeMirror(t.view, positionOf(t.view, "code_block"));
    await act(() => t.controller.setActive(false));
    t.button.focus();
    await act(() => {
      // As richViewParticipant.activate: caret while hidden, shown, the line, then focus.
      t.controller.applyViewAnchor(
        { selection: { anchor: caret, head: caret }, top: null },
        t.scroller,
      );
      t.controller.setActive(true);
      const top = t.controller.captureViewAnchor(t.scroller)?.top ?? null;
      t.controller.applyViewAnchor({ selection: null, top }, t.scroller);
      t.controller.focus();
    });
    expect(editor.hasFocus).toBe(true);
    await userEvent.keyboard("Q");
    expect(t.source()).toBe("Intro\n\n```js\nlet alQpha = 1;\n```\n");
  });

  it("keeps CRLF line ends and maps past them", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\r\n\r\n```js\r\nlet a = 1;\r\n|next();\r\n```\r\n");
    const t = mount(fixture, source);
    const editor = codeMirror(t.view, positionOf(t.view, "code_block"));
    await t.apply(caret);
    expect(codeSelection(editor)).toEqual({ anchor: 11, head: 11 });
    await act(() => t.controller.focus());
    await userEvent.keyboard("Q");
    expect(t.source()).toBe("Intro\r\n\r\n```js\r\nlet a = 1;\r\nQnext();\r\n```\r\n");
    expect(t.capture()).toEqual({ anchor: caret + 1, head: caret + 1 });
  });

  it("maps a caret near the end of a long CRLF code block both ways", async () => {
    await using fixture = createFixture();
    const line = "console.log(12345678901234567);";
    const lines = Array.from({ length: 20_000 }, (_, index) => `${line} // ${index}`);
    const { source, caret } = marked(
      `Intro\r\n\r\n\`\`\`js\r\n${lines.slice(0, -1).join("\r\n")}\r\n${line} // |19999\r\n\`\`\`\r\n`,
    );
    const t = mount(fixture, source);
    const editor = codeMirror(t.view, positionOf(t.view, "code_block"));
    await t.apply(caret);
    // Each earlier line end is one character in the field and two in the source.
    const expected = source.indexOf("```js\r\n") + 7;
    const field = caret - expected - 19_999;
    expect(codeSelection(editor)).toEqual({ anchor: field, head: field });
    await act(() => t.controller.focus());
    await userEvent.click(t.button);
    expect(t.capture()).toEqual({ anchor: caret, head: caret });
  });

  it("keeps a backward selection's direction both ways", async () => {
    await using fixture = createFixture();
    const source = "Intro\n\n```js\nlet alpha = 1;\n```\n";
    const t = mount(fixture, source);
    const start = source.indexOf("alpha");
    await t.apply(start + 5, start);
    const editor = codeMirror(t.view, positionOf(t.view, "code_block"));
    expect(codeSelection(editor)).toEqual({ anchor: 9, head: 4 });
    await act(() => t.controller.focus());
    await userEvent.click(t.button);
    expect(t.capture()).toEqual({ anchor: start + 5, head: start });
  });

  it("gives Source the caret of code focused from the keyboard", async () => {
    await using fixture = createFixture();
    const source = "Intro\n\n```js\nlet alpha = 1;\nnext();\n```\n";
    const t = mount(fixture, source);
    const position = positionOf(t.view, "code_block");
    const editor = codeMirror(t.view, position);
    // Focus arrives without a click (Tab): the block is selected all the same.
    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 18 } });
    });
    expectNodeSelected(t.view, position);
    expect(editor.hasFocus).toBe(true);
    await userEvent.click(t.button);
    // Code offset 18 is after "nex" on the second line.
    const after = source.indexOf("t();");
    expect(t.capture()).toEqual({ anchor: after, head: after });
  });

  it("opens code the source does not show verbatim at its start, not at a guess", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\n\n  ```\n  a\n   |b\n  ```\n");
    const t = mount(fixture, source);
    const position = positionOf(t.view, "code_block");
    await t.apply(caret);
    expectNodeSelected(t.view, position);
    const editor = codeMirror(t.view, position);
    expect(codeSelection(editor)).toEqual({ anchor: 0, head: 0 });
    await act(() => t.controller.focus());
    expect(editor.hasFocus).toBe(true);
  });

  it("selects a diagram card rather than hiding a caret in its code", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\n\n```mermaid\ngraph TD\nA-->|B\n```\n");
    const t = mount(fixture, source);
    const position = positionOf(t.view, "code_block");
    await t.apply(caret);
    expectNodeSelected(t.view, position);
    expect(document.activeElement).toBe(t.button);
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
  });
});

describe("caret in an image caption across views", () => {
  const CAPTIONED = 'Intro\n\n![A plot](plot.png "Cap|tion here")\n\nAfter\n';

  it("opens the caption at Source's caret without focus, then takes the first key there", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked(CAPTIONED);
    const t = mount(fixture, source);
    await t.apply(caret);
    expectNodeSelected(t.view, positionOf(t.view, "image"));
    const field = caption(t.view);
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3]);
    expect(document.activeElement).toBe(t.button);

    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(field);
    await userEvent.keyboard("Z");
    expect(t.source()).toBe('Intro\n\n![A plot](plot.png "CapZtion here")\n\nAfter\n');
    await userEvent.click(t.button);
    expect(t.capture()).toEqual({ anchor: caret + 1, head: caret + 1 });
  });

  it("gives Source the caption's backward selection", async () => {
    await using fixture = createFixture();
    const { source } = marked(CAPTIONED);
    const t = mount(fixture, source);
    const field = caption(t.view);
    await act(() => {
      field.focus();
      field.setSelectionRange(3, 7, "backward");
    });
    expectNodeSelected(t.view, positionOf(t.view, "image"));
    await userEvent.click(t.button);
    const start = source.indexOf("Caption");
    expect(t.capture()).toEqual({ anchor: start + 7, head: start + 3 });

    const back = mount(fixture, source);
    await back.apply(start + 7, start + 3);
    const backField = caption(back.view);
    expect([
      backField.selectionStart,
      backField.selectionEnd,
      backField.selectionDirection,
    ]).toEqual([3, 7, "backward"]);
  });

  it("keeps the text caret where the image's source span is not known", async () => {
    await using fixture = createFixture();
    // The parser gives no inline span for a standalone image titled in single quotes.
    const { source, caret } = marked("Intro\n\n![A](p.png 'Sin|gle')\n");
    const t = mount(fixture, source);
    await t.apply(caret);
    expect(t.view.state.selection).toBeInstanceOf(TextSelection);
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
  });

  it("does not guess inside a caption written with an escape", async () => {
    await using fixture = createFixture();
    const source = 'Intro\n\n![A plot](plot.png "Esc \\" quote")\n';
    const t = mount(fixture, source);
    expect(t.view.state.doc.nodeAt(positionOf(t.view, "image"))?.attrs.title).toBe('Esc " quote');
    await t.apply(source.indexOf("quote"));
    expect(t.view.state.selection).toBeInstanceOf(TextSelection);
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
  });

  it("keeps the text caret for an image inside a paragraph, which shows no caption", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked('See ![A](p.png "Cap|tion") here.\n');
    const t = mount(fixture, source);
    await t.apply(caret);
    expect(t.view.state.selection).toBeInstanceOf(TextSelection);
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
  });
});

describe("equation field in a CRLF document", () => {
  it("writes multiline TeX back with CRLF and takes the first key at Source's caret", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\r\n\r\n$$\r\na \\\\\r\n|b\r\n$$\r\n\r\nEnd\r\n");
    const t = mount(fixture, source);
    await t.apply(caret);
    await act(() => t.controller.focus());
    const field = document.activeElement as HTMLTextAreaElement;
    expect(field.classList.contains("scient-markdown-math-source")).toBe(true);
    expect(field.value).toBe("a \\\\\nb");
    await userEvent.keyboard("z");
    expect(t.controller.session.pendingWriteback).toBeNull();
    expect(t.source()).toBe("Intro\r\n\r\n$$\r\na \\\\\r\nzb\r\n$$\r\n\r\nEnd\r\n");
    await userEvent.click(t.button);
    expect(t.capture()).toEqual({ anchor: caret + 1, head: caret + 1 });
  });
});
