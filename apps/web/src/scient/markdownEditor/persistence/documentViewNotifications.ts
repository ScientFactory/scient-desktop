import { afterEditorPaint } from "../../latex/afterEditorPaint";
type Subscribe = (listener: () => void) => () => void;
type EditScope = {
  lease: Subscribe;
  registry: Subscribe | undefined;
  draft: object | undefined;
};
let editing: EditScope | undefined;

export function isLocalInkEdit(subscribe: Subscribe): boolean {
  return import.meta.env.DEV && editing?.lease === subscribe;
}

// Only React presentation subscribers participate. The lease, registry,
// recovery journal and navigation guards still receive the edit synchronously.
export function withInkEdit<T>(
  subscribe: Subscribe,
  edit: () => T,
  registry?: Subscribe,
  draft?: object,
): T {
  const previous = editing;
  editing = { lease: subscribe, registry, draft };
  try {
    return edit();
  } finally {
    editing = previous;
  }
}

export function documentViewSubscription(subscribe: Subscribe, draft?: object): Subscribe {
  if (!import.meta.env.DEV) return subscribe;
  return (notify) => {
    let cancel: (() => void) | undefined;
    function flush() {
      cancel?.();
      cancel = undefined;
      notify();
    }
    const stop = subscribe(() => {
      const local =
        editing &&
        (editing.lease === subscribe ||
          editing.registry === subscribe ||
          (draft !== undefined && editing.draft === draft));
      if (!local || typeof requestAnimationFrame !== "function") return flush();
      cancel ??= afterEditorPaint(flush);
    });
    return () => {
      stop();
      cancel?.();
    };
  };
}
