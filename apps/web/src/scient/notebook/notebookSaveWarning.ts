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

interface NotebookWarning<Id> {
  id: Id | null;
  server: string | null;
  readonly unsent: Map<object, string>;
  readonly open: Set<object>;
}

/**
 * One "not saved" warning per notebook, shown while a reason stands: the server could not write
 * the notebook, which any view's save or read ends, as does its last view closing with no edits
 * left unsent; or a view's edits are not sent, which only that view can end.
 */
export function createNotebookSaveWarnings<Id>(toasts: NotebookWarningToasts<Id>) {
  const notebooks = new Map<string, NotebookWarning<Id>>();
  const shown = (warning: NotebookWarning<Id>) =>
    warning.server ?? warning.unsent.values().next().value ?? null;
  /** The calls of one view of `notebook`, open from its first report until it closes. */
  return (notebook: string) => {
    const view = {};
    let closed = false;
    const update = (change: (warning: NotebookWarning<Id>) => void, again: boolean) => {
      const warning = notebooks.get(notebook) ?? {
        id: null,
        server: null,
        unsent: new Map(),
        open: new Set(),
      };
      const raised = shown(warning) !== null;
      change(warning);
      if (warning.open.size === 0 && warning.unsent.size === 0) warning.server = null;
      const next = shown(warning);
      if (next === null && warning.id !== null) {
        toasts.close(warning.id);
        warning.id = null;
      }
      if (next === null && warning.open.size === 0) {
        notebooks.delete(notebook);
        return;
      }
      notebooks.set(notebook, warning);
      // A warning the reader closed comes back after more edits.
      if (next === null || warning.id !== null || (raised && !again)) return;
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
    return {
      onSaveProblem: (reason: NotebookSaveReason, title: string | null, again: boolean) =>
        update((warning) => {
          if (!closed) warning.open.add(view);
          if (reason === "server") warning.server = title;
          else if (title === null) warning.unsent.delete(view);
          else warning.unsent.set(view, title);
        }, again),
      onClosed: () => {
        closed = true;
        update((warning) => warning.open.delete(view), false);
      },
    };
  };
}
