import { mSource } from "gt-react";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../../index.css";
import "../scient-markdown-editor.css";
import { act } from "../../../../test/render";
import { ScientMarkdownEditorView, type ScientMarkdownUploadedImage } from "./view";

/**
 * The caret moves between Source and Rendered inside an equation's TeX: Rendered opens the
 * equation's field with the same caret, and Source gets the offset inside the TeX, not the
 * equation's start.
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

function mount(
  fixture: Fixture,
  source: string,
  extra: Partial<ConstructorParameters<typeof ScientMarkdownEditorView>[0]> = {},
) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: vi.fn(),
    ...extra,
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
  };
}

function mathPositions(view: EditorView): number[] {
  const positions: number[] = [];
  view.state.doc.descendants((node, position) => {
    if (node.type.name === "inline_math" || node.type.name === "display_math")
      positions.push(position);
  });
  return positions;
}

function fieldAt(view: EditorView, position: number): HTMLTextAreaElement {
  const field = (view.nodeDOM(position) as HTMLElement).querySelector<HTMLTextAreaElement>(
    ":scope > textarea.scient-markdown-math-source",
  );
  expect(field).not.toBeNull();
  return field!;
}

function caretAnchor(offset: number) {
  return { selection: { anchor: offset, head: offset }, top: null };
}

/** Each source holds one caret inside one equation's TeX, at TeX offset `tex`. */
const EQUATIONS: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
  readonly node: "inline_math" | "display_math";
  readonly tex: number;
  /** Which equation of the document holds the caret. */
  readonly index?: number;
}> = [
  {
    name: "inline dollars in Hebrew",
    text: "שלום $a^2 + b^2| = c^2$ עולם\n",
    node: "inline_math",
    tex: 9,
  },
  { name: "inline parentheses", text: "See \\(x|+1\\) here.\n", node: "inline_math", tex: 1 },
  { name: "display dollars", text: "Intro\n\n$$\nE = |mc^2\n$$\n", node: "display_math", tex: 4 },
  { name: "display brackets", text: "Intro\n\n\\[\ny |= 2\n\\]\n", node: "display_math", tex: 2 },
  {
    name: "display dollars with CRLF line ends",
    text: "Intro\r\n\r\n$$\r\na \\\\\r\n|b\r\n$$\r\n",
    node: "display_math",
    tex: 5,
  },
  {
    name: "the second of two identical equations",
    text: "First $x+y$ then $x|+y$ again.\n",
    node: "inline_math",
    tex: 1,
    index: 1,
  },
];

