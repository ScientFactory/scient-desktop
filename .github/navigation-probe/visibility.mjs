// Evaluate only in the seeded Chromium benchmark. Output omits all route IDs and content.
export function install(mode) {
  window.__trial = mode;
  const events = [];
  window.__note = (name, key) => events.push({ at: performance.now(), name, key });
  const record = (target) => {
    const node = Array.from(document.querySelectorAll("[data-thread-find-key]")).find(
      (el) => el.dataset.threadFindKey === target,
    );
    const rows = !!node?.querySelector("[data-timeline-row-id]");
    const covered = !!node?.querySelector("[data-timeline-opening-cover]");
    const loading = node?.hasAttribute("data-timeline-loading");
    return { rows, covered, ready: rows && !covered && !loading };
  };
  window.__measure = (target, start) => {
    const result = (window.__visibility = {
      target,
      start,
      first: null,
      covered: null,
      uncovered: null,
      following: null,
    });
    let lastReady = false;
    const sample = () => {
      if (result !== window.__visibility || performance.now() - start > 20000) return;
      const state = record(target);
      const elapsed = performance.now() - start;
      if (state.rows) result.first ??= elapsed;
      if (state.covered) result.covered ??= elapsed;
      if (state.ready && lastReady) {
        result.following = elapsed;
        return;
      }
      if (state.ready) result.uncovered = elapsed;
      else result.uncovered = null;
      lastReady = state.ready;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  };
  document.addEventListener(
    "click",
    (event) => {
      if (window.__target) {
        window.__measure(window.__target, event.timeStamp);
        window.__target = undefined;
      }
    },
    true,
  );
  window.__collect = () => {
    const { target, start, ...timings } = window.__visibility;
    return {
      ...timings,
      trial: mode,
      events: events
        .filter((e) => e.at >= start)
        .slice(0, 120)
        .map((e) => ({
          ms: e.at - start,
          name: e.name,
          target: e.key == null ? null : e.key === target,
        })),
    };
  };
}
