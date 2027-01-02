// Insert identical milestones in both pinned builds. All variants are runner-only.
import { readFileSync, writeFileSync } from "node:fs";
function edit(file, pairs) {
  let text = readFileSync(file, "utf8");
  for (const [needle, replacement] of pairs) {
    if (text.split(needle).length !== 2) throw Error("Mismatch: " + file + " " + needle);
    text = text.replace(needle, () => replacement);
  }
  writeFileSync(file, text);
}

// Test the same bundle with the fast path off, one alignment check and two.
edit("candidate/apps/web/src/components/chat/useTimelinePositionRestore.ts", [
  ["if (onOpeningVisible && view &&", 'if (globalThis.__trial !== "normal" && onOpeningVisible && view &&'],
  ["if (matches && aligned) return onOpeningVisible();", `if (matches && (aligned || globalThis.__trial === "exact")) {
      globalThis.__note?.(target ? "saved-aligned" : "end-aligned");
      return onOpeningVisible();
    }`],
]);
const page = 'const page = yield* browserPromise("page", () => context.newPage());';
const ready = "return { ...timing, ...network,";
const watch = "page.evaluate(`window.__clientMetrics.watch(location.pathname)`)";
const read = "const read = yield* evaluate(page, READ_SWITCH, SwitchRead);";
const hover = "yield* Effect.sleep(Duration.millis(350));";
edit("candidate/scripts/metrics/web/client-metrics.ts", [
  [
    "browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 })",
    `browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2,
      ...(process.env.FILM ? {recordVideo:{dir:process.env.RUNNER_TEMP,size:VIEWPORT}} : {}) })`
  ],
  [
    "return { run: result, callSites, chromium: browser.version() };",
    `if(process.env.FILM) yield* browserPromise("save capture",async()=>{
      const video=page.video();
      await context.close();
      await video.saveAs(process.env.FILM+".webm");
    });
    return { run: result, callSites, chromium: browser.version() };`
  ],
  [
    "import * as NodeHttp from",
    'import { appendFileSync } from "node:fs";\nimport {install} from "./visibility.mjs";\nimport * as NodeHttp from',
  ],
  [
    page,
    page +
      `
    const probeCode="(() => {const direct=decodeURIComponent(location.pathname).endsWith("+
      JSON.stringify("/"+seeded.threads.medium)+");(" +install.toString()+ ")("+
      JSON.stringify(process.env.TRIAL)+
      ");if(direct) window.__measure("+
      JSON.stringify(rowKeyOf(seeded,"medium"))+",0);})();";
    yield* browserPromise("install visibility probe",()=>page.addInitScript(probeCode));`,
  ],
  [
    ready,
    `if(threadId!==undefined){
      const visibility = await page.evaluate("window.__collect()");
      appendFileSync(process.env.RESULTS,JSON.stringify({action:"load",cache,timing,visibility})+"\\n");
    }
    ` + ready,
  ],
  [
    hover,
    'const brief = mode.kind==="measure" && (mode.round===1 || mode.round===2);\n  yield* Effect.sleep(Duration.millis(brief ? 0 : 350));',
  ],
  [
    watch,
    "page.evaluate(`window.__target=\${JSON.stringify(rowKey)};window.__clientMetrics.watch(location.pathname)`)",
  ],
  [
    read,
    read +
      `
    const visibility=yield* browserPromise("collect switch",()=>page.evaluate("window.__collect()"));
    appendFileSync(process.env.RESULTS, JSON.stringify({action:"switch",name,round:mode.round,brief,visibility,reading:read.reading})+"\\n");
    if (process.env.FILM && name==="long" && mode.round===2) {
      yield* browserPromise("capture reading position",async()=>{
        for (const width of [1512, 720]) {
          await page.setViewportSize({width,height:900});
          for(const colorScheme of ["light","dark"]){
            await page.emulateMedia({colorScheme});
            await page.waitForTimeout(800);
            const actual=await page.evaluate(()=>document.documentElement.classList.contains("dark")?"dark":"light");
            await page.screenshot({path:process.env.FILM+"-"+width+"-"+colorScheme+"-"+actual+".png"});
          }
        }
      });
    }
    if (name==="long" && mode.round===1) {
      yield* browserPromise("move to an earlier answer",async()=>{
        const pane=page.locator(".messages-timeline-scroll").first();
        const box=await pane.boundingBox();
        if(!box) throw Error("Long thread missing");
        await page.mouse.move(box.x+box.width*0.45,box.y+box.height*0.45);
        for(let i=0;i<Number(process.env.WHEELS);i++){
          await page.mouse.wheel(0,-240);
          await page.waitForTimeout(40);
        }
        await page.waitForTimeout(750);
        await page.evaluate((key)=>window.__remember(key),rowKey);
      });
    }`,
  ],
]);
