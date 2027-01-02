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

for (const dir of ["candidate","reference"]) {
  edit(dir + "/apps/web/src/main.tsx", [
    ["const router = startAppServices();", 'globalThis.__note?.("services");const router = startAppServices();'],
    ["ReactDOM.createRoot(", 'globalThis.__note?.("root");ReactDOM.createRoot('],
  ]);
}
const page = 'const page = yield* browserPromise("page", () => context.newPage());';
const ready = "return { ...timing, ...network,";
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
]);
