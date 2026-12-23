// Opt in for one Dev window with sessionStorage["scient.visual.timings"] = "on".
// Measurements stay in the renderer performance timeline. Never capture source,
// document identity, key values or event targets.
let sessions = 0;
let preparing = 0;

function record(metric: string, start: number, end: number) {
  if (start <= 0 || start > end) return;
  const name = "scient-visual:" + metric;
  if (performance.getEntriesByName(name, "measure").length >= 256) performance.clearMeasures(name);
  performance.measure(name, { start, end });
}

function keydown(event: KeyboardEvent) {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const area = event.target.closest(".composer-tiptap")
    ? "chat"
    : event.target.closest(".scient-latex-visual-document")
      ? "paper"
      : null;
  if (!area) return;
  const metric = area + (preparing ? "-opening" : "-after");
  const start = event.timeStamp;
  const dispatched = performance.now();
  requestAnimationFrame(() => {
    const frame = performance.now();
    record(metric + "-dispatch", start, dispatched);
    record(metric + "-frame", start, frame);
  });
}

export function observeVisualTiming(owner: Document) {
  try {
    if (sessionStorage.getItem("scient.visual.timings") !== "on") return null;
  } catch {
    return null;
  }
  const start = performance.now();
  let pending = true;
  preparing++;
  if (++sessions === 1) owner.addEventListener("keydown", keydown, true);
  return {
    finish(outcome: string) {
      if (!pending) return;
      pending = false;
      preparing--;
      record(
        outcome === "editable" || outcome === "source-only-content" ? "ready" : "failed",
        start,
        performance.now(),
      );
    },
    stop() {
      if (pending) preparing--;
      if (--sessions === 0) owner.removeEventListener("keydown", keydown, true);
    },
  };
}

export function recordEquationHandoff(
  event: PointerEvent,
  queued: boolean,
  math: import("mathlive").MathfieldElement,
) {
  if (!sessions || !event.isTrusted || !math.isConnected || !math.hasFocus()) return;
  record(queued ? "equation-with-input" : "equation", event.timeStamp, performance.now());
}
