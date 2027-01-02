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
edit("apps/web/src/components/chat/useStreamingBlockEntrance.ts", [
  [hook, hook + "\n    if (globalThis.__trial === 'direct') { globalThis.__trialCounts.bypass++; return; }"],
  [apply, "globalThis.__trialCounts.apply++; " + apply],
]);
