import { mSource } from "gt-react";
import { EditorState, NodeSelection, type Selection, type Transaction } from "prosemirror-state";
import { DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { buildScientMarkdownPlugins } from "../prosemirror/plugins";
import { scientMarkdownSchema } from "../prosemirror/schema";
import {
  createScientCodeBlockNodeView,
  type ScientMarkdownCodeEditorRegistrar,
} from "./codeBlockNodeView";
import { createScientNestedCodeEditor } from "./codeMirrorCodeEditor";
import type {
  ScientMarkdownExternalPresentationRegistrar,
  ScientMarkdownThemeResolver,
} from "./externalPresentation";

const mocks = {
  create: vi.mocked(createScientNestedCodeEditor),
  dispatch: vi.fn(),
};

vi.mock("./codeMirrorCodeEditor", { spy: true });
vi.mock("./ScientEditableRichFence", async () => {
  const { createElement } = await import("react");
  return {
    ScientEditableRichFence: ({
      authoringActions,
    }: {
      readonly authoringActions: { readonly onEditSource: () => void };
    }) =>
      createElement(
        "button",
        { "data-edit-rich-source": true, onClick: authoringActions.onEditSource, type: "button" },
        "Edit source",
      ),
  };
});

describe("persistent nested code editor", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    mocks.create.mockReset();
    mocks.create.mockImplementation((input) => {
      const content = document.createElement("div");
      content.className = "cm-content";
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
    mocks.create.mockReset();
    mocks.dispatch.mockClear();
    _clearOwnedDOM(_fixture);
  }

  function fixture(
    _fixture: _Fixture,
    input: {
      readonly editable?: boolean;
      readonly params?: string;
      readonly plugins?: EditorState["plugins"];
      readonly registerCodeEditor?: ScientMarkdownCodeEditorRegistrar;
      readonly registerExternalPresentation?: ScientMarkdownExternalPresentationRegistrar;
      readonly resolveTheme?: ScientMarkdownThemeResolver;
    } = {},
  ) {
    const node = scientMarkdownSchema.nodes.code_block!.create(
      { params: input.params ?? "text" },
      scientMarkdownSchema.text("code"),
    );
    const doc = scientMarkdownSchema.topNodeType.create(null, [node]);
    let state = EditorState.create({ doc, ...(input.plugins ? { plugins: input.plugins } : {}) });
    let nodeView: NodeView | undefined;
    const selectsBlock = (selection: Selection) =>
      selection instanceof NodeSelection && selection.from === 0;
    const view = {
      editable: input.editable ?? true,
      focus: vi.fn(),
      focusAt: vi.fn(),
      caretAtEdge: vi.fn(() => false),
      selection: vi.fn(() => ({ code: "", anchor: 0, head: 0 })),
      select: vi.fn(),
      get state() {
        return state;
      },
      dispatch: (transaction: Transaction) => {
        mocks.dispatch(transaction);
        const wasSelected = selectsBlock(state.selection);
        state = state.apply(transaction);
        const isSelected = selectsBlock(state.selection);
        if (isSelected && !wasSelected) nodeView?.selectNode?.();
        if (!isSelected && wasSelected) nodeView?.deselectNode?.();
      },
    } as unknown as EditorView;
    nodeView = createScientCodeBlockNodeView(
      node,
      view,
      () => 0,
      () => mSource,
      input.resolveTheme,
      input.registerExternalPresentation,
      undefined,
      input.registerCodeEditor,
    );
    document.body.append(_ownDOM(_fixture, nodeView.dom!));
    return { nodeView, state: () => state, view };
  }

  it("updates code and language without replacing the persistent editor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const { nodeView } = fixture(_fixture, { params: "javascript" });
    const editor = mocks.create.mock.results[0]!.value;
    const editorHost = (nodeView.dom as HTMLElement).querySelector<HTMLElement>(
      ".scient-markdown-code-editor",
    )!;
    const editorContent = editorHost.querySelector(".cm-content");
    const updatedNode = scientMarkdownSchema.nodes.code_block!.create(
      { params: "typescript strict" },
      scientMarkdownSchema.text("const ready: boolean = true;"),
    );

    expect(nodeView.update?.(updatedNode, [], DecorationSet.empty)).toBe(true);

    expect(editor.replaceExternalCode).toHaveBeenLastCalledWith(
      "const ready: boolean = true;",
      "typescript",
    );
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(editorHost.querySelector(".cm-content")).toBe(editorContent);
    nodeView.destroy?.();
  });

  it("sends the code editor's undo and redo to the document's shared history", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const history = {
      undo: vi.fn(() => true),
      redo: vi.fn(() => true),
      canUndo: () => true,
      canRedo: () => true,
      subscribe: () => () => undefined,
    };

    const { nodeView } = fixture(_fixture, {
      params: "javascript",
      plugins: [...buildScientMarkdownPlugins({ history })],
    });
    const commands = mocks.create.mock.calls[0]![0].historyCommands!;
    commands.undo();
    commands.redo();
    expect(history.undo).toHaveBeenCalledOnce();
    expect(history.redo).toHaveBeenCalledOnce();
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
