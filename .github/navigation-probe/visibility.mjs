// Keep message IDs in memory only. Compare the bottommost visible row to the settled frame.
export function install(mode) {
  window.__trial = mode;
  let anchor;
  const findPane = (target) =>
    Array.from(document.querySelectorAll("[data-thread-find-key]"))
      .find((el) => el.dataset.threadFindKey === target)
      ?.querySelector(".messages-timeline-scroll");
  window.__remember = (target) => {
    const pane = findPane(target);
    if (!pane) throw Error("Wrong conversation before departure");
    const rect = pane.getBoundingClientRect();
    const end = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
    if (end < 800 || pane.scrollTop < 400) throw Error("Reader did not leave the end");
    const choices = [
      ...pane.querySelectorAll('[data-timeline-row-id][data-message-role="assistant"]'),
    ]
      .map((el) => ({ id: el.dataset.timelineRowId, box: el.getBoundingClientRect() }))
      .map(({ id, box }) => ({
        id,
        y: box.top - rect.top,
        overlap: Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top),
      }))
      .sort((a, b) => b.overlap - a.overlap);
    if (!choices[0]?.id || choices[0].overlap < 30) throw Error("No readable answer at departure");
    anchor = { target, id: choices[0].id, y: choices[0].y, end };
  };
  window.__note = (name) => {
    const r = window.__visibility;
    if (r && !r.done) r.events.push({ name, ms: performance.now() - r.start });
  };
  window.__measure = (target, start) => {
    const result = (window.__visibility = {
      start,
      events: [],
      frames: [],
      first: null,
      cover: null,
      done: false,
    });
    function sample() {
      if (result !== window.__visibility || result.done || performance.now() - start > 20000)
        return;
      requestAnimationFrame(sample);
      const pane = findPane(target);
      const node = pane?.closest("[data-thread-find-key]");
      const ms = performance.now() - start;
      if (!pane || !pane.querySelector("[data-timeline-row-id]")) {
        if (result.first !== null) result.frames.push({ ms, visible: false });
        return;
      }
      result.first ??= ms;
      const covered = !!node.querySelector("[data-timeline-opening-cover]");
      if (covered) result.cover ??= ms;
      const rect = pane.getBoundingClientRect();
      let last,
        error = null;
      for (const el of pane.querySelectorAll("[data-timeline-row-id]")) {
        const box = el.getBoundingClientRect();
        if (box.height <= 0 || box.width <= 0 || box.bottom <= rect.top || box.top >= rect.bottom)
          continue;
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        if (anchor && anchor.target === target && anchor.id === el.dataset.timelineRowId)
          error = Math.abs(box.top - rect.top - anchor.y);
        if (!last || last.bottom < box.bottom)
          last = { id: el.dataset.timelineRowId, bottom: box.bottom };
      }
      const visible = !!last && !covered && !node.hasAttribute("data-timeline-loading");
      result.frames.push({
        ms,
        visible,
        error,
        id: last?.id,
        y: last ? last.bottom - rect.bottom : null,
        end: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
      });
    }
    result.expectedEnd = anchor?.target === target ? anchor.end : null;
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
    const r = window.__visibility;
    r.done = true;
    const frames = r.frames;
    const first = frames.findIndex((f) => f.visible);
    const i = frames.findIndex((f, i) => f.visible && frames[i + 1]?.visible);
    const end = frames.at(-1);
    const visible = frames.filter((f) => f.visible);
    const wrong = (f) => !f.visible || f.id !== end.id || Math.abs(f.y - end.y) > 2;
    const lastWrong = frames.findLastIndex(wrong);
    const anchorWrong = (f) => !f.visible || f.error == null || f.error > 2;
    const settled = frames.findLastIndex(anchorWrong) + 1;
    const summary = (f) => (f?.visible ? { ms: f.ms, y: f.y, end: f.end } : null);
    return {
      trial: mode,
      reading:
        r.expectedEnd == null
          ? null
          : {
              departureEnd: r.expectedEnd,
              firstError: visible[0]?.error ?? null,
              finalError: end?.error ?? null,
              everWrong: visible.some(anchorWrong),
              stable: frames[settled]?.ms ?? null,
            },
      events: r.events,
      first: r.first,
      covered: r.cover,
      uncovered: i >= 0 ? frames[i].ms : null,
      following: i >= 0 ? frames[i + 1].ms : null,
      visibleFrames: visible.length,
      initial: summary(visible[0]),
      final: summary(end),
      stable: frames[lastWrong + 1]?.ms ?? null,
      rowChanged: visible.some((f) => f.id !== end.id),
      maxShift: Math.max(
        0,
        ...visible.filter((f) => f.id === end.id).map((f) => Math.abs(f.y - end.y)),
      ),
      blankAfter: first >= 0 && frames.slice(first).some((f) => !f.visible),
      flags: frames.slice(0, 20).map((f) => [f.ms, f.visible, f.id === end.id, f.y, f.end]),
    };
  };
}
