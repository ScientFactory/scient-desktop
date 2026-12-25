// When each project (git) lookup ran, and which install steps were running then.
import fs from "node:fs";
for (const n of process.argv.slice(2)) {
  const rd = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const T = rd(`trace/${n}.ndjson`), up = rd(`raw/${n}-server.jsonl`)[0].t, A = (t) => (Number(t.startTimeUnixNano) / 1e6 - up) / 1000, Z = (t) => (Number(t.endTimeUnixNano) / 1e6 - up) / 1000;
  const inv = T.filter((t) => /runScientAgentHostCommand|^checkOmpProviderStatus|ScientAgentPluginInventory.list$/.test(t.name) && t.durationMs > 3000);
  const lo = Math.min(...inv.map(A)), hi = Math.max(...inv.map(Z));
  console.log(n, `new program being queried +${lo.toFixed(1)}..+${hi.toFixed(1)} |`, T.filter((t) => t.name === "PullRequestService.readWorkspaceProjects").map((t) => `lookup +${A(t).toFixed(1)} ${Math.round(t.durationMs)} ms${A(t) > lo && A(t) < hi ? " (during)" : ""}`).join("; "));
}
