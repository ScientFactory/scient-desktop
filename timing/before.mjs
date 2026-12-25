// For each call: ms between sending it and the handler starting. With a trace: spans over 200 ms (and silent stretches) in that wait.
import fs from "node:fs";
const min = +(process.argv[2] ?? 200);
const rd = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
for (const f of fs.readdirSync("raw").filter((f) => f.endsWith("-calls.jsonl")).sort()) {
  const n = f.slice(0, -12), acts = rd("raw/" + f).filter((c) => c.kind === "act"); if (!acts.length) continue;
  const S = rd(`raw/${n}-server.jsonl`), up = S[0].t, H = S.filter((l) => l.span === "handler.act"), T = fs.existsSync(`trace/${n}.ndjson`) ? rd(`trace/${n}.ndjson`) : [];
  const waits = acts.map((x) => { const b = Date.parse(x.at), a = b - x.ms, h = H.find((l) => l.t <= b + 30 && l.t > a); return h ? Math.round(h.t - h.ms - a) : null; });
  console.log(n, "before handler ms:", waits.join(" "));
  acts.forEach((x, i) => { if (waits[i] > min) { const a = Date.parse(x.at) - x.ms, e = a + waits[i];
    console.log(`  ${x.what} total ${x.ms} at +${((a - up) / 1000).toFixed(1)} s; stalls: ${S.filter((l) => l.span === "event-loop.gap" && l.t > a && l.t - l.ms < e).map((l) => `${Math.round(l.t - l.ms - a)}..${Math.round(l.t - a)}`)}`);
    for (const t of T) { const s = Number(t.startTimeUnixNano) / 1e6 - a, z = Number(t.endTimeUnixNano) / 1e6 - a; if (s < waits[i] && z > 0 && t.durationMs > 100 && t.durationMs < 60000) console.log("    ", Math.round(s), Math.round(z), t.name); } } });
}
