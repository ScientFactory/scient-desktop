// Test-only switches in two disposable builds. Never used by the product branch.
import { readFileSync, writeFileSync } from "node:fs";
function edit(path, replacements) {
  let source = readFileSync(path, "utf8");
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2)
      throw Error("Unexpected source in " + path + ": " + before);
    source = source.replace(before, () => after);
  }
  writeFileSync(path, source);
}

const harness = "candidate/scripts/metrics/web/client-metrics.ts";
const begin = 'if (mode.kind === "trace") yield* mark(h.page, `${name}:${step}`);';
const end = 'if (mode.kind === "trace") yield* mark(h.page, END_LABEL);';
const setup = 'yield* browserPromise("scroll to the bottom", () => toBottom(600));';
const start = 'const start = yield* browserPromise("measure the bottom", measure);';
const traveled = "const travelled = end.fromBottom - start.fromBottom;";
edit(harness, [
  [
    "const VIEWPORT = { width: 1512, height: 900 };",
    'const VIEWPORT = { width: process.env.TRIAL==="wide" ? 1516 : process.env.TRIAL==="narrow" ? 1508 : 1512, height: 900 };',
  ],
  [
    "import * as NodeHttp from",
    'import {applyTreatment,inspectLayers,restoreNavigation} from "./treatment.mjs";\nimport {appendFileSync} from "node:fs";\nimport * as NodeHttp from',
  ],
  [
    'yield* Console.error("tracing one more round...");',
    'yield* Console.error("tracing one more round...");\n    yield* browserPromise("restore sidebar for navigation", () => restoreNavigation(h.page));',
  ],
  [
    setup,
    `const treatment = yield* browserPromise("apply treatment", () => applyTreatment(h.page,process.env.TRIAL,mode.kind==="trace"));
     ` + setup,
  ],
  [
    start,
    start +
      `
    const stopInspect = mode.kind === "trace" ? yield* browserPromise("inspect layers",()=>inspectLayers(h.page)) : null;\n    const heights = yield* browserPromise("sample row geometry", () => scroller.evaluate(element =>
      [...element.querySelectorAll('[data-message-role="assistant"]')].map(row=>{
        const style=getComputedStyle(row);
        const height=row.getBoundingClientRect().height;
        return {height, content:height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth), empty:!!row.querySelector('[data-probe-empty]')};
      }).filter(r=>r.height>0)
    ));`,
  ],
  [
    begin,
    `if (mode.kind === "trace") {
      yield* browserPromise("trace heartbeat", () => h.page.evaluate("window.__motionCapture(true);window.__pulse=requestAnimationFrame(function tick(){performance.mark('scroll-pulse');window.__pulse=requestAnimationFrame(tick)})"));
    }
    ` + begin,
  ],
  [
    end,
    end +
      `
    if (mode.kind === "trace") yield* browserPromise("stop heartbeat",()=>h.page.evaluate("cancelAnimationFrame(window.__pulse)"));`,
  ],
  [
    "const intervals = Math.max(1, step.frames.length - 1);",
    `const intervals = Math.max(1, step.frames.length - 1);
    window.__gesture = {dropped, intervals, longest: Math.max(...step.frames.slice(1).map((ts,i)=>ts-step.frames[i])), elapsed: step.frames.at(-1)-step.frames[0]};`,
  ],
  [
    traveled,
    traveled +
      `
    const gesture=mode.kind==="measure" ? yield* browserPromise("read gesture", ()=>h.page.evaluate("window.__gesture")) : null;
    const motion = stopInspect ? yield* browserPromise("collect transitions",()=>h.page.evaluate("window.__motionCapture(false)")) : null;
    const layers = stopInspect ? yield* browserPromise("map layers",stopInspect) : null;\n    appendFileSync(process.env.GESTURE_LOG, JSON.stringify({mode,treatment,motion,layers,heights,travelled,gesture,scrollable:start.scrollable})+"\\n");`,
  ],
]);


// Check the actual category list before either build starts. Per-node invalidation
// events can exhaust Chromium's trace buffer during the long conversation.
const categories = readFileSync(harness, "utf8").match(/const TRACE_CATEGORIES = \[([^\]]+)\]/)?.[1];
if (!categories?.includes('"blink.user_timing"') || categories.includes("invalidationTracking")) {
  throw Error("Expected the regular client-metrics timing categories");
}
