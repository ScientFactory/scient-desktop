// One line per start: press times, when pressing began, the server's stalls, and how much of each slow press
// was spent inside a stall. Usage: node overlap.mjs [slow-ms] ; prints Markdown.
import fs from "node:fs";
const slow = +(process.argv[2] ?? 1000), J = process.argv[3] === "json";
const rd = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const names = fs.readdirSync("raw").filter((f) => f.endsWith("-calls.jsonl")).map((f) => f.slice(0, -12)).sort();
const out = [], presses = [];
for (const n of names) {
  const C = rd(`raw/${n}-calls.jsonl`), S = rd(`raw/${n}-server.jsonl`), D = fs.existsSync(`raw/${n}-desktop.jsonl`) ? rd(`raw/${n}-desktop.jsonl`) : [];
  const up = S.find((l) => l.span === "process.start").t, s = (t) => ((t - up) / 1000).toFixed(1);
  const gaps = S.filter((l) => l.span === "event-loop.gap" && l.t - up > 20000 && l.ms > 200).map((l) => ({ a: l.t - l.ms, b: l.t, ms: Math.round(l.ms) }));
  const acts = C.filter((c) => c.kind === "act").map((c) => ({ ...c, b: Date.parse(c.at), a: Date.parse(c.at) - c.ms }));
  const limits = S.filter((l) => /answered/.test(l.span) && l.hit).length, answered = S.filter((l) => /answered/.test(l.span) && "hit" in l).length;
  if (!acts.length) { out.push(`| ${n} | void | - | ${gaps.filter((g) => g.ms > 900).map((g) => `${s(g.a)}: ${g.ms}`).join("; ")} | - |`); continue; }
  for (const x of acts) x.inStall = Math.round(gaps.reduce((k, g) => k + Math.max(0, Math.min(x.b, g.b) - Math.max(x.a, g.a)), 0));
  const row = acts.map((x) => (x.outcome === "ok" ? (x.ms > slow ? `**${x.ms}**` : x.ms) : `(${x.ms})`)).join(" ");
  out.push(`| ${n} | ${row} | ${s(acts[0].a)} | ${gaps.filter((g) => g.ms > 900).map((g) => `${s(g.a)}: ${g.ms}`).join("; ")} | ${limits} of ${answered} |`);
  for (const x of acts) presses.push({ n, what: x.what, outcome: x.outcome, ms: x.ms, at: +s(x.a), inStall: x.inStall, desktopGaps: D.filter((l) => /gap/.test(l.span) && l.t > x.a && l.t - l.ms < x.b).length });
}
console.log("| Start | Press times, ms (refused calls in brackets) | First press, s after server start | Server stalls over 900 ms (s after server start: ms) | `answered()` calls that hit their limit |\n|---|---|---|---|---|\n" + out.join("\n"));
console.log(`\n| Slow press (over ${slow} ms) | Total ms | Inside a server stall, ms | Rest, ms |\n|---|---|---|---|`);
for (const p of presses.filter((p) => p.ms > slow)) console.log(`| ${p.n}, ${p.what}, at ${p.at} s | ${p.ms} | ${p.inStall} | ${p.ms - p.inStall} |`);
for (const b of ["main", "pr"]) { const P = presses.filter((p) => p.n.startsWith(b + "-")), hit = P.filter((p) => p.inStall > 0), no = P.filter((p) => p.inStall === 0).map((p) => p.ms).sort((x, y) => x - y);
  if (P.length) console.log(`\n${b}: ${P.length} calls in ${new Set(P.map((p) => p.n)).size} valid starts; over ${slow} ms: ${P.filter((p) => p.ms > slow).length}; calls that met a stall: ${hit.length}; calls that met none: ${no.length}, median ${no[no.length >> 1]}, highest ${no.at(-1)} ms`); }
