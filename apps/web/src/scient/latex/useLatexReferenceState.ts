import { useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { latexReferenceRevision } from "./latexEquationReferences";

interface ReferenceStore {
  readonly subscribe: (listener: () => void) => () => void;
}

const stores = new WeakMap<Editor, ReferenceStore>();

/** One transaction listener per editor, however many views read references. */
function referenceStore(editor: Editor): ReferenceStore {
  const existing = stores.get(editor);
  if (existing) return existing;
  const listeners = new Set<() => void>();
  let counted: ReturnType<typeof latexReferenceRevision>;
  const changed = () => {
    const next = latexReferenceRevision(editor.state);
    if (next === counted) return;
    counted = next;
    for (const listener of listeners) listener();
  };
  const stop = () => {
    editor.off("transaction", changed);
    editor.off("destroy", stop);
    listeners.clear();
    counted = undefined;
  };
  const store: ReferenceStore = {
    subscribe(listener) {
      // Rendering a node view need not commit it. Observe only while a
      // mounted reader needs updates and start each interval at its revision.
      if (!listeners.size) {
        counted = latexReferenceRevision(editor.state);
        editor.on("transaction", changed);
        editor.on("destroy", stop);
      }
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && !listeners.size) stop();
      };
    },
  };
  stores.set(editor, store);
  return store;
}

const unsubscribed = () => () => {};
const inactive = () => null;

/**
 * Typing/loading moves positions without changing reference counts. Avoid recomputing numbering on
 * every transaction; update on recount/render and expose only plain data.
 */
export function useLatexReferenceState<T>(
  editor: Editor | null,
  select: (editor: Editor) => T,
): T | null {
  const store = editor ? referenceStore(editor) : null;
  // The snapshot is the value as JSON, so a recount re-renders only the views
  // whose value changed, and an equal value keeps its identity.
  const json = useSyncExternalStore(
    store?.subscribe ?? unsubscribed,
    editor ? () => (editor.isDestroyed ? null : JSON.stringify(select(editor) ?? null)) : inactive,
  );
  return json === null ? null : (JSON.parse(json) as T | null);
}