describe("caret inside an equation across views", () => {
  it.each(EQUATIONS)(
    "opens the field at the TeX caret and gives it back: $name",
    async (equation) => {
      await using fixture = createFixture();
      const { source, caret } = marked(equation.text);
      const t = mount(fixture, source);
      const position = mathPositions(t.view)[equation.index ?? 0]!;
      expect(t.view.state.doc.nodeAt(position)?.type.name).toBe(equation.node);

      // Focus is elsewhere, as when the host switches views from its button.
      t.button.focus();
      await act(() => t.controller.applyViewAnchor(caretAnchor(caret), t.scroller));
      const selection = t.view.state.selection;
      expect(selection).toBeInstanceOf(NodeSelection);
      expect(selection.from).toBe(position);
      const field = fieldAt(t.view, position);
      expect(field.hidden).toBe(false);
      expect([field.selectionStart, field.selectionEnd]).toEqual([equation.tex, equation.tex]);
      // Placing the caret does not take focus.
      expect(document.activeElement).toBe(t.button);
      // Nothing changed the document.
      expect(t.source()).toBe(source);

      await act(() => t.controller.focus());
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([equation.tex, equation.tex]);
      expect(t.controller.captureViewAnchor(t.scroller)?.selection).toEqual({
        anchor: caret,
        head: caret,
      });
    },
  );

  it("keeps a selection's extent and direction inside the TeX", async () => {
    await using fixture = createFixture();
    const source = "Text $a^2 + b^2 = c^2$ here.\n";
    const t = mount(fixture, source);
    const start = source.indexOf("b^2");
    await act(() =>
      t.controller.applyViewAnchor(
        { selection: { anchor: start + 3, head: start }, top: null },
        t.scroller,
      ),
    );
    const field = fieldAt(t.view, mathPositions(t.view)[0]!);
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
      6,
      9,
      "backward",
    ]);
    expect(t.controller.captureViewAnchor(t.scroller)?.selection).toEqual({
      anchor: start + 3,
      head: start,
    });
  });

  it("hands Source the caret after a letter typed in the field, once focus left for a button", async () => {
    await using fixture = createFixture();
    const source = "שלום $a^2 + b^2 = c^2$ עולם\n";
    const t = mount(fixture, source);
    const position = mathPositions(t.view)[0]!;
    await act(() =>
      t.view.dispatch(
        t.view.state.tr.setSelection(NodeSelection.create(t.view.state.doc, position)),
      ),
    );
    const field = fieldAt(t.view, position);
    await act(() => {
      field.focus();
      field.setSelectionRange(9, 9);
    });
    await userEvent.keyboard("z");
    expect(t.source()).toBe("שלום $a^2 + b^2z = c^2$ עולם\n");
    expect(field.selectionStart).toBe(10);
    await userEvent.click(t.button);
    expect(document.activeElement).toBe(t.button);

    const after = source.indexOf("$") + 1 + 10;
    const anchor = t.controller.captureViewAnchor(t.scroller);
    expect(anchor?.selection).toEqual({ anchor: after, head: after });

    // Back in a fresh Rendered view of the same source, the writer continues after the z.
    const back = mount(fixture, t.source());
    await act(() => back.controller.applyViewAnchor(caretAnchor(after), back.scroller));
    await act(() => back.controller.focus());
    const backField = fieldAt(back.view, mathPositions(back.view)[0]!);
    expect(document.activeElement).toBe(backField);
    expect(backField.selectionStart).toBe(10);
  });

  it("gives an equation's start once the writer left its field for the text", async () => {
    await using fixture = createFixture();
    const source = "Text $a+b$ here.\n";
    const t = mount(fixture, source);
    const position = mathPositions(t.view)[0]!;
    await act(() => t.controller.applyViewAnchor(caretAnchor(source.indexOf("+")), t.scroller));
    await act(() => t.controller.focus());
    // Focus moves into the editor itself (the field closes when the caret leaves the equation).
    await act(() => {
      t.view.dispatch(
        t.view.state.tr.setSelection(NodeSelection.create(t.view.state.doc, position)),
      );
      t.view.focus();
    });
    expect(t.controller.captureViewAnchor(t.scroller)?.selection).toEqual({
      anchor: source.indexOf("$"),
      head: source.indexOf("$") + "$a+b$".length,
    });
  });

  it("keeps the text caret at an equation's edges and in plain text", async () => {
    await using fixture = createFixture();
    const source = "Text $a+b$ here.\n";
    const t = mount(fixture, source);
    for (const offset of [source.indexOf("$"), source.indexOf(" here"), 2]) {
      await act(() => t.controller.applyViewAnchor(caretAnchor(offset), t.scroller));
      expect(t.view.state.selection).toBeInstanceOf(TextSelection);
      expect(t.controller.captureViewAnchor(t.scroller)?.selection).toEqual({
        anchor: offset,
        head: offset,
      });
      await act(() => t.controller.focus());
      expect(document.activeElement).toBe(t.view.dom);
    }
  });

  it("does not guess inside an equation whose TeX differs from its source", async () => {
    await using fixture = createFixture();
    // The table cell's TeX is `a | b`; the source escapes the pipe.
    const source = "| A |\n| - |\n| $a \\| b$ |\n";
    const caret = source.indexOf(" b$");
    const t = mount(fixture, source);
    const position = mathPositions(t.view)[0]!;
    expect(t.view.state.doc.nodeAt(position)?.attrs.tex).toBe("a | b");
    await act(() => t.controller.applyViewAnchor(caretAnchor(caret), t.scroller));
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
    expect(fieldAt(t.view, position).hidden).toBe(true);
  });

  it("keeps the CRLF document's line ends while the field shows LF", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Intro\r\n\r\n$$\r\na\r\n|b\r\n$$\r\n");
    const t = mount(fixture, source);
    await act(() => t.controller.applyViewAnchor(caretAnchor(caret), t.scroller));
    const field = fieldAt(t.view, mathPositions(t.view)[0]!);
    expect(field.value).toBe("a\nb");
    expect(field.selectionStart).toBe(2);
    expect(t.source()).toBe(source);
  });

  it("opens no field in a read-only view", async () => {
    await using fixture = createFixture();
    const { source, caret } = marked("Text $a|+b$ here.\n");
    const t = mount(fixture, source, { mode: "read" });
    await act(() => t.controller.applyViewAnchor(caretAnchor(caret), t.scroller));
    expect(t.view.state.selection).not.toBeInstanceOf(NodeSelection);
    expect(fieldAt(t.view, mathPositions(t.view)[0]!).hidden).toBe(true);
  });
});

