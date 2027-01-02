import { afterEditorPaint } from "./afterEditorPaint";

/** Coalesce bookkeeping after input; the native editor continues painting immediately. */
export function createEditorBackgroundTask(quietMs = 120, maximumWaitMs = 1000) {
  let deadline: number | null = null;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelPaint: (() => void) | undefined;
  let pending: (() => void) | undefined;
  const cancel = () => {
    clearTimeout(timer);
    cancelPaint?.();
    timer = undefined;
    cancelPaint = undefined;
    pending = undefined;
    deadline = null;
  };
  /** Does the waiting work now, if any. */
  const flush = () => {
    const work = pending;
    cancel();
    work?.();
  };
  // Keep one wake-up for a burst. A key arriving between the timer and
  // paint may extend the quiet period, but never the publication deadline.
  const wake = () => {
    timer = undefined;
    const remaining = due - performance.now();
    if (remaining > 0) {
      timer = setTimeout(wake, Math.ceil(remaining));
      return;
    }
    cancelPaint = afterEditorPaint(() => {
      cancelPaint = undefined;
      if (performance.now() < due) return wake();
      flush();
    });
  };
  const schedule = (callback: () => void) => {
    const now = performance.now();
    pending = callback;
    deadline ??= now + maximumWaitMs;
    due = Math.min(now + quietMs, deadline);
    if (timer === undefined && !cancelPaint) timer = setTimeout(wake, Math.ceil(due - now));
  };
  return { schedule, flush, cancel };
}
