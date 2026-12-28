import { EditorView as CodeMirrorView } from "@codemirror/view";
import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import { mSource } from "gt-react";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../../index.css";
import "../scient-markdown-editor.css";
import { act } from "../../../../test/render";
import { reconcileMarkdownDocument } from "../persistence/markdownPersistenceRegistry";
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
    /** Shows outside changes, each of one text to the next, as the host does. */
    outside: async (...texts: string[]) => {
      const previousSource = controller.session.session.draftSource;
      let source = previousSource;
      for (let index = 0; index < texts.length; index += 2) {
        const [from, replacement] = texts.slice(index) as [string, string];
        expect(source).toContain(from);
        source = source.replace(from, () => replacement);
      }
      const { patches } = reconcileMarkdownDocument(previousSource, previousSource, source)!;
      const update = {
        previousSource,
        source,
        patches,
        editVersion: controller.session.session.editVersion + 1,
      } as unknown as MarkdownExternalUpdate;
      const prepared = controller.session.prepareSourceUpdate(update);
      if (prepared.kind !== "ready") throw new Error(prepared.kind);
      await act(() =>
        expect(controller.applyPreparedSourceUpdate(prepared, { patches: update.patches })).toBe(
          true,
        ),
      );
      expect(controller.session.session.draftSource).toBe(update.source);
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
    // Changes on both sides of the selected "z" leave a caret: typing replaces nothing.
    await act(() => field.setSelectionRange(5, 6));
    await t.outside("\\\\\r\n", "\\\\\r\n1+", "b\r\n$$", "c\r\n$$");
    await userEvent.keyboard("y");
    expect(t.source()).toContain("\r\ny1+zc\r\n$$");
    await userEvent.click(t.button);
    expect(t.capture()).toEqual({ anchor: caret + 1, head: caret + 1 });
  });
});

/**
 * An outside change to the block the writer is typing in keeps the block's element, so its field
 * may stay focused with no focus event to continue from.
 */
