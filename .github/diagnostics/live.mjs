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
      if(["lines","scoped","brief"].includes(trial)){
        const limit=Math.ceil(front/lineHeight)*lineHeight+"px";
        if(lastLimit!==limit){
          root.style.setProperty("max-height",limit);
          lastLimit=limit;
          counts.limits++;
        }
      }
      ` + apply,
  ],
  [
    "known === undefined ? REVEAL_BUFFER_MS : 0",
    'known === undefined ? (trial==="brief" ? 125 : REVEAL_BUFFER_MS) : 0',
  ],
  [clear, clear + '\n      if(lastLimit) root.style.removeProperty("max-height");'],
]);
