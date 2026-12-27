// T6: one long-lived headless window; runs snippets cmd-N.js from run/<name>/. Ends idle 10 min or after 110 min.
import { openApp } from "./lib.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import util from "node:util";
const DIR = process.argv[2]; mkdirSync(DIR, { recursive: true });
const born = Date.now(); let last = Date.now(), n = 1;
const opts = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const app = await openApp(opts);
app.page.setDefaultTimeout(3000);
writeFileSync(`${DIR}/ready`, "1");
const AF = Object.getPrototypeOf(async function () {}).constructor;
const state = {};
while (Date.now() - last < 10 * 60e3 && Date.now() - born < 110 * 60e3 && !existsSync(`${DIR}/stop`)) {
  const f = `${DIR}/cmd-${n}.js`;
  if (!existsSync(f)) { await new Promise((r) => setTimeout(r, 100)); continue; }
  const lines = []; const log = (...a) => lines.push(a.map((x) => typeof x === "string" ? x : util.inspect(x, { depth: 5, breakLength: 200 })).join(" "));
  const t = Date.now(); let timer;
  const lib = await import("./lib.mjs?t=" + Date.now());
  try {
    const run = new AF("lib", "app", "page", "log", "state", `const {${Object.keys(lib).join(",")}} = lib;\n` + readFileSync(f, "utf8"));
    await Promise.race([run(lib, app, app.page, log, state), new Promise((_, no) => { timer = setTimeout(() => no(new Error("SNIPPET LIMIT 60 s")), 60e3); })]);
  } catch (e) { log("ERROR", String(e.stack || e).slice(0, 900)); }
  clearTimeout(timer);
  const errs = app.errors.splice(0).filter((e) => !e.includes("WebSocket"));
  if (errs.length) lines.push("PAGE ERRORS " + JSON.stringify(errs.slice(0, 5)));
  lines.push(`-- ${((Date.now() - t) / 1000).toFixed(1)} s`);
  writeFileSync(`${DIR}/out-${n}.tmp`, lines.join("\n") + "\n"); renameSync(`${DIR}/out-${n}.tmp`, `${DIR}/out-${n}.txt`);
  n++; last = Date.now();
}
await app.browser.close(); writeFileSync(`${DIR}/ended`, "1"); process.exit(0);
