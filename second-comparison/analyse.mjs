// Second comparison, unmodified builds. Times come from the driver; causes only from the app's own trace.
// Usage: node analyse.mjs [slow-ms]  -> Markdown
import fs from "node:fs";
const slow = +(process.argv[2] ?? 1000), R = "C:/bct/second/raw/", T = "C:/bct/second/trace/";
const rd = (f) => !fs.existsSync(f) ? [] : fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const names = fs.readdirSync(R).filter((f) => f.endsWith("-calls.jsonl")).map((f) => f.slice(0, -12)).sort();
const rows = [], detail = [], all = [], other = [];
for (const n of names) {
  const C = rd(`${R}${n}-calls.jsonl`), meta = rd(`${R}${n}-meta.json`)[0], tr = rd(`${T}${n}.ndjson`).map((t) => ({ n: t.name, a: Number(t.startTimeUnixNano) / 1e6, b: Number(t.endTimeUnixNano) / 1e6 }));
  const acts = C.filter((c) => c.kind === "act").map((c) => ({ ...c, b: Date.parse(c.at), a: Date.parse(c.at) - c.ms })), end = C.find((c) => c.task === "timing");
  if (!end) { rows.push(`| ${n} | void: ${(C.find((c) => c.kind === "step-failed")?.error ?? "no result").split("\n")[0]} | | | | | |`); continue; }
  const rel = (t) => ((t - meta.serverAnswered) / 1000).toFixed(1);
  // each press against the page's own log of clicks (its handler runs once per click that arrived)
  const clicks = end.clicks.map(([t, what]) => ({ t, what })); let wrong = 0;
  for (const x of acts) { const key = x.what.split(/,| in the/)[0].toLowerCase(); x.seen = clicks.filter((c) => c.t > x.a && c.t < x.b + 100 && c.what.startsWith(key)).length; if (x.seen !== (x.outcome === "ok" ? 1 : 0)) { wrong++; detail.push(`!! ${n} ${x.what} ${x.outcome}: page saw ${x.seen}`); } }
  const ins = tr.find((t) => t.n === "ManagedProviderRuntimeActions.run");
  const marks = [...new Set(tr.flatMap((t) => [t.a, t.b]))].sort((x, y) => x - y), quiet = [];
  for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > 900) quiet.push([marks[i - 1], marks[i]]);
  const okc = acts.filter((x) => x.outcome === "ok"), ref = acts.filter((x) => /^refused/.test(x.outcome)), odd = acts.length - okc.length - ref.length + C.filter((c) => /missing|error|failed/.test(c.kind)).length;
  const p = (x) => { const v = x.ms > slow ? `**${x.ms}**` : x.ms; return x.outcome === "ok" ? v : `(${v})`; };
  rows.push(`| ${n} | ${acts.map(p).join(" ")} | ${okc.length} | ${ref.length} | ${clicks.length}${wrong ? " (!)" : ""} | ${odd} | ${rel(acts[0].a)} |`);
  for (const x of acts) { const e = { n, what: x.what, outcome: x.outcome, ms: x.ms, at: rel(x.a) }; all.push(e); if (x.ms <= slow) continue;
    const tool = tr.filter((t) => t.n === "tools/call preview_act" && t.a > x.a - 5 && t.a < x.b)[0], auth = tr.filter((t) => t.n === "McpHttpServer.authenticateRequest" && t.a > x.a - 5 && t.a < x.b).sort((p, q) => q.b - q.a - (p.b - p.a))[0];
    const spans = [...quiet, ...(auth ? [[auth.a, auth.b]] : [])].map(([a, b]) => [Math.max(a, x.a), Math.min(b, x.b)]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]); let covered = 0, upto = 0; for (const [a, b] of spans) { covered += Math.max(0, b - Math.max(a, upto)); upto = Math.max(upto, b); }
    const q = quiet.map(([a, b]) => [Math.max(a, x.a), Math.min(b, x.b)]).filter(([a, b]) => b - a > 200).map(([a, b]) => `${Math.round(a - x.a)}-${Math.round(b - x.a)}`);
    detail.push(`| ${n}, ${x.what}${x.outcome === "ok" ? "" : ", refused"}, at ${e.at} s | ${x.ms} | ${tool ? Math.round(tool.a - x.a) : "-"} | ${auth ? Math.round(auth.b - auth.a) : "-"} | ${q.join(", ") || "none"} | ${ins && ins.a < x.b && ins.b > x.a ? "running" : ins ? (ins.b < x.a ? `ended ${((x.a - ins.b) / 1000).toFixed(0)} s before` : "not begun") : "none"} | ${Math.round(x.ms - covered)} |`); }
  for (const c of C.filter((c) => c.kind === "call" && c.name !== "preview_act")) other.push({ n, name: c.name, ms: c.ms });
}
console.log("| Start | Call times, ms | Presses that went through | Refused | Clicks the page received | Errors or missing | First press, s after the server answered |\n|---|---|---|---|---|---|---|\n" + rows.join("\n"));
console.log(`\n| Call over ${slow} ms | Total ms | Before the tool call began, ms | Request authentication, ms | Stretches with nothing in the server's trace, ms into the call | Runtime install | Rest, ms |\n|---|---|---|---|---|---|---|\n` + detail.join("\n"));
const med = (v) => v.toSorted((a, b) => a - b)[v.length >> 1];
for (const b of ["main", "pr"]) { const P = all.filter((x) => x.n.startsWith(b + "-")), ok = P.filter((x) => x.outcome === "ok").map((x) => x.ms), rf = P.filter((x) => x.outcome !== "ok").map((x) => x.ms), sn = other.filter((x) => x.n.startsWith(b + "-"));
  if (!P.length) continue;
  console.log(`\n${b}: ${new Set(P.map((x) => x.n)).size} starts; ${ok.length} presses went through, median ${med(ok)}, over ${slow}: ${ok.filter((m) => m > slow).length}, highest ${Math.max(...ok)}; ${rf.length} refused, median ${med(rf) ?? "-"}, over ${slow}: ${rf.filter((m) => m > slow).length}; starts with a call over ${slow}: ${new Set(P.filter((x) => x.ms > slow).map((x) => x.n)).size}`);
  for (const k of new Set(sn.map((x) => x.name))) { const v = sn.filter((x) => x.name === k).map((x) => x.ms); console.log(`  ${k}: ${v.length} calls, median ${med(v)}, highest ${Math.max(...v)}`); } }
