// Side-by-side Markdown of both series, from the drivers' call files. node sidebyside.mjs <timing/raw> <second/raw>
import fs from "node:fs";
const [d1, d2] = process.argv.slice(2), slow = 1000;
const rd = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const load = (d, b) => fs.readdirSync(d).filter((f) => new RegExp(`^${b}-\\d\\d-calls`).test(f)).sort().map((f) => { const C = rd(`${d}/${f}`), e = C.find((c) => c.task === "timing"); return e && { n: f.slice(0, -12), acts: C.filter((c) => c.kind === "act"), clicks: e.clicks.length }; }).filter(Boolean);
const S = [load(d1, "main"), load(d1, "pr"), load(d2, "main"), load(d2, "pr")];
const cell = (s) => `${s.n}: ${s.acts.map((x) => { const v = x.ms > slow ? `**${x.ms}**` : x.ms; return x.outcome === "ok" ? v : `(${v})`; }).join(" ")}`;
console.log("| | First series, main `70717f682b` | First series, PR `82d8dff7cf` | Second series, main `70717f682b` | Second series, PR `ddf5b79189` |\n|---|---|---|---|---|");
for (let i = 0; i < 8; i++) console.log(`| ${i + 1} | ${S.map((s) => cell(s[i])).join(" | ")} |`);
const med = (v) => { v = v.toSorted((a, b) => a - b); return v.length ? Math.round((v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2) : "-"; };
const line = (t, f) => console.log(`| ${t} | ${S.map(f).join(" | ")} |`), A = (s) => s.flatMap((x) => x.acts), ok = (s) => A(s).filter((x) => x.outcome === "ok"), rf = (s) => A(s).filter((x) => x.outcome !== "ok");
console.log("\n| | First, main | First, PR | Second, main | Second, PR |\n|---|---|---|---|---|");
line("Valid starts", (s) => s.length); line("Presses that went through", (s) => ok(s).length); line("Clicks the page received", (s) => s.reduce((k, x) => k + x.clicks, 0));
line("Refused calls", (s) => rf(s).length); line("Other errors, or a control not found", (s) => rf(s).filter((x) => x.outcome !== "refused-not-sent").length);
line("Median press that went through, ms", (s) => med(ok(s).map((x) => x.ms))); line("Median refused call, ms", (s) => med(rf(s).map((x) => x.ms)));
line("Presses over 1 s that went through", (s) => ok(s).filter((x) => x.ms > slow).length); line("Refused calls over 1 s", (s) => rf(s).filter((x) => x.ms > slow).length);
line("Starts with any call over 1 s", (s) => s.filter((x) => x.acts.some((c) => c.ms > slow)).length); line("Highest, ms", (s) => Math.max(...A(s).map((x) => x.ms)));
