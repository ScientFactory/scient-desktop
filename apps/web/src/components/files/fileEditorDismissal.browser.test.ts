import { describe, expect, it, vi } from "vite-plus/test";
import { installFileEditorDismissal } from "./fileEditorDismissal";

describe("file editor dismissal", () => {
  const dispose: Array<() => void> = [];
  async function _cleanupFixture0(_fixture: _Fixture) {
    for (const cleanup of dispose.splice(0)) cleanup();
  }

  function setup(initiallyAttached = true, retainSelectionOnBlur = false) {
    const root = document.createElement("div");
    const file = document.createElement("diffs-container");
    const content = document.createElement("div");
    content.tabIndex = 0;
    content.setAttribute("data-content", "");
    file.attachShadow({ mode: "open" }).append(content);
    root.append(file);
    document.body.append(root);
    let attached = initiallyAttached;
    const editor = {
      getFile: vi.fn(() => (attached ? { contents: "A" } : undefined)),
      setSelections: vi.fn(() => {
        if (!attached) throw new Error("Text document is not initialized");
      }),
    };
    const onDismiss = vi.fn();
    const isBlocked = vi.fn(() => false);
    const removeListeners = installFileEditorDismissal({
      root,
      editor,
      onDismiss,
      isBlocked,
      retainSelectionOnBlur,
    });
    dispose.push(removeListeners, () => root.remove());
    return {
      root,
      content,
      editor,
      onDismiss,
      isBlocked,
      removeListeners,
      detach: () => {
        attached = false;
      },
    };
  }

  function clickOutside() {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }

  it("does not mutate selections before an editor has attached", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { editor, onDismiss } = setup(false);
    clickOutside();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });

  it("keeps Split source selection when focus moves to the preview", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { content, editor, onDismiss } = setup(true, true);
    content.focus();
    clickOutside();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });

  it("checks attachment after the dismissal callback, which can detach the editor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { editor, onDismiss, detach } = setup();
    onDismiss.mockImplementation(detach);
    clickOutside();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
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
