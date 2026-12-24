import type { Node as ProseMirrorNode } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";

import { runScientMarkdownHistory } from "../prosemirror/plugins";
import { leaveAtomEditor } from "../prosemirror/safeSelection";
import {
  createScientNestedCodeEditor,
  type ScientCodeChange,
  type ScientNestedCodeEditor,
  type ScientNestedCodeEditorRegistrar,
} from "./codeMirrorCodeEditor";

/**
 * The code editor inside a node view: undo and redo are the document's, Escape goes back to the
 * document, and the owner knows the editor until it is destroyed. Null when it could not open.
 */
export function mountNodeViewCodeEditor(input: {
  readonly view: EditorView;
  readonly getPos: () => number | undefined;
  /** The node view's node now, for Escape. */
  readonly node: () => ProseMirrorNode;
  readonly parent: HTMLElement;
  readonly ariaLabel?: string;
  readonly code: string;
  readonly language: string;
  readonly wordWrap: boolean;
  readonly register: ScientNestedCodeEditorRegistrar | undefined;
  readonly onUserCodeChange: (code: string, changes: readonly ScientCodeChange[]) => void;
}): ScientNestedCodeEditor | null {
  const { view, getPos, node, register, ...editorInput } = input;
  const replayHistory = (direction: "undo" | "redo") => () => {
    if (view.editable) runScientMarkdownHistory(direction, view.state, view.dispatch);
    return true;
  };
  try {
    const editor = createScientNestedCodeEditor({
      ...editorInput,
      editable: view.editable,
      historyCommands: { undo: replayHistory("undo"), redo: replayHistory("redo") },
      onEscape: () => leaveAtomEditor(view, getPos, node()),
    });
    try {
      const unregister = register?.(editor);
      return {
        ...editor,
        destroy: () => {
          unregister?.();
          editor.destroy();
        },
      };
    } catch (error) {
      editor.destroy();
      throw error;
    }
  } catch {
    return null;
  }
}
