import { describe, expect, it, vi } from "vite-plus/test";
import { installFileEditorDismissal } from "./fileEditorDismissal";

describe("file editor dismissal", () => {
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
    const removeListeners = installFileEditorDismissal({
      root,
      editor,
      onDismiss,
      isBlocked: () => false,
      retainSelectionOnBlur,
    });
    return {
      content,
      editor,
      onDismiss,
      [Symbol.dispose]() {
        try {
          removeListeners();
        } finally {
          root.remove();
        }
      },
      detach: () => {
        attached = false;
      },
    };
  }

  function clickOutside() {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }

  it("does not mutate selections before an editor has attached", () => {
    using fixture = setup(false);
    const { editor, onDismiss } = fixture;
    clickOutside();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });

  it("keeps Split source selection when focus moves to the preview", () => {
    using fixture = setup(true, true);
    const { content, editor, onDismiss } = fixture;
    content.focus();
    clickOutside();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });

  it("checks attachment after the dismissal callback, which can detach the editor", () => {
    using fixture = setup();
    const { editor, onDismiss, detach } = fixture;
    onDismiss.mockImplementation(detach);
    clickOutside();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(editor.setSelections).not.toHaveBeenCalled();
  });
});
