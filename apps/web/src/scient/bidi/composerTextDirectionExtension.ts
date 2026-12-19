import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";

import type { ContentDirection, FixedContentDirection } from "./contentDirection";
import { composerTextDirections } from "./composerTextDirections";

/**
 * Scient's composer direction extension, in place of the client-runtime one: the conversation's
 * content-direction preference is transaction state, and every block and the caret line follow
 * Scient's contextual policy (`composerTextDirections`).
 */
export { composerTextDirections };
export const composerContentDirectionKey = new PluginKey<ContentDirection>(
  "composer-text-direction",
);

/** A fresh or restored state starts from its own preference; keep the one the editor follows. */
export function withComposerContentDirection(next: EditorState, from: EditorState): EditorState {
  const direction = composerContentDirectionKey.getState(from) ?? "auto";
  if (composerContentDirectionKey.getState(next) === direction) return next;
  return next.apply(
    next.tr.setMeta(composerContentDirectionKey, direction).setMeta("addToHistory", false),
  );
}

/** The caret follows the same preference as block decorations. */
export function caretLineDirection(state: EditorState): FixedContentDirection | null {
  return (
    composerTextDirections(state.doc, composerContentDirectionKey.getState(state) ?? "auto").blocks[
      state.selection.$head.index(0)
    ] ?? null
  );
}

export const ComposerTextDirectionExtension = Extension.create({
  name: "composer-text-direction",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        // Preference is transaction state, not a second document authority.
        key: composerContentDirectionKey,
        state: {
          init: () => "auto" as ContentDirection,
          apply: (transaction, current) =>
            transaction.getMeta(composerContentDirectionKey) ?? current,
        },
        props: {
          // Delegate the block policy without adding an async boundary.
          decorations: (state) =>
            composerTextDirections(state.doc, composerContentDirectionKey.getState(state) ?? "auto")
              .decorations,
          // On Chrome, ProseMirror reads the arrow keys' direction from the
          // editor root, so the root follows the line holding the caret.
          attributes: (state): Record<string, string> => {
            const dir = caretLineDirection(state);
            return dir ? { dir } : {};
          },
        },
      }),
    ];
  },
});
