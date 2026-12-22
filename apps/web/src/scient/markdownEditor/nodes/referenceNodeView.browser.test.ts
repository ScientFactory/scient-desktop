import { mSource } from "gt-react";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { scientMarkdownFootnotePresentation } from "../footnotes";
import { scientMarkdownSchema } from "../prosemirror/schema";
import {
  createScientReferenceNodeView,
  type ScientMarkdownFootnoteNodeViewRegistrar,
} from "./referenceNodeView";

function footnoteFixture(
  _fixture: _Fixture,
  input: {
    definition?: boolean;
    editable?: boolean;
    repeated?: boolean;
    viewDefinition?: boolean;
  },
) {
  const reference = scientMarkdownSchema.nodes.footnote_reference!.create({ label: "multiline" });
  const repeatedReference = scientMarkdownSchema.nodes.footnote_reference!.create({
    label: "multiline",
  });
  const before = scientMarkdownSchema.text("Before ");
  const after = scientMarkdownSchema.text(" after");
  const middle = scientMarkdownSchema.text(" and ");
  const paragraph = scientMarkdownSchema.nodes.paragraph!.create(
    null,
    input.repeated
      ? [before, reference, middle, repeatedReference, after]
      : [before, reference, after],
  );
  const definition = scientMarkdownSchema.nodes.footnote_definition!.create({
    label: "multiline",
    source: "[^multiline]: First line\n    second line",
  });
  const children = input.definition === false ? [paragraph] : [paragraph, definition];
  const doc = scientMarkdownSchema.nodes.doc!.create(null, children);
  const referencePosition = 1 + before.nodeSize;
  const repeatedReferencePosition = referencePosition + reference.nodeSize + middle.nodeSize;
  const definitionPosition = paragraph.nodeSize;
  const node = input.viewDefinition ? definition : reference;
  const position = input.viewDefinition ? definitionPosition : referencePosition;
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, 1) });
  const destination = document.createElement("aside");
  destination.tabIndex = -1;
  const destinationEditor = document.createElement("textarea");
  destinationEditor.className = "scient-markdown-reference-source";
  destination.append(destinationEditor);
  document.body.append(_ownDOM(_fixture, destination));
  const dispatch = vi.fn((transaction: Transaction) => {
    state = state.apply(transaction);
  });
  const view = {
    editable: input.editable ?? true,
    get state() {
      return state;
    },
    dispatch,
    focus: vi.fn(),
    nodeDOM: vi.fn((requestedPosition: number) =>
      requestedPosition === definitionPosition ? destination : null,
    ),
  } as unknown as EditorView;
  const register: ScientMarkdownFootnoteNodeViewRegistrar = (registration) => {
    registration.refresh(() => scientMarkdownFootnotePresentation(doc));
    return vi.fn();
  };
  const nodeView = createScientReferenceNodeView(
    node,
    view,
    () => position,
    () => mSource,
    register,
  );
  document.body.append(_ownDOM(_fixture, nodeView.dom));
  return {
    destination,
    definitionPosition,
    destinationEditor,
    dispatch,
    nodeView,
    referencePosition,
    repeatedReferencePosition,
    state: () => state,
  };
}

function citationFixture(_fixture: _Fixture, source = "@synthetic2026") {
  const citation = scientMarkdownSchema.nodes.citation!.create({ source });
  const before = scientMarkdownSchema.text("Before ");
  const after = scientMarkdownSchema.text(" after");
  const paragraph = scientMarkdownSchema.nodes.paragraph!.create(null, [before, citation, after]);
  const doc = scientMarkdownSchema.nodes.doc!.create(null, paragraph);
  const position = 1 + before.nodeSize;
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 1),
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
  const nodeView = createScientReferenceNodeView(
    citation,
    view,
    () => position,
    () => mSource,
  );
  document.body.append(_ownDOM(_fixture, nodeView.dom));
  const editor = nodeView.dom.querySelector<HTMLInputElement>("input")!;
  /** A change that did not come from the field, shown by the same node view. */
  const outsideChange = (next: string) => {
    state = state.apply(state.tr.setNodeAttribute(position, "source", next));
    expect(nodeView.update?.(state.doc.nodeAt(position)!, [], null as never)).toBe(true);
  };
  return { dispatch, editor, nodeView, outsideChange, position, state: () => state };
}

