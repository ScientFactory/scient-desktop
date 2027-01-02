// Per-frame breakdown of the scroll gesture in a raw Chrome trace from `client-metrics.ts --trace`.
//   node scroll-window.mjs <a-artifacts|b-artifacts>/trace.json [label]
// The stock analyzer (scripts/metrics/web/trace.ts) reads only the task of the first wheel event and
// tasks over 50 ms. This reads the whole window between the step's mark and its end mark. It prints
// numbers and event names only, no text or URLs.
import { readFileSync } from "node:fs";

const MARK = "client-metrics:";
const SLOT_MS = 1000 / 60;
const GROUPS = {
  script: [
    "FunctionCall",
    "EvaluateScript",
    "FireAnimationFrame",
    "TimerFire",
    "EventDispatch",
    "RunMicrotasks",
    "v8.callFunction",
  ],
  style: ["UpdateLayoutTree"],
  layout: ["Layout"],
  paint: ["PrePaint", "Paint", "Layerize", "UpdateLayer", "CompositeLayers", "Commit"],
  gc: ["MajorGC", "MinorGC", "V8.GCScavenger", "V8.GCFinalizeMC", "BlinkGC.AtomicPhase"],
};
const groupOf = new Map(
  Object.entries(GROUPS).flatMap(([group, names]) => names.map((name) => [name, group])),
);
const round = (value) => Math.round(value * 10) / 10;

/** Self time per group inside [from, to] (µs): a nested event's time leaves its parent's. */
export function selfTimes(events, from, to) {
  const totals = { task: 0, script: 0, style: 0, layout: 0, paint: 0, gc: 0 };
  const stack = [];
  const clip = (event) =>
    Math.max(0, Math.min(event.ts + event.dur, to) - Math.max(event.ts, from));
  for (const event of events) {
    if (event.ts >= to) break;
    if (event.ts + event.dur <= from) continue;
    while (stack.length && stack.at(-1).end <= event.ts) stack.pop();
    const time = clip(event) / 1000;
    if (event.name === "RunTask") totals.task += time;
    const group = groupOf.get(event.name);
    if (!group) continue;
    totals[group] += time;
    const parent = stack.at(-1);
    if (parent) totals[parent.group] -= time;
    stack.push({ group, end: event.ts + event.dur });
  }
  return totals;
}

