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

const row = "<AssistantTimelineRow row={row} />";
for (const tree of ["candidate", "reference"]) {
  edit(tree + "/apps/web/src/components/chat/MessagesTimeline.tsx", [
    [
      row,
      `
    globalThis.__probeHeight ? (
      <div data-probe-empty="" style={{ height: globalThis.__probeHeight }}>
        <span data-reading-end="true" aria-hidden="true" className="block h-0" style={{ position: "relative", top: "100%" }} />
      </div>
    ) : (${row})`,
    ],
  ]);
}

const harness = "candidate/scripts/metrics/web/client-metrics.ts";
const begin = 'if (mode.kind === "trace") yield* mark(h.page, `${name}:${step}`);';
const end = 'if (mode.kind === "trace") yield* mark(h.page, END_LABEL);';
const setup = "await page.evaluate(INSTALL_PROBES);";
const start = 'const start = yield* browserPromise("measure the bottom", measure);';
const traveled = "const travelled = end.fromBottom - start.fromBottom;";
edit(harness, [
  [
    "import * as NodeHttp from",
    'import {appendFileSync} from "node:fs";\nimport * as NodeHttp from',
  ],
  [
    setup,
    setup +
      `
    await page.evaluate("globalThis.__probeHeight = " + JSON.stringify(Number(process.env.EMPTY_HEIGHT || 0)));`,
  ],
  [
    start,
    start +
      `
    const heights = yield* browserPromise("sample row geometry", () => scroller.evaluate(element =>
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
      yield* browserPromise("trace heartbeat", () => h.page.evaluate("window.__pulse=requestAnimationFrame(function tick(){performance.mark('scroll-pulse');window.__pulse=requestAnimationFrame(tick)})"));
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
    appendFileSync(process.env.GESTURE_LOG, JSON.stringify({mode,heights,travelled,gesture,scrollable:start.scrollable})+"\\n");`,
  ],
]);
