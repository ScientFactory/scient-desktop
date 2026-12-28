import { mSource } from "gt-react";
import { type Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { DecorationSet, type EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { history } from "prosemirror-history";
import { nativeShortcut } from "../../../../test/nativeShortcut";

vi.mock("~/scient/math/ScientMath", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/scient/math/ScientMath")>()),
  getScientKatexRuntimePromise: () => Promise.reject(new Error("chunk unavailable")),
  ScientDisplayMath: () => null,
  ScientInlineMath: () => null,
}));

import { createScientMathNodeView } from "./mathNodeView";
import { scientMarkdownSchema } from "../prosemirror/schema";

function inlineMathFixture(_fixture: _Fixture, tex = "x^2", withHistory = false) {
  const node = scientMarkdownSchema.nodes.inline_math!.create({
    delimiter: "$",
    display: false,
    tex,
  });
  const before = scientMarkdownSchema.text("Before ");
  const after = scientMarkdownSchema.text(" after");
  const paragraph = scientMarkdownSchema.nodes.paragraph!.create(null, [before, node, after]);
  const doc = scientMarkdownSchema.nodes.doc!.create(null, paragraph);
  const position = 1 + before.nodeSize;
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 1),
    plugins: withHistory ? [history()] : [],
  });
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction);
  });
  const view = {
    editable: true,
    get state() {
      return state;
    },
    dispatch,
    focus: vi.fn(),
  } as unknown as EditorView;
  const nodeView = createScientMathNodeView(
    node,
    view,
    () => position,
    () => mSource,
  );
  const destroy = nodeView.destroy?.bind(nodeView);
  let disposed = false;
  nodeView.destroy = () => {
    if (disposed) return;
    disposed = true;
    destroy?.();
  };
  _fixture.stack.defer(() => nodeView.destroy?.());
  document.body.append(_ownDOM(_fixture, nodeView.dom));
  const editor = nodeView.dom.querySelector<HTMLTextAreaElement>("textarea")!;
  return { dispatch, editor, nodeView, position, state: () => state };
}

describe("Scient math node view", () => {
  it("uses document history for equation typing and never falls back to textarea history", async () => {
    await using _fixture = _createFixture();

    const { editor, nodeView, position, state } = inlineMathFixture(_fixture, "x^2", true);
    nodeView.selectNode?.();
    editor.value = "x^3";
    editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(state().doc.nodeAt(position)?.attrs.tex).toBe("x^3");
    for (const [key, expected] of [
      ["z", "x^2"],
      ["y", "x^3"],
      ["z", "x^2"],
      ["z", "x^2"],
    ] as const) {
      const event = new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      editor.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(editor.value).toBe(expected);
      expect(state().doc.nodeAt(position)?.attrs.tex).toBe(expected);
    }
    nodeView.destroy?.();
    _clearOwnedDOM(_fixture);
  });
  it("settles a rejected runtime load as invalid instead of remaining pending", async () => {
    await using _fixture = _createFixture();

    const node = {
      attrs: { tex: "x^2" },
      type: { name: "display_math" },
    } as unknown as ProseMirrorNode;
    const view = {
      dispatch: vi.fn(),
      focus: vi.fn(),
    } as unknown as EditorView;
    const nodeView = createScientMathNodeView(
      node,
      view,
      () => 0,
      () => mSource,
    );
    document.body.append(_ownDOM(_fixture, nodeView.dom));

    await vi.waitFor(() => {
      expect(nodeView.dom.getAttribute("data-scient-markdown-math-validity")).toBe("invalid");
    });

    nodeView.destroy?.();
    _clearOwnedDOM(_fixture);
  });

  it("leaves a field an input method is composing in alone during an outside change", async () => {
    await using _fixture = _createFixture();

    const type = { name: "display_math" };
    const node = { attrs: { tex: "x^2" }, type } as unknown as ProseMirrorNode;
    const view = { dispatch: vi.fn(), focus: vi.fn() } as unknown as EditorView;
    const nodeView = createScientMathNodeView(
      node,
      view,
      () => 0,
      () => mSource,
    );
    document.body.append(_ownDOM(_fixture, nodeView.dom));
    const sourceEditor = nodeView.dom.querySelector("textarea");
    expect(sourceEditor).not.toBeNull();
    sourceEditor!.hidden = false;
    sourceEditor!.focus();
    sourceEditor!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    sourceEditor!.value = "composing value";

    expect(
      nodeView.update?.(
        { attrs: { tex: "external value" }, type } as unknown as ProseMirrorNode,
        [],
        DecorationSet.empty,
      ),
    ).toBe(true);
    expect(sourceEditor!.value).toBe("composing value");

    nodeView.destroy?.();
    _clearOwnedDOM(_fixture);
  });

  it("shows an outside change in the focused field, keeping the caret by its text", async () => {
    await using _fixture = _createFixture();

    const type = { name: "display_math" };
    const node = { attrs: { tex: "a+b=c" }, type } as unknown as ProseMirrorNode;
    const view = { dispatch: vi.fn(), focus: vi.fn() } as unknown as EditorView;
    const nodeView = createScientMathNodeView(
      node,
      view,
      () => 0,
      () => mSource,
    );
    document.body.append(_ownDOM(_fixture, nodeView.dom));
    const sourceEditor = nodeView.dom.querySelector("textarea")!;
    sourceEditor.hidden = false;
    sourceEditor.focus();
    // The caret after "a+b"; an outside change puts "x" before it and "!" after it.
    sourceEditor.setSelectionRange(3, 3);
    nodeView.update?.(
      { attrs: { tex: "xa+b=c" }, type } as unknown as ProseMirrorNode,
      [],
      DecorationSet.empty,
    );
    nodeView.update?.(
      { attrs: { tex: "xa+b=c!" }, type } as unknown as ProseMirrorNode,
      [],
      DecorationSet.empty,
    );
    expect(sourceEditor.value).toBe("xa+b=c!");
    expect([sourceEditor.selectionStart, sourceEditor.selectionEnd]).toEqual([4, 4]);
    expect(document.activeElement).toBe(sourceEditor);
    // Text put right before a selection stays out of it, so typing does not replace that too.
    sourceEditor.setSelectionRange(5, 7, "backward");
    nodeView.update?.(
      { attrs: { tex: "xa+b=c2c!" }, type } as unknown as ProseMirrorNode,
      [],
      DecorationSet.empty,
    );
    expect([sourceEditor.selectionStart, sourceEditor.selectionEnd]).toEqual([7, 9]);
    expect(sourceEditor.selectionDirection).toBe("backward");

    nodeView.destroy?.();
    _clearOwnedDOM(_fixture);
  });

  it("commits inline math IME text once when composition ends", async () => {
    await using _fixture = _createFixture();

    const { dispatch, editor, nodeView, position, state } = inlineMathFixture(_fixture);
    editor.value = "שלום";

    editor.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        data: "ם",
        inputType: "insertText",
        isComposing: true,
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();

    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ם" }));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(state().doc.nodeAt(position)?.attrs.tex).toBe("שלום");

    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(dispatch).toHaveBeenCalledOnce();
    nodeView.destroy?.();
  });
});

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

function _createFixture() {
  const stack = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],
    stack,
    async [Symbol.asyncDispose]() {
      await stack.disposeAsync();
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