describe("typing on in a field after an outside change to its block", () => {
  const CAPTIONED = 'Intro\n\n![A plot](plot.png "Caption here")\n\nAfter\n';

  it.each([
    ["title after the caret", "here", "there", 'plot](plot.png "CapXYtion there")'],
    ["title around the caret", "Caption", "Title", 'plot](plot.png "XYTitle here")'],
    ["title before the caret", '"Ca', '"A ca', 'plot](plot.png "A capXYtion here")'],
    ["alternative text", "A plot", "The plot", 'The plot](plot.png "CapXYtion here")'],
    ["source", "plot.png", "other/plot.png", 'plot](other/plot.png "CapXYtion here")'],
  ])("saves keys typed in an image caption: %s", async (_, from, to, expected) => {
    await using fixture = createFixture();
    const t = mount(fixture, CAPTIONED);
    const field = caption(t.view);
    await act(() => {
      field.focus();
      field.setSelectionRange(3, 3);
    });
    await t.outside(from, to);
    expect(document.activeElement).toBe(caption(t.view));
    await userEvent.keyboard("XY");
    expect(t.source()).toContain(expected);
    const position = positionOf(t.view, "image");
    expectNodeSelected(t.view, position);
    expect(caption(t.view).value).toBe(t.view.state.doc.nodeAt(position)!.attrs.title);
    // Leaving the field writes nothing more.
    const saved = t.source();
    await userEvent.click(t.button);
    expect(t.source()).toBe(saved);
  });

  it("goes on in the editor when the outside change removed the caption", async () => {
    await using fixture = createFixture();
    const t = mount(fixture, CAPTIONED);
    const field = caption(t.view);
    await act(() => {
      field.focus();
      field.setSelectionRange(3, 3);
    });
    await t.outside(' "Caption here"', "");
    expect(field.hidden).toBe(true);
    expect(document.activeElement).toBe(t.view.dom);
    expect(t.source()).toBe("Intro\n\n![A plot](plot.png)\n\nAfter\n");
  });

  it("saves keys typed in a caption after a change shown without its patches", async () => {
    await using fixture = createFixture();
    const t = mount(fixture, CAPTIONED);
    const field = caption(t.view);
    await act(() => {
      field.focus();
      field.setSelectionRange(3, 3);
    });
    const previousSource = t.source();
    const start = previousSource.indexOf("here");
    const prepared = t.controller.session.prepareSourceUpdate({
      previousSource,
      source: previousSource.replace("here", "there"),
      patches: [{ start, end: start + 4, replacement: "there" }],
      editVersion: t.controller.session.session.editVersion + 1,
    });
    if (prepared.kind !== "ready") throw new Error(prepared.kind);
    await act(() => expect(t.controller.applyPreparedSourceUpdate(prepared)).toBe(true));
    expect(document.activeElement).toBe(field);
    await userEvent.keyboard("XY");
    expect(t.source()).toContain('"CapXYtion there"');
  });

  it("keeps the code selected, with its caret, and saves the next keys", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\n\n```js\nlet al|pha = 1;\nnext();\n```\n");
    const t = mount(fixture, source);
    await t.apply(caret);
    await act(() => t.controller.focus());
    await t.outside("let", "const");
    const position = positionOf(t.view, "code_block");
    const editor = codeMirror(t.view, position);
    expect(editor.hasFocus).toBe(true);
    expect(codeSelection(editor)).toEqual({ anchor: 8, head: 8 });
    await userEvent.keyboard("QZ");
    expect(t.source()).toBe("Intro\n\n```js\nconst alQZpha = 1;\nnext();\n```\n");
    expect(editor.state.doc.toString()).toBe("const alQZpha = 1;\nnext();");
    expectNodeSelected(t.view, position);
    expect(t.capture()).toEqual({ anchor: caret + 4, head: caret + 4 });
    // Text put right before a selection that starts alike stays when typing replaces it.
    await act(() => editor.dispatch({ selection: { anchor: 19, head: 25 } }));
    await t.outside("next()", "ne/next()");
    await userEvent.keyboard("go");
    expect(t.source()).toBe("Intro\n\n```js\nconst alQZpha = 1;\nne/go;\n```\n");
  });

  it.each([
    ["after the caret", "@old", "@older", 2, "See [@oXYlder] here.\n"],
    ["before the caret", "@old", "see @old", 4, "See [see @oldXY] here.\n"],
    ["around the caret", "@old", "@new", 2, "See [@XYnew] here.\n"],
    ["beside the citation", "here", "there", 4, "See [@oldXY] there.\n"],
  ])("saves keys typed in a citation changed %s", async (_, from, to, caret, expected) => {
    await using fixture = createFixture();
    const t = mount(fixture, "See [@old] here.\n");
    const field = () =>
      t.view.dom.querySelector<HTMLInputElement>("input.scient-markdown-reference-source")!;
    const opened = field();
    await act(() => {
      opened.focus();
      opened.setSelectionRange(caret, caret);
    });
    await t.outside(from, to);
    expect(document.activeElement).toBe(field());
    await userEvent.keyboard("XY");
    expect(t.source()).toBe(expected);
    expect(t.source()).toContain(`[${field().value}]`);
  });

  it("saves keys typed in a footnote's text on top of the change", async () => {
    await using fixture = createFixture();
    const t = mount(fixture, "See[^a].\n\n[^a]: Old text\n");
    const field = t.view.dom.querySelector<HTMLTextAreaElement>(
      "textarea.scient-markdown-footnote-body",
    )!;
    await act(() => {
      field.focus();
      field.setSelectionRange(8, 8);
    });
    await t.outside("Old", "Newer");
    expect(document.activeElement).toBe(field);
    await userEvent.keyboard("XY");
    expect(t.source()).toBe("See[^a].\n\n[^a]: Newer textXY\n");
    expect(field.value).toBe("Newer textXY");
  });

  // regression: the line diff took Bob's equal line for the selected one, and typing replaced it.
  const note = (...lines: string[]) => `See[^a].\n\n[^a]: ${lines.join("\n    ")}\n`;
  const aligned = (...lines: string[]) =>
    `$$\n\\begin{aligned}\n${lines.join("\n")}\n\\end{aligned}\n$$\n`;
  it.each(
    (["forward", "backward"] as const).flatMap((direction) => [
      {
        direction,
        name: "a footnote",
        field: "textarea.scient-markdown-footnote-body",
        selected: "Draft",
        before: note("Alice:", "Draft", "Bob:", "Draft", "Footer"),
        after: note("Alice:", "Approved", "Bob Smith:", "Draft", "Footer revised"),
        typed: note("Alice:", "QApproved", "Bob Smith:", "Draft", "Footer revised"),
      },
      {
        direction,
        name: "an equation",
        field: "textarea.scient-markdown-math-source",
        selected: "10",
        before: aligned("a &=", "10", "\\\\ b &=", "10", "\\\\ c &= 30"),
        after: aligned("a_1 &=", "25", "\\\\ b_1 &=", "10", "\\\\ c &= 34"),
        typed: aligned("aQ_1 &=", "25", "\\\\ b_1 &=", "10", "\\\\ c &= 34"),
      },
    ]),
  )(
    "never moves a $direction selection in $name to equal text elsewhere",
    async ({ direction, field: selector, selected, before, after, typed }) => {
      await using fixture = createFixture();
      const t = mount(fixture, before);
      const field = t.view.dom.querySelector<HTMLTextAreaElement>(selector)!;
      // Opens the equation's field.
      await t.apply(before.indexOf(selected));
      await act(() => {
        field.focus();
        const start = field.value.indexOf(selected);
        field.setSelectionRange(start, start + selected.length, direction);
      });
      await t.outside(before, after);
      expect(document.activeElement).toBe(field);
      await userEvent.keyboard("Q");
      expect(t.source()).toBe(typed);
    },
  );

  // regression: the selection went into the field after the deleted one, and typing replaced it.
  it.each(
    (["forward", "backward"] as const).flatMap((direction) =>
      [
        {
          name: "an equation above code",
          deleted: "$$\n10\n$$\n\n",
          kept: "```js\nconst rate = 10\n```\n",
        },
        {
          name: "an equation above an equation",
          deleted: "$$\nb = 10\n$$\n\n",
          kept: "$$\na = 10\n$$\n",
        },
        {
          name: "an equation in a sentence",
          deleted: "$10$ and ",
          kept: "$x + 10$ are equal.\n",
        },
        {
          name: "a captioned image above code",
          deleted: '![A](a.png "10")\n\n',
          kept: "```js\nrate = 10\n```\n",
        },
        {
          name: "code above code",
          deleted: "```js\n10\n```\n\n",
          kept: "```js\nrate = 10\n```\n",
        },
        {
          name: "an equation and the code above it",
          deleted: "```js\nx\n```\n\n$$\n10\n$$\n\n",
          kept: "```js\nrate = 10\n```\n",
        },
      ].map((row) => ({ ...row, direction })),
    ),
  )(
    "leaves a caret when $name with a $direction selection is deleted",
    async ({ deleted, kept, direction }) => {
      await using fixture = createFixture();
      const t = mount(fixture, `Intro\n\n${deleted}${kept}`);
      const start = t.source().indexOf("10");
      const range = [start, start + 2] as const;
      await (direction === "forward" ? t.apply(...range) : t.apply(range[1], range[0]));
      await act(() => t.controller.focus());
      expect(document.activeElement).not.toBe(t.view.dom);
      await t.outside(deleted, "");
      await userEvent.keyboard("Q");
      expect(t.source()).toContain("Q");
      expect(t.source().replace("Q", "")).toBe(`Intro\n\n${kept}`);
    },
  );
});
