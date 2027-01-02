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

for (const tree of ['candidate','reference']) {
  const dir=tree+'/apps/web/src/components/chat/';
  edit(dir+'MessagesTimeline.tsx', [['estimatedItemSize={90}','estimatedItemSize={90} drawDistance={globalThis.__distance ?? 250}']]);
  const keyStart="  const alwaysRenderKeys = [";
  edit(dir+'MessagesTimeline.tsx',[[keyStart,`
  const [prepared, setPrepared] = useState({key: null as string|null, count:0});
  useEffect(()=>{
    if (!listIdentityKey || !globalThis.__prepareRecent) return;
    let count=0;
    const prepare=()=>{
      count += globalThis.__prepareRecent;
      setPrepared({key:listIdentityKey,count});
      if (count<12) timer=setTimeout(prepare,100);
    };
    let timer=setTimeout(prepare,450);
    return ()=>clearTimeout(timer);
  },[listIdentityKey]);
  const limit=prepared.key===listIdentityKey ? prepared.count : 0;
  const recentKeys:string[]=[];
  if(limit>0){
    let turns=0;
    for(let i=rows.length-1;i>=0;i--){
      const entry=rows[i];
      if(entry!==firstMessageRow && entry!==lastMessageRow) recentKeys.push(entry.id);
      if(entry.kind==="message" && entry.message.role==="user" && ++turns===limit)break;
    }
  }
  const alwaysRenderKeys = [
    ...recentKeys,`]]);
  const marker='export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {';
  edit(dir+'TimelineAssistantRows.tsx',[[marker,`import {useLayoutEffect as useMountTrace} from "react";
${marker}
    useMountTrace(()=>{if(globalThis.__tracingMounts)performance.mark("answer-mounted")},[row.message.id]);`]]);
}
edit("candidate/apps/web/src/components/chat/TimelineAssistantRows.tsx",[
  ['                className="scient-reply-prose"','                className={globalThis.__plain ? undefined : "scient-reply-prose"}'],
  ['{canForkConversation === true && ctx.onForkAssistantMessage ?', '{!globalThis.__lean && canForkConversation === true && ctx.onForkAssistantMessage ?'],
  ['{!message.streaming && podcastPrompt && threadRef && workspaceRoot && (','{!globalThis.__lean && !message.streaming && podcastPrompt && threadRef && workspaceRoot && ('],
  ['{!message.streaming && ctx.threadRef && message.text.trim() ? (','{!globalThis.__lean && !message.streaming && ctx.threadRef && message.text.trim() ? ('],
]);

const harness = "candidate/scripts/metrics/web/client-metrics.ts";
const begin = 'if (mode.kind === "trace") yield* mark(h.page, `${name}:${step}`);';
const end = 'if (mode.kind === "trace") yield* mark(h.page, END_LABEL);';
const setup = 'yield* browserPromise("scroll to the bottom", () => toBottom(600));';
const start = 'const start = yield* browserPromise("measure the bottom", measure);';
const traveled = "const travelled = end.fromBottom - start.fromBottom;";
edit(harness, [
  ['const SCROLL_HEADROOM_PX = 3_000;', 'const SCROLL_HEADROOM_PX = 11_000;'],
  ['      watch.frames.push({',`      if (watch.clickAt!==null && location.pathname!==fromPath) {
         const elapsed=ts-watch.clickAt;
         if(elapsed>=350 && elapsed<1500){
           if(watch.prior!==undefined)watch.gap=Math.max(watch.gap||0, ts-watch.prior);
           watch.prior=ts;
           if(!watch.initial || (!watch.late && elapsed>=1450)){
             const view=document.querySelector(".messages-timeline-scroll");
             if(view){
               const pos={at:Math.round(elapsed), bottom:Math.round(view.scrollHeight-view.clientHeight-view.scrollTop), answers:view.querySelectorAll('[data-message-role="assistant"]').length};
               if(!watch.initial)watch.initial=pos;else watch.late=pos;
             }
           }
         }
       }
       watch.frames.push({`],
  ['  const clickAt = watch.clickAt;',`  window.__opening={initial:watch.initial,late:watch.late,gap:watch.gap};
    const clickAt = watch.clickAt;`],
  ["await page.evaluate(INSTALL_PROBES);",`await page.evaluate(INSTALL_PROBES);
    await page.evaluate(trial=>{
      window.__distance=trial==="deep" ? 3600 : 250;
      window.__prepareRecent=({all:12,upstreamall:12,extra:2})[trial]??0;
      window.__plain=trial==="prose"||trial==="both";
      window.__lean=trial==="buttons"||trial==="both";
    },process.env.TRIAL);`],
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
     ` + setup + `
     const offset = mode.kind==="measure" && mode.round%2 ? 8000 : 0;
     if(offset) yield* browserPromise("older rows",async()=>{
       await scroller.evaluate((element,amount)=>{element.scrollTop=element.scrollHeight-element.clientHeight-amount},offset);
       await h.page.waitForTimeout(750);
     });
     const opening=mode.kind==="measure" ? yield* browserPromise("read opening",()=>h.page.evaluate(()=>window.__opening)):null;`,
  ],
  [
    start,
    start +
      `
    yield* browserPromise("record initial answer identities",()=>h.page.evaluate(()=>{
      const initial=[...document.querySelectorAll('[data-message-role="assistant"]')];
      window.__initialCount=initial.length;
      window.__initialRows=new WeakMap(initial.map(el=>[el,el.getAttribute('data-message-id')]));
    }));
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
      yield* browserPromise("trace heartbeat", () => h.page.evaluate("window.__tracingMounts=true;window.__motionCapture(true);window.__pulse=requestAnimationFrame(function tick(){performance.mark('scroll-pulse');window.__pulse=requestAnimationFrame(tick)})"));
    }
    ` + begin,
  ],
  [
    end,
    end +
      `
    if (mode.kind === "trace") yield* browserPromise("stop heartbeat",()=>h.page.evaluate("window.__tracingMounts=false;cancelAnimationFrame(window.__pulse)"));`,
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
    const census=yield* browserPromise("record final answer identities",()=>h.page.evaluate(()=>{
      const prev=window.__initialRows;
      const rows=[...document.querySelectorAll('[data-message-role="assistant"]')];
      delete window.__initialRows;
      return {before:window.__initialCount,after:rows.length,retained:rows.filter(el=>prev.get(el)===el.getAttribute('data-message-id')).length};
    }));
    const motion = stopInspect ? yield* browserPromise("collect transitions",()=>h.page.evaluate("window.__motionCapture(false)")) : null;
    const layers = stopInspect ? yield* browserPromise("map layers",stopInspect) : null;\n    appendFileSync(process.env.GESTURE_LOG, JSON.stringify({mode,opening,offset,fromBottom:start.fromBottom,treatment,motion,layers,heights,travelled,gesture,census,scrollable:start.scrollable})+"\\n");`,
  ],
]);


// Check the actual category list before either build starts. Per-node invalidation
// events can exhaust Chromium's trace buffer during the long conversation.
const categories = readFileSync(harness, "utf8").match(/const TRACE_CATEGORIES = \[([^\]]+)\]/)?.[1];
if (!categories?.includes('"blink.user_timing"') || categories.includes("invalidationTracking")) {
  throw Error("Expected the regular client-metrics timing categories");
}