export function analyze(trace, label = "scroll-long:") {
  const all = Array.isArray(trace) ? trace : trace.traceEvents;
  const start = all.find((event) => event.name?.startsWith(MARK + label));
  if (!start) throw new Error(`no ${label} mark in the trace`);
  const main = all
    .filter((event) => event.pid === start.pid && event.tid === start.tid && event.ts !== undefined)
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const end = main.find((event) => event.ts > start.ts && event.name?.startsWith(MARK));
  const to = end?.ts ?? Infinity;
  const spans = main.filter((event) => event.ph === "X" && event.dur !== undefined);
  // Explicit rAF marks, including frames without app callbacks. Use full-window task totals.
  if (!end || end.name !== MARK + "end") throw Error("Missing scroll end mark");
  const ticks = main
    .filter((e) => e.name === "scroll-pulse" && e.ts >= start.ts && e.ts < to)
    .map((e) => e.ts);
  if (ticks.length < 2) throw Error("No contiguous scroll pulse data");
  const frames = [];
  for (let index = 1; index < ticks.length; index++) {
    const [from, until] = [ticks[index - 1], ticks[index]];
    const inside = spans.filter((event) => event.ts >= from && event.ts < until);
    const styled = inside.filter((event) => event.name === "UpdateLayoutTree");
    const laidOut = inside.filter((event) => event.name === "Layout");
    const missed = Math.max(0, Math.round((until - from) / 1000 / SLOT_MS) - 1);
    frames.push({
      atMs: round((from - start.ts) / 1000),
      ms: round((until - from) / 1000),
      missed,
      ...Object.fromEntries(
        Object.entries(selfTimes(spans, from, until)).map(([key, value]) => [key, round(value)]),
      ),
      styledElements: styled.reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0),
      layouts: laidOut.length,
      // A layout or style pass with a script stack was forced by that script.
      forced: [...styled, ...laidOut].filter((event) => event.args?.beginData?.stackTrace?.length)
        .length,
      wheels: inside.filter(
        (event) => event.name === "EventDispatch" && event.args?.data?.type === "wheel",
      ).length,
      scrolls: inside.filter(
        (event) => event.name === "EventDispatch" && event.args?.data?.type === "scroll",
      ).length,
    });
  }
  const raster = all.filter(
    (event) =>
      event.ph === "X" &&
      event.pid === start.pid &&
      event.name === "RasterTask" &&
      event.ts >= start.ts &&
      event.ts <= to,
  );
  const sum = (rows, key) => round(rows.reduce((total, row) => total + row[key], 0));
  const keys = [
    "task",
    "script",
    "style",
    "layout",
    "paint",
    "gc",
    "styledElements",
    "layouts",
    "forced",
  ];
  const late = frames.filter((frame) => frame.missed > 0);
  // Retain clip geometry and numeric node IDs only. A paint clip is an upper bound.
  const clips = new Map();
  for (const e of spans) {
    if (e.name !== "Paint" || e.ts < start.ts || e.ts >= to) continue;
    const { nodeId, layerId, clip } = e.args?.data ?? {};
    if (!Array.isArray(clip) || clip.length !== 8 || !clip.every(Number.isFinite)) continue;
    const row = { nodeId: Number(nodeId), layerId: Number(layerId), clip: clip.map(Math.round) };
    const key = JSON.stringify(row);
    const prev = clips.get(key);
    if (prev) {
      prev.count++;
      prev.ms += e.dur / 1000;
    } else clips.set(key, { ...row, count: 1, ms: e.dur / 1000 });
  }
  return {
    // Keep only counts and normalized structural tags. Never retain page text or stacks.
    invalidations: Object.entries(Object.groupBy(
      main.filter(e => e.ts >= start.ts && e.ts < to && e.name?.endsWith("InvalidationTracking")),
      e => {
        const data = e.args?.data;
        const tag = data?.nodeName?.match(/^[A-Z]+(?=[.# ]|$)/)?.[0] ?? "-";
        const reason = /^[a-zA-Z -]{1,50}$/.test(data?.reason ?? "") ? data.reason : "-";
        return [e.name, tag, reason].join("/");
      }
    )).map(([kind, arr])=>({kind, count:arr.length})).sort((a,b)=>b.count-a.count).slice(0,40),
    paintClips: [...clips.values()].sort((a, b) => b.count - a.count || b.ms - a.ms).slice(0, 35),
    rasterByLayer: Object.entries(
      Object.groupBy(raster, (e) =>
        String(e.args?.tileData?.layerId ?? e.args?.data?.layerId ?? "unknown"),
      ),
    )
      .map(([layerId, tasks]) => ({
        layerId,
        count: tasks.length,
        ms: round(tasks.reduce((a, t) => a + t.dur / 1000, 0)),
      }))
      .sort((a, b) => b.ms - a.ms),
    frames: frames.length,
    windowMs: round((to - start.ts) / 1000),
    windowTotals: selfTimes(spans, start.ts, to),
    wheelEvents: spans.filter(
      (e) =>
        e.ts >= start.ts &&
        e.ts < to &&
        e.name === "EventDispatch" &&
        e.args?.data?.type === "wheel",
    ).length,
    missed: sum(frames, "missed"),
    totals: Object.fromEntries(keys.map((key) => [key, sum(frames, key)])),
    lateFrames: late,
    // Idle renderer time does not identify which other process is responsible.
    lateFramesMainThreadIdle: late.filter((frame) => frame.task < frame.ms * 0.5).length,
    rasterMs: raster.length
      ? round(raster.reduce((total, event) => total + (event.dur ?? 0) / 1000, 0))
      : null,
  };
}

if (process.argv[1]?.endsWith("scroll-window.mjs") && process.argv[2]) {
  console.log(
    JSON.stringify(
      analyze(JSON.parse(readFileSync(process.argv[2], "utf8")), process.argv[3]),
      null,
      2,
    ),
  );
}
