// What this record uses from the app's own trace, without attributes; s are after the server first answered.
import fs from "node:fs";
const out = [], rd = (f) => fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
const want = /^(ScientAgentBackgroundRuntime.tryOnce|ManagedProviderRuntimeActions.run|PreviewBrowser.install|ServerBrowser.openTab|DesktopBrowserChannel.awaitAttached|PreviewAutomationBroker.connect|PullRequestService.readWorkspaceProjects|tools\/call preview_act)$/;
for (const f of fs.readdirSync("raw").filter((f) => f.endsWith("-meta.json")).sort()) { const n = f.slice(0, -10), m = rd("raw/" + f)[0], tr = rd(`trace/${n}.ndjson`), marks = new Set();
  const r = (t) => +((t - m.serverAnswered) / 1000).toFixed(2);
  for (const t of tr) { const a = Number(t.startTimeUnixNano) / 1e6; marks.add(a); marks.add(Number(t.endTimeUnixNano) / 1e6); if (want.test(t.name) || (t.name === "McpHttpServer.authenticateRequest" && t.durationMs > 200)) out.push({ start: n, span: t.name, atS: r(a), ms: Math.round(t.durationMs) }); }
  const v = [...marks].sort((a, b) => a - b); for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > 900 && v[i - 1] > m.serverAnswered) out.push({ start: n, span: "nothing in the trace", atS: r(v[i - 1]), ms: Math.round(v[i] - v[i - 1]) });
  for (const s of rd(`trace/${n}-stalls.ndjson`)) out.push({ start: n, span: "app's own stall log", atS: r(Date.parse(s.time)), ms: s.delayMaxMs }); }
fs.writeFileSync("trace-excerpts.jsonl", out.map((x) => JSON.stringify(x)).join("\n") + "\n"); console.log(out.length, "excerpts");
