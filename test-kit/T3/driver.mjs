// One long-lived headless window for T3, so scenarios do not pay for a new window each time.
// Runs snippets dropped in $DIR/cmd-N.js one at a time; writes $DIR/out-N.txt. Exits when idle for 8 min or after 100 min.
import * as lib from "./lib.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import util from "node:util";
const DIR = process.argv[2]; mkdirSync(DIR, { recursive: true });
const born = Date.now(); let last = Date.now(), n = 1;
const app = await lib.openApp({ dark: process.argv[3] === "dark" });
writeFileSync(`${DIR}/ready`, "1");
const AF = Object.getPrototypeOf(async function () {}).constructor;
const state = {};
while (Date.now() - last < 8 * 60e3 && Date.now() - born < 100 * 60e3 && !existsSync(`${DIR}/stop`)) {
  const f = `${DIR}/cmd-${n}.js`;
  if (!existsSync(f)) { await new Promise((r) => setTimeout(r, 100)); continue; }
  const lines = []; const log = (...a) => lines.push(a.map((x) => typeof x === "string" ? x : util.inspect(x, { depth: 5, breakLength: 200 })).join(" "));
  const real = console.log; console.log = log;
  const t = Date.now(); let timer;
  try {
    const h = await import(`./h.mjs?${n}`);
    const run = new AF("h", "lib", "app", "page", "log", "state", `const {${Object.keys(lib).join(",")}} = lib; const {${Object.keys(h).join(",")}} = h;\n` + readFileSync(f, "utf8"));
    await Promise.race([run(h, lib, app, app.page, log, state), new Promise((_, no) => { timer = setTimeout(() => no(new Error("SNIPPET LIMIT 55 s")), 55e3); })]);
  } catch (e) { log("ERROR", String(e.stack || e).slice(0, 1200)); }
  clearTimeout(timer); console.log = real;
  const errs = app.errors.splice(0).filter((e) => !e.includes("WebSocket"));
  if (errs.length) lines.push("PAGE ERRORS " + JSON.stringify(errs.slice(0, 5)));
  lines.push(`-- ${((Date.now() - t) / 1000).toFixed(1)} s`);
  writeFileSync(`${DIR}/out-${n}.tmp`, lines.join("\n") + "\n"); renameSync(`${DIR}/out-${n}.tmp`, `${DIR}/out-${n}.txt`);
  n++; last = Date.now();
}
await app.browser.close(); writeFileSync(`${DIR}/ended`, "1"); process.exit(0);
