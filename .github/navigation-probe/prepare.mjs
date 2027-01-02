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

// No saved reading position, find, or user-message target on a fresh default open.
const file = "candidate/apps/web/src/components/chat/MessagesTimeline.tsx";
edit(file, [
  [
    "const hiddenForOpening =",
    `const probeEnd = globalThis.__trial === "hybrid" && !rememberedPosition && !findActive &&
    !openAtLastUserMessageAtOpening && citationRequest === null && !positionHistoryLoading && !anchorMessageId;
  const hiddenForOpening = !probeEnd &&`,
  ],
  ["initialScrollAtEnd={false}", "initialScrollAtEnd={probeEnd}"],
  [
    "onAligned: anchorLastUserMessage ?",
    `onAligned: (anchorLastUserMessage || (globalThis.__trial !== "normal" &&
        !findOpenAtOpening && !citationRequest && !anchorMessageId && !opensAtLastUserMessage)) ?`,
  ],
]);
edit("candidate/apps/web/src/components/chat/useTimelinePositionRestore.ts", [
  [
    "const settlesAtEnd = target === null && scrolling !== undefined;",
    `const settlesAtEnd = target === null && scrolling !== undefined;
    // Default to guarded when running the ordinary browser tests.
    const trial = globalThis.__trial ?? "guarded";
    // Observe where the existing restore actually lands. Keep the original hold,
    // two-frame settling, cancellation and follow logic completely intact.
    if((trial==="guarded"||trial==="hybrid") && !releaseForFind && !anchorLastUserMessage &&
        (target===null || index>=0)){
      let remaining=4;
      const view=viewport.scrollNode.ownerDocument.defaultView;
      const showWhenAligned=()=>{
        if(cancelled || !view) return;
        const element=list.getScrollableNode();
        const s=list.getState();
        if(!element || s.data!==rows || !element.clientHeight || element!==viewport.scrollNode) return;
        const end=measuredEndOffset(element);
        const desired = target ? rowTargetOffset(list,element,target) : end;
        const last=target ? true : !!s.elementAtIndex(rows.length-1);
        if(last && desired !== undefined && (trial==="hybrid" || desired<=end+1) && Math.abs(element.scrollTop-Math.min(end,desired))<=1) {
          globalThis.__note?.(target ? "saved-aligned":"end-aligned");
          onAligned();
        } else if(trial==="hybrid" || --remaining>0) view.requestAnimationFrame(showWhenAligned);
      };
      view?.requestAnimationFrame(showWhenAligned);
    }`,
  ],
  [
    "settled = await settleListScroll(list, measuredEndOffset, () => cancelled);",
    `settled = await settleListScroll(list, measuredEndOffset, () => cancelled,
        (trial==="settle" || trial==="guarded") && !releaseForFind ? onAligned : undefined);`,
  ],
]);
const page = 'const page = yield* browserPromise("page", () => context.newPage());';
const ready = "return { ...timing, ...network,";
const watch = "page.evaluate(`window.__clientMetrics.watch(location.pathname)`)";
const read = "const read = yield* evaluate(page, READ_SWITCH, SwitchRead);";
const hover = "yield* Effect.sleep(Duration.millis(350));";
edit("candidate/scripts/metrics/web/client-metrics.ts", [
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
