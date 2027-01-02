// Hosted synthetic fixture only. No runtime feature switches ship with Scient.
import { readFileSync, writeFileSync } from "node:fs";
function edit(relative, replacements, extra = "") {
  const file = "candidate/" + relative;
  let s = readFileSync(file, "utf8");
  for (const [needle, replacement] of replacements) {
    if (s.split(needle).length !== 2)
      throw Error("Unexpected source " + relative + " at " + needle);
    s = s.replace(needle, () => replacement);
  }
  writeFileSync(file, s + extra);
}
const page = 'const page = yield* browserPromise("page", () => context.newPage());';
const start = "const startedAt = yield* nowMs;\n  const before = yield* read;";
const end = "const seconds = ((yield* nowMs) - startedAt) / 1_000;";
edit("scripts/metrics/web/client-metrics.ts", [
  [
    "import * as NodeHttp from",
    'import { appendFileSync } from "node:fs";\nimport * as NodeHttp from',
  ],
  [
    page,
    page +
      `
  yield* browserPromise("select trial",()=>page.addInitScript((trial)=>{
    globalThis.__trial=trial;
    globalThis.__trialCounts={apply:0,limits:0,bypass:0,lists:0,reuse:0};
  },process.env.TRIAL));`,
  ],
  [
    start,
    `const snapshotTrial=()=>browserPromise("read trial",()=>h.page.evaluate(()=>({trial:globalThis.__trial,counts:globalThis.__trialCounts})));
  const initial=yield* snapshotTrial();
  ` + start,
  ],
  [
    end,
    end +
      `
  const finalTrial=yield* snapshotTrial();
  if(initial.trial!==process.env.TRIAL||finalTrial.trial!==initial.trial) throw Error("Wrong trial");
  const counters=Object.fromEntries(["LayoutCount","RecalcStyleCount","LayoutDuration","RecalcStyleDuration","ScriptDuration","TaskDuration"].map(key=>[key,after.get(key)-before.get(key)]));
  appendFileSync(process.env.COUNTS_LOG, JSON.stringify({trial:initial.trial,label,seconds,start:initial.counts,end:finalTrial.counts,...counters})+"\\n");`,
  ],
]);
const hook = "if (!isStreaming && known === undefined) return;";
const apply = 'root.style.setProperty("--reveal-front", `${front}px`);';
const clear = 'root.style.removeProperty("--reveal-line");';
edit("apps/web/src/components/chat/useStreamingBlockEntrance.ts", [
  [
    hook,
    hook +
      `
    const trial=globalThis.__trial;
    const counts=globalThis.__trialCounts;
    if(trial==="direct"){counts.bypass++;return;}
    let lastLimit="";`,
  ],
  [
    apply,
    `counts.apply++;
      if(trial==="lines" || trial==="mask"){
        const limit=trial==="mask"?"none":Math.ceil(front/lineHeight)*lineHeight+"px";
        if(lastLimit!==limit){
          root.style.setProperty("max-height",limit);
          lastLimit=limit;
          counts.limits++;
        }
      }
      ` + apply,
  ],
  [clear, clear + '\n      if(lastLimit) root.style.removeProperty("max-height");'],
]);
const last = ": effectiveActiveProviderSkills;";
edit(
  "apps/web/src/components/ChatView.tsx",
  [
    ["const timelineSkills =", "const computedTimelineSkills ="],
    [last, last + "\n  const timelineSkills = trialSkills(computedTimelineSkills);"],
  ],
  `
// Only compare serialized values in this single-page synthetic experiment.
let trialLast;
function trialSkills(next){
  globalThis.__trialCounts.lists++;
  if(globalThis.__trial!=="skills")return next;
  const encoded=JSON.stringify(next);
  if(trialLast && trialLast.encoded===encoded){
    if(trialLast.value!==next)globalThis.__trialCounts.reuse++;
    return trialLast.value;
  }
  trialLast={encoded,value:next};
  return next;
}
`,
);
