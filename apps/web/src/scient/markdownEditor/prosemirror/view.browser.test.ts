import { mSource } from "gt-react";
import { act } from "../../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import "../../../index.css";
import { TextSelection } from "prosemirror-state";

import { ScientMarkdownEditorView } from "./view";

describe("ScientMarkdownEditorView", () => {
  it("keeps a refused field edit, selection, and Undo across a view remount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const onUserSourceChange = vi.fn();
    const onWritebackRefusal = vi.fn();
    const source = "# Result [@smith]\n\nTail\n";
    const first = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      ariaLabel: "Document",
      mode: "write",
      onUserSourceChange,
      onWritebackRefusal,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(first);
    const view = first.mount(host);
    let citationPosition = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "citation") citationPosition = position;
    });
    expect(citationPosition).toBeGreaterThan(0);
    await act(() =>
      view.dispatch(view.state.tr.setNodeAttribute(citationPosition, "source", "@smith\n@jones")),
    );
    const pending = first.session.pendingWriteback;
    expect(pending).not.toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();
    expect(first.session.session.draftSource).toBe(source);
    const retainedState = first.session.state;
    first.destroy();
    const second = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      ariaLabel: "Document",
      mode: "write",
      onUserSourceChange,
      onWritebackRefusal,
    });
    second.restorePendingWriteback(pending!, first.session.session);
    _fixture.mounted.push(second);
    const nextHost = document.createElement("div");
    document.body.append(_ownDOM(_fixture, nextHost));
    second.mount(nextHost);
    // The held document, under the new editor's own plugins.
    expect(second.session.state.doc).toBe(retainedState.doc);
    expect(second.session.state.selection.eq(retainedState.selection)).toBe(true);
    expect(second.session.state.doc.nodeAt(citationPosition)?.attrs.source).toBe("@smith\n@jones");
    await act(() => expect(second.executeKeyboardCommand("markdown.undo")).toBe(true));
    expect(second.session.pendingWriteback).toBeNull();
    expect(second.session.state.doc.nodeAt(citationPosition)?.attrs.source).toBe("@smith");
    expect(second.session.session.draftSource).toBe(source);
    expect(onWritebackRefusal).toHaveBeenLastCalledWith(null);
  });
  async function _cleanupFixture0(_fixture: _Fixture) {
    await act(() => _fixture.mounted.splice(0).forEach((controller) => controller.destroy()));
    _clearOwnedDOM(_fixture);
    document.documentElement.classList.remove("dark");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }

  function mountEditor(_fixture: _Fixture) {
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# Heading\n\n- one\n  - nested\n",
      revision: "sha256:before",
      ariaLabel: "Markdown document",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    return { controller, host, onUserSourceChange, view: controller.mount(host) };
  }

  it("keeps the selection across read mode and respects focus owned by another control", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const { controller, view, onUserSourceChange } = mountEditor(_fixture);
    controller.setMode("write");
    view.focus();
    const selection = TextSelection.create(view.state.doc, 2, 5);
    view.dispatch(view.state.tr.setSelection(selection));
    controller.setMode("read");
    expect(view.hasFocus()).toBe(false);
    controller.setMode("write");
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection.eq(selection)).toBe(true);

    const button = document.createElement("button");
    document.body.append(_ownDOM(_fixture, button));
    button.focus();
    controller.setMode("read");
    controller.setMode("write", { focus: false });
    expect(document.activeElement).toBe(button);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("creates a link to a filename with spaces that remains a link on reopen", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view } = mountEditor(_fixture);
    controller.setMode("write");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 8)));
    expect(controller.setLink("Other notes.md")).toBe(true);
    const reopened = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: controller.session.session.draftSource,
      revision: "r1",
      ariaLabel: "Reopened",
    });
    _fixture.mounted.push(reopened);
    expect(reopened.session.state.doc.firstChild?.firstChild?.marks[0]?.attrs.href).toBe(
      "Other%20notes.md",
    );
  });

  it("inserts an uploaded image only after the server returns its portable path", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolveUpload: (value: { readonly src: string; readonly alt: string }) => void = () =>
      undefined;
    const uploadPromise = new Promise<{ readonly src: string; readonly alt: string }>((resolve) => {
      resolveUpload = resolve;
    });
    const onUserSourceChange = vi.fn();
    const onImageUploadFailure = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Before image.\n",
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Markdown document",
      onUserSourceChange,
      uploadImage: () => uploadPromise,
      onImageUploadFailure,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);

    expect(controller.uploadImageFile(new File(["image"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).not.toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();

    resolveUpload({ src: "assets/plot.png", alt: "Plot" });
    await vi.waitFor(() => {
      expect(view.dom.querySelector("img[src='assets/plot.png']")).not.toBeNull();
    });
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).toBeNull();
    expect(controller.session.session.draftSource).toContain("![Plot](assets/plot.png)");
    expect(onUserSourceChange).toHaveBeenCalledTimes(1);
    expect(onImageUploadFailure).not.toHaveBeenCalled();
  });

  it("does not insert a pending upload into an adopted replacement document", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolveUpload!: (value: { readonly src: string; readonly alt: string }) => void;
    const uploadPromise = new Promise<{ readonly src: string; readonly alt: string }>((resolve) => {
      resolveUpload = resolve;
    });
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Original document.\n",
      revision: "r0",
      mode: "write",
      ariaLabel: "Pending image upload",
      uploadImage: () => uploadPromise,
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);
    controller.uploadImageFile(new File(["image"], "plot.png", { type: "image/png" }));
    const source = "Replacement document.\n";
    controller.synchronizePersistence({
      ...controller.session.session,
      baselineSource: source,
      baselineRevision: "r1",
      draftSource: source,
    });

    resolveUpload({ src: "assets/plot.png", alt: "Plot" });
    await uploadPromise;
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).toBeNull();
    expect(view.dom.querySelector("[data-scient-markdown-image]")).toBeNull();
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("moves, duplicates, deletes, and undoes source-faithful top-level blocks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# One\n\n__two__\n\n-   three\n",
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Markdown document",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);
    const secondBlockPosition = view.state.doc.child(0).nodeSize + 1;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, secondBlockPosition)),
    );

    expect(controller.getSnapshot()).toMatchObject({
      canDeleteBlock: true,
      canDuplicateBlock: true,
      canMoveBlockDown: true,
      canMoveBlockUp: true,
    });
    expect(controller.executeBlock("move-up")).toBe(true);
    expect(controller.session.session.draftSource).toBe("__two__\n\n# One\n\n-   three\n");

    expect(controller.executeBlock("duplicate")).toBe(true);
    expect(controller.session.session.draftSource).toBe(
      "__two__\n\n__two__\n\n# One\n\n-   three\n",
    );

    expect(controller.executeBlock("delete")).toBe(true);
    expect(controller.session.session.draftSource).toBe("__two__\n\n# One\n\n-   three\n");
    expect(controller.execute("undo")).toBe(true);
    expect(controller.session.session.draftSource).toBe(
      "__two__\n\n__two__\n\n# One\n\n-   three\n",
    );
    expect(onUserSourceChange).toHaveBeenCalledTimes(4);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    mounted: [] as ScientMarkdownEditorView[],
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
