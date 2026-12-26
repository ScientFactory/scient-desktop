import { mSource } from "gt-react";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { scientMarkdownSchema } from "../prosemirror/schema";
import {
  createScientRawBlockNodeView,
  type ScientMarkdownRawSourceEditorRegistrar,
} from "./rawBlockNodeView";
import {
  createScientNestedCodeEditor,
  type ScientNestedCodeEditorRegistrar,
} from "./codeMirrorCodeEditor";

vi.mock("./codeMirrorCodeEditor", { spy: true });

const createCodeEditor = vi.mocked(createScientNestedCodeEditor);

function fixture(
  _fixture: _Fixture,
  sourceKind: string,
  source: string,
  registerSourceEditor?: ScientMarkdownRawSourceEditorRegistrar,
  editable = true,
  registerCodeEditor?: ScientNestedCodeEditorRegistrar,
) {
  const node = scientMarkdownSchema.nodes.raw_block!.create({ source, sourceKind });
  const paragraph = scientMarkdownSchema.nodes.paragraph!.create(
    null,
    scientMarkdownSchema.text("Body"),
  );
  const doc = scientMarkdownSchema.topNodeType.create(null, [node, paragraph]);
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 2),
  });
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction);
  });
  const view = {
    editable,
    get state() {
      return state;
    },
    dispatch,
    focus: vi.fn(),
    focusAt: vi.fn(),
    caretAtEdge: vi.fn(() => false),
    selection: vi.fn(() => ({ code: "", anchor: 0, head: 0 })),
    select: vi.fn(),
  } as unknown as EditorView;
  const nodeView = createScientRawBlockNodeView(
    node,
    view,
    () => 0,
    () => mSource,
    registerSourceEditor,
    registerCodeEditor,
  );
  document.body.append(_ownDOM(_fixture, nodeView.dom));
  return { dispatch, nodeView, state: () => state };
}

