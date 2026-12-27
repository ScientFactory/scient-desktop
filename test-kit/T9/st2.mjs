import * as M from "./m.mjs"; const { log, t, sleep } = M; const v = process.argv[2], n = "stal" + v + ".tex";
const base = M.mk(n, t`\usepackage{amsmath}`, [t`Case 0: formula $a+b$ in text.`, "Case 1: display\n" + t`\begin{align}` + "\n" + t`  x &= y + 1 \label{a}\\[2pt]` + "\n" + t`  z &= w % keep` + "\n" + t`\end{align}`, "End words."]);
await M.run({}, async ({ page }) => { await M.start(page, n); await M.sample(page); const t0 = Date.now(); let last = base; const iv = setInterval(() => { const c = M.disk(n); if (c !== last) { log("  disk change:", M.ud(last, c).replace(/\n/g, "  ")); last = c; } }, 50);
 const k = async (tag, fn, ms) => { log(tag); await fn(); await sleep(ms); };
 for (let r = 0; r < 4; r++) { await k("type k", async () => { await M.clickM(page, 1, "y"); await M.type(page, "k"); }, 1200); await k("undo", () => M.key(page, "Meta+z"), v === "A" ? 1200 : 300); await k("undo", () => M.key(page, "Meta+z"), 1200); await k("redo x2", () => M.key(page, "Meta+Shift+z", 2, 150), 1200); await k("undo x4", () => M.key(page, "Meta+z", 4, 150), 1200); log((await M.status(page)).slice(13), M.disk(n) === base); }
 const s = Date.now(); while (Date.now() - s < 15000 && !(await M.status(page)).includes("Saved")) await sleep(100); log("Saved again after", Date.now() - s); clearInterval(iv); log(JSON.stringify(await M.samples(page)));
}, 70000);
