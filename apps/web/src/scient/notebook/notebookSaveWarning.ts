import type { NotebookSaveReason } from "./notebookController";

/** The toast calls a warning needs. */
export interface NotebookWarningToasts<Id> {
  readonly add: (toast: {
    readonly type: "error";
    readonly title: string;
    readonly timeout: number;
    readonly onClose: () => void;
  }) => Id;
  readonly close: (id: Id) => void;
}

/**
 * One "not saved" warning per notebook, shown while a reason stands: the server could not write
 * the notebook, which any view's save or read can end, or a view's edits are not sent, which
 * only that view can end.
 */
export function createNotebookSaveWarnings<Id>(toasts: NotebookWarningToasts<Id>) {
  const notebooks = new Map<
    string,
    { id: Id | null; server: string | null; readonly unsent: Map<object, string> }
  >();
  /** The reports of one view of `notebook`. */
  return (notebook: string) => {
    const view = {};
    return (reason: NotebookSaveReason, title: string | null, again: boolean) => {
      const warning = notebooks.get(notebook) ?? { id: null, server: null, unsent: new Map() };
      const shown = () => warning.server ?? warning.unsent.values().next().value ?? null;
      const raised = shown() !== null;
      if (reason === "server") warning.server = title;
      else if (title === null) warning.unsent.delete(view);
      else warning.unsent.set(view, title);
      const next = shown();
      if (next === null) {
        if (warning.id !== null) toasts.close(warning.id);
        notebooks.delete(notebook);
        return;
      }
      notebooks.set(notebook, warning);
      // A warning the reader closed comes back after more edits.
      if (warning.id !== null || (raised && !again)) return;
      const id = toasts.add({
        type: "error",
        title: next,
        timeout: 0,
        onClose: () => {
          if (warning.id === id) warning.id = null;
        },
      });
      warning.id = id;
    };
  };
}
