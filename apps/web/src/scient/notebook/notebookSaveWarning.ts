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
 * One "not saved" warning per notebook, whichever view raised it. A save that works, from any
 * view, closes it; so does the last view that raised it closing with nothing of its own unsaved.
 */
export function createNotebookSaveWarnings<Id>(toasts: NotebookWarningToasts<Id>) {
  const warnings = new Map<string, { id: Id | null; readonly holders: Set<object> }>();
  const close = (notebook: string) => {
    const warning = warnings.get(notebook);
    if (warning?.id != null) toasts.close(warning.id);
    warnings.delete(notebook);
  };
  /** The calls for one view of `notebook`. */
  return (notebook: string) => {
    const holder = {};
    return {
      show: (title: string | null) => {
        if (title === null) return close(notebook);
        const warning = warnings.get(notebook) ?? { id: null, holders: new Set<object>() };
        warnings.set(notebook, warning);
        warning.holders.add(holder);
        if (warning.id !== null) return;
        const id = toasts.add({
          type: "error",
          title,
          timeout: 0,
          onClose: () => {
            if (warning.id === id) warning.id = null;
          },
        });
        warning.id = id;
      },
      retire: () => {
        const warning = warnings.get(notebook);
        warning?.holders.delete(holder);
        if (warning?.holders.size === 0) close(notebook);
      },
    };
  };
}