describe("Scient reference node view", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    await _clearOwnedDOM(_fixture);
  }

  it("directly edits the visible definition body while preserving the stable label", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { nodeView, state, definitionPosition } = footnoteFixture(_fixture, {
      viewDefinition: true,
    });
    const editor = nodeView.dom.querySelector<HTMLTextAreaElement>("textarea")!;

    expect(nodeView.dom.querySelector(".scient-markdown-reference-label")?.textContent).toBe("1.");
    expect(nodeView.dom.querySelector(".scient-markdown-footnote-body")).toBe(editor);
    expect(nodeView.dom.querySelectorAll(".scient-markdown-footnote-body")).toHaveLength(1);
    expect(editor.hidden).toBe(false);
    expect(editor.value).toBe("First line\nsecond line");
    expect(editor.tabIndex).toBe(0);
    nodeView.selectNode?.();
    expect(editor.hidden).toBe(false);
    expect(editor.value).toBe("First line\nsecond line");

    const mouseDown = new MouseEvent("mousedown", { bubbles: true, button: 0 });
    editor.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(false);
    expect(state().selection).toBeInstanceOf(NodeSelection);
    expect(state().selection.from).toBe(definitionPosition);
    expect(document.activeElement).toBe(editor);

    editor.value = "Updated\ncontinued";
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(state().doc.nodeAt(definitionPosition)?.attrs).toMatchObject({
      label: "multiline",
      source: "[^multiline]: Updated\n    continued",
    });
    nodeView.deselectNode?.();
    expect(editor.hidden).toBe(false);

    nodeView.destroy?.();
  });

  it("commits citation IME text once when composition ends", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { dispatch, editor, nodeView, position, state } = citationFixture(_fixture);
    editor.value = "@מקור";

    editor.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        data: "ר",
        inputType: "insertText",
        isComposing: true,
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();

    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ר" }));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(state().doc.nodeAt(position)?.attrs.source).toBe("@מקור");

    // Browsers may emit a final ordinary input after compositionend. It must
    // not create a duplicate transaction, history item, or save request.
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(dispatch).toHaveBeenCalledOnce();

    nodeView.destroy?.();
  });

  it.each([
    ["apart from it", "see @old", "see @oldש", 9, "see @old, p. 2", "see @oldש, p. 2", 9],
    ["before it", "@old", "@oldש", 5, "see @old", "see @oldש", 9],
    ["over it", "@old", "@oשld", 3, "@new", "@שnew", 2],
    ["to nothing it typed over", "@old", "@old", 4, "@new", "@new", 4],
  ])(
    "keeps IME text and a change that came while it composed, %s",
    async (_, before, typed, caret, outside, expected, expectedCaret) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { dispatch, editor, nodeView, position, state, outsideChange } = citationFixture(
        _fixture,
        before,
      );
      editor.focus();
      editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      editor.value = typed;
      editor.setSelectionRange(caret, caret);
      outsideChange(outside);
      // The input method still owns the field.
      expect(editor.value).toBe(typed);
      editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      expect(state().doc.nodeAt(position)?.attrs.source).toBe(expected);
      expect([editor.value, editor.selectionStart]).toEqual([expected, expectedCaret]);
      const writes = dispatch.mock.calls.length;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      expect(dispatch).toHaveBeenCalledTimes(writes);

      nodeView.destroy?.();
    },
  );

  it("keeps definition text visible but does not mutate it in read mode", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { dispatch, nodeView } = footnoteFixture(_fixture, {
      editable: false,
      viewDefinition: true,
    });
    const editor = nodeView.dom.querySelector<HTMLTextAreaElement>("textarea")!;

    expect(editor.hidden).toBe(false);
    expect(editor.readOnly).toBe(true);
    expect(editor.tabIndex).toBe(-1);
    nodeView.selectNode?.();
    expect(editor.hidden).toBe(false);
    editor.value = "Changed";
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    expect(dispatch).not.toHaveBeenCalled();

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
