import { describe, expect, it, vi } from "vite-plus/test";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";

import { createScientNestedCodeEditor, type ScientNestedCodeEditor } from "./codeMirrorCodeEditor";

describe("Scient nested code editor", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.editor?.destroy();
    _fixture.editor = null;
    _clearOwnedDOM(_fixture);
    document.documentElement.classList.remove("dark");
  }

  it("changes wrapping without losing the cursor, edits, or undo history", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const parent = document.createElement("div");
    document.body.append(_ownDOM(_fixture, parent));
    const onUserCodeChange = vi.fn();
    _fixture.editor = createScientNestedCodeEditor({
      parent,
      code: "before",
      editable: true,
      language: "text",
      wordWrap: false,
      onEscape: vi.fn(),
      onUserCodeChange,
    });
    const surface = parent.querySelector<HTMLElement>(".cm-editor")!;
    const view = EditorView.findFromDOM(surface)!;
    expect(view.contentDOM.classList.contains("cm-lineWrapping")).toBe(false);
    view.dispatch({ changes: { from: 6, insert: " after" }, selection: { anchor: 12 } });
    const selection = view.state.selection;
    onUserCodeChange.mockClear();

    _fixture.editor.setWordWrap(true);
    expect(view.contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
    _fixture.editor.setWordWrap(false);
    expect(view.contentDOM.classList.contains("cm-lineWrapping")).toBe(false);
    expect(parent.querySelector(".cm-editor")).toBe(surface);
    expect(view.state.selection).toBe(selection);
    expect(view.state.doc.toString()).toBe("before after");
    expect(onUserCodeChange).not.toHaveBeenCalled();
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("before");
    expect(onUserCodeChange).toHaveBeenCalledExactlyOnceWith("before", [
      { from: 6, to: 12, insert: "" },
    ]);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    editor: null as ScientNestedCodeEditor | null,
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