describe("raw Markdown source islands", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    createCodeEditor.mockReset();
    createCodeEditor.mockImplementation((input) => {
      const content = document.createElement("div");
      content.className = "cm-content";
      content.setAttribute("aria-label", input.ariaLabel ?? "Source");
      input.parent.append(content);
      return {
        destroy: vi.fn(),
        focus: vi.fn(),
        focusAt: vi.fn(),
        caretAtEdge: vi.fn(() => false),
        selection: vi.fn(() => ({ code: "", anchor: 0, head: 0 })),
        select: vi.fn(),
        refreshAppearance: vi.fn(),
        replaceExternalCode: vi.fn(),
        setEditable: vi.fn(),
        setWordWrap: vi.fn(),
      };
    });
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    createCodeEditor.mockReset();
    _clearOwnedDOM(_fixture);
  }

  it("selects the atom and edits its exact source in the same nested editor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const source = "---\ntitle: Before\n---";
    const { dispatch, nodeView, state } = fixture(_fixture, "yaml", source);
    const editor = nodeView.dom.querySelector<HTMLElement>(
      ".scient-markdown-source-island-code-editor .cm-content",
    )!;

    editor.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(state().selection).toBeInstanceOf(NodeSelection);
    expect(state().selection.from).toBe(0);
    expect(dispatch).toHaveBeenCalledOnce();

    createCodeEditor.mock.calls[0]![0].onUserCodeChange("---\ntitle: After\n---", []);
    expect(state().doc.firstChild?.attrs.source).toBe("---\ntitle: After\n---");
    expect(
      nodeView.dom.querySelector(".scient-markdown-source-island-code-editor .cm-content"),
    ).toBe(editor);
    expect(dispatch).toHaveBeenCalledTimes(2);

    nodeView.destroy?.();
  });

  it("does not project nested-editor input from a read-only view", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { dispatch, nodeView, state } = fixture(
      _fixture,
      "html",
      "<!-- Before -->",
      undefined,
      false,
    );
    expect(createCodeEditor.mock.calls[0]![0].editable).toBe(false);
    createCodeEditor.mock.calls[0]![0].onUserCodeChange("<!-- After -->", []);
    expect(dispatch).not.toHaveBeenCalled();
    expect(state().doc.firstChild?.attrs.source).toBe("<!-- Before -->");

    nodeView.destroy?.();
  });

  it("falls back to one exact-source textarea if the nested editor cannot mount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    createCodeEditor.mockImplementationOnce(() => {
      throw new Error("CodeMirror unavailable");
    });
    const { dispatch, nodeView, state } = fixture(_fixture, "html", "<!-- Before -->");
    const editor = nodeView.dom.querySelector<HTMLTextAreaElement>("textarea")!;

    expect(editor.value).toBe("<!-- Before -->");
    expect(editor.getAttribute("aria-label")).toBe("HTML source");
    editor.value = "<!-- After -->";
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(state().doc.firstChild?.attrs.source).toBe("<!-- After -->");
    expect(dispatch).toHaveBeenCalledOnce();

    nodeView.destroy?.();
  });

  it("directly edits a compact reference definition in its only source field", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const source = '[shared]: https://example.com/shared "Shared reference title"';
    const { dispatch, nodeView, state } = fixture(_fixture, "definition", source);
    const editor = nodeView.dom.querySelector<HTMLTextAreaElement>("textarea")!;

    expect(nodeView.dom.querySelector("button")).toBeNull();
    expect(nodeView.dom.querySelector(".scient-markdown-source-island-kind")?.textContent).toBe(
      "Reference",
    );
    expect(editor.hidden).toBe(false);
    expect(Number(editor.rows)).toBe(1);
    expect(editor.tabIndex).toBe(0);
    expect(editor.getAttribute("aria-label")).toBe("Reference definition");
    expect(editor.value).toBe(source);
    expect(state().doc.firstChild?.attrs.source).toBe(source);

    const mouseDown = new MouseEvent("mousedown", { bubbles: true, button: 0 });
    editor.dispatchEvent(mouseDown);
    expect(state().selection).toBeInstanceOf(NodeSelection);
    expect(state().selection.from).toBe(0);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(mouseDown.defaultPrevented).toBe(false);
    expect(state().doc.firstChild?.attrs.source).toBe(source);

    editor.value = "[shared]: ./updated.md";
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(state().doc.firstChild?.attrs.source).toBe("[shared]: ./updated.md");

    // regression: a focused field kept its old text and wrote it over a change from outside.
    const outsideChange = (next: string) => {
      dispatch(state().tr.setNodeAttribute(0, "source", next));
      nodeView.update?.(state().doc.firstChild!, [], null as never);
    };
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
    outsideChange("[shared]: ./moved/updated.md");
    editor.setRangeText("#a", editor.selectionStart, editor.selectionEnd, "end");
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(state().doc.firstChild?.attrs.source).toBe("[shared]: ./moved/updated.md#a");
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    editor.setRangeText("ש", editor.selectionStart, editor.selectionEnd, "end");
    outsideChange("[shared]: ./again/updated.md#a");
    expect(editor.value).toBe("[shared]: ./moved/updated.md#aש");
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(state().doc.firstChild?.attrs.source).toBe("[shared]: ./again/updated.md#aש");
    // Text put right before the selected "updated" stays when typing replaces the selection,
    // also when it starts like the selection.
    editor.setSelectionRange(18, 25, "backward");
    outsideChange("[shared]: ./again/up/updated.md#aש");
    expect(editor.selectionDirection).toBe("backward");
    editor.setRangeText("new");
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(state().doc.firstChild?.attrs.source).toBe("[shared]: ./again/up/new.md#aש");

    editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    expect(state().selection).not.toBeInstanceOf(NodeSelection);
    expect(editor.hidden).toBe(false);
    expect(editor.tabIndex).toBe(0);

    nodeView.destroy?.();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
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