const PLOT: ScientMarkdownUploadedImage = { src: "assets/plot.png", alt: "Plot" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
}

describe("showing a hidden view with an equation caret", () => {
  async function hiddenWithUpload(fixture: Fixture) {
    const upload = deferred<ScientMarkdownUploadedImage>();
    const source = "First paragraph.\n\nSee $a+b$ here.\n";
    const t = mount(fixture, source, { uploadImage: () => upload.promise });
    await act(() =>
      t.view.dispatch(t.view.state.tr.setSelection(TextSelection.create(t.view.state.doc, 6))),
    );
    expect(t.controller.uploadImageFile(new File(["x"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    await act(() => t.controller.setActive(false));
    upload.resolve(PLOT);
    await act(() => upload.promise);
    return { ...t, caret: source.indexOf("+") };
  }

  /** The host's activation: caret while hidden, then shown (uploads go in), then the line. */
  async function activate(t: Awaited<ReturnType<typeof hiddenWithUpload>>, focus: boolean) {
    t.button.focus();
    await act(() => {
      t.controller.applyViewAnchor(caretAnchor(t.caret), t.scroller);
      t.controller.setActive(true);
      const top = t.controller.captureViewAnchor(t.scroller)?.top ?? null;
      expect(top).not.toBeNull();
      t.controller.applyViewAnchor({ selection: null, top }, t.scroller);
      if (focus) t.controller.focus();
    });
  }

  it("keeps the equation caret through uploads that go in on showing, then hands off", async () => {
    await using fixture = createFixture();
    const t = await hiddenWithUpload(fixture);
    await activate(t, true);
    expect(t.source()).toBe("First![Plot](assets/plot.png) paragraph.\n\nSee $a+b$ here.\n");
    const position = mathPositions(t.view)[0]!;
    // The insertion moved the equation; it stays selected, and its field has the caret.
    expect(t.view.state.selection).toBeInstanceOf(NodeSelection);
    expect(t.view.state.selection.from).toBe(position);
    const field = fieldAt(t.view, position);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(1);
    const moved = t.source().indexOf("+");
    expect(t.controller.captureViewAnchor(t.scroller)?.selection).toEqual({
      anchor: moved,
      head: moved,
    });
  });

  it("takes no focus when the host shows the view without focusing it", async () => {
    await using fixture = createFixture();
    const t = await hiddenWithUpload(fixture);
    await activate(t, false);
    const field = fieldAt(t.view, mathPositions(t.view)[0]!);
    expect(document.activeElement).toBe(t.button);
    expect(field.selectionStart).toBe(1);
    // A later focus (the writer clicking into the pane's chrome) still continues in the field.
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(field);
  });

  it("forgets the handoff when the view is hidden before it is focused", async () => {
    await using fixture = createFixture();
    const t = await hiddenWithUpload(fixture);
    await activate(t, false);
    await act(() => t.controller.setActive(false));
    await act(() => t.controller.setActive(true));
    await act(() => t.controller.focus());
    expect(document.activeElement).toBe(t.view.dom);
  });
});
