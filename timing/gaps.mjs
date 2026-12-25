// What the server's own trace had open during each event-loop gap. Usage: node gaps.mjs <start> [min-ms]
import fs from "node:fs";
const [n, min = "900"] = process.argv.slice(2);
const rd = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const T = rd(`C:/bct/timing/trace/${n}.ndjson`), S = rd(`C:/bct/timing/raw/${n}-server.jsonl`);
const st = (t) => Number(t.startTimeUnixNano) / 1e6, en = (t) => Number(t.endTimeUnixNano) / 1e6;
const up = S.find((l) => l.span === "process.start").t;
const bg = T.filter((t) => /ScientAgentBackgroundRuntime.tryOnce|ManagedProviderRuntimeActions.run$/.test(t.name) && t.durationMs > 1000);
for (const b of bg) console.log(`${b.name}: +${((st(b) - up) / 1000).toFixed(1)} s to +${((en(b) - up) / 1000).toFixed(1)} s after server start`);
for (const x of S.filter((l) => l.span === "event-loop.gap" && l.ms > +min)) {
  const from = x.t - x.ms;
  const open = T.filter((t) => en(t) > from && st(t) < x.t && t.durationMs < 100000 && t.name !== "session/prompt");
  const inInstall = bg.some((b) => /Actions.run/.test(b.name) && st(b) < x.t && en(b) > from);
  const near = T.filter((t) => st(t) > from - 60 && st(t) < from + 5).map((t) => t.name);
  console.log(`gap +${((from - up) / 1000).toFixed(1)} s ${Math.round(x.ms)} ms install-running:${inInstall} | begun just before: ${[...new Set(near)].slice(0, 6).join(", ")} | open: ${[...new Set(open.map((t) => t.name))].filter((k) => !near.includes(k)).slice(0, 8).join(", ")}`);
}
