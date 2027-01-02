// Apply only to the disposable CI harness, after both production builds are complete.
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
let source = readFileSync(file, "utf8");
function before(marker, code) {
  if (source.split(marker).length !== 2) throw Error("Unexpected harness: " + marker);
  source = source.replace(marker, () => code + "\n  " + marker);
}
before("import * as NodeHttp from", 'import { beginProbe } from "./phase-probe.mjs";');
before(
  'await page.goto(url, { waitUntil: "commit" });',
  'const finishLoad = await beginProbe(page, (threadId ? "thread-" : "home-") + cache);',
);
before("return { ...timing, ...network,", "await finishLoad(timing);");
before(
  'yield* browserPromise("press", async () => {',
  'const finishClick = mode.kind === "measure" ? yield* browserPromise("profile click", () => beginProbe(page, "switch-" + name + "-" + mode.round)) : undefined;',
);
before(
  'if (mode.kind === "trace") yield* mark(page, END_LABEL);',
  'if (finishClick) yield* browserPromise("record click", () => finishClick());',
);
before(
  "yield* browserPromise(`${name} ${step}`, act).pipe(",
  'const finishWheel = mode.kind === "measure" && name === "scroll-long" ? yield* browserPromise("profile scroll", () => beginProbe(h.page, "scroll-" + mode.round)) : undefined;',
);
before(
  'if (mode.kind === "trace") yield* mark(h.page, END_LABEL);',
  'if (finishWheel) yield* browserPromise("record scroll", () => finishWheel());',
);
writeFileSync(file, source);
