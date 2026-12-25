// Every tool request that waited over 200 ms in authentication, per start (from the server's own trace).
import fs from "node:fs";
for (const f of fs.readdirSync("trace").filter((f) => /^(warm|pr|main).*\d\.ndjson$|warm-main/.test(f) && !/stalls/.test(f)).sort()) {
  const T = fs.readFileSync("trace/" + f, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const A = T.filter((t) => t.name === "McpHttpServer.authenticateRequest"), W = A.filter((t) => t.durationMs > 200);
  const G = T.filter((t) => t.name === "PullRequestService.readWorkspaceProjects").map((t) => Math.round(t.durationMs));
  console.log(f.replace(".ndjson", ""), `${A.length} requests; waited: ${W.map((t) => Math.round(t.durationMs)).join(", ") || "none"}; project lookups took ms: ${G.join(", ")}`);
}
