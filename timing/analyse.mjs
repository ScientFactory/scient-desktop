// Reads raw/<start>-{calls,server,desktop}.jsonl. Usage: node analyse.mjs [slow-ms]
import fs from "node:fs";
import path from "node:path";
const raw = path.join(import.meta.dirname, "raw");
const SLOW = Number(process.argv[2] ?? 1000);
const read = (f) => (fs.existsSync(path.join(raw, f)) ? fs.readFileSync(path.join(raw, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const names = fs.readdirSync(raw).filter((f) => f.endsWith("-calls.jsonl")).map((f) => f.replace("-calls.jsonl", "")).sort((a, b) => a.slice(-2).localeCompare(b.slice(-2)) || b.localeCompare(a));
const slow = [];
console.log("start | acts | presses that went through (ms) | refused calls (ms) | slow");
for (const name of names) {
  const calls = read(`${name}-calls.jsonl`);
  const acts = calls.filter((l) => l.kind === "act").map((l) => ({ ...l, end: +new Date(l.at), start: +new Date(l.at) - l.ms }));
  const server = read(`${name}-server.jsonl`), desktop = read(`${name}-desktop.jsonl`);
  const timing = calls.find((l) => l.kind === "result" && l.task === "timing");
  const ok = acts.filter((a) => a.outcome === "ok"), refused = acts.filter((a) => a.outcome.startsWith("refused"));
  const mine = acts.filter((a) => a.ms > SLOW);
  console.log(`${name} | ${acts.length} | ${ok.map((a) => a.ms).join(" ")} | ${refused.map((a) => a.ms).join(" ")} | ${mine.length}`);
  const gaps = (l) => l.filter((x) => x.span === "event-loop.gap" && acts.length && x.t > acts[0].start - 1000 && x.t < acts.at(-1).end + 1000).map((x) => Math.round(x.ms));
  const limits = server.filter((l) => l.hit);
  console.log(`   loop gaps>200: server [${gaps(server)}] desktop [${gaps(desktop)}] page [${(timing?.gaps ?? []).map((g) => g[1])}]; reloads page ${timing?.pageReloaded} app ${timing?.appReloaded}; tab visible ${timing?.tabVisible} ${timing?.size}; hidden ${JSON.stringify(timing?.hidden?.map((h) => h[1]))}; limits hit ${limits.length}${limits.length ? " " + limits.map((l) => l.span) : ""}`);
  for (const a of mine) {
    slow.push([name, a]);
    const inside = [...server.map((l) => ({ p: "server", ...l })), ...desktop.map((l) => ({ p: "desktop", ...l }))].filter((l) => l.t >= a.start - 100 && l.t - l.ms <= a.end + 100 && (l.ms >= 50 || l.hit || /^host\.|gap/.test(l.span))).sort((x, y) => x.t - x.ms - (y.t - y.ms));
    console.log(`  SLOW ${a.what}: ${a.outcome} ${a.ms} ms`);
    for (const l of inside) console.log(`     +${String(Math.round(l.t - l.ms - a.start)).padStart(5)} ${String(Math.round(l.ms)).padStart(5)} ms ${l.p.padEnd(7)} ${l.span}${l.about ? " " + l.about : ""}${l.hit ? " HIT LIMIT" : ""}${l.failed && l.failed !== true ? " failed: " + l.failed : ""}${"enabled" in l ? " " + l.enabled : ""}${"active" in l ? " " + l.active : ""}`);
  }
}
