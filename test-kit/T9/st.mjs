// save delay: ten separate one-character edits in different formulas; time until on disk
import * as M from "./m.mjs"; const { log, t, sleep } = M; const n = "stall" + (process.argv[2] ?? "") + ".tex";
M.mk(n, t`\usepackage{amsmath}`, [...Array.from({ length: 6 }, (_, i) => `Case ${i}: formula $a_${i}+b$ in text.`), "Case 6: display\n" + t`\[ x+y \]`, "End words."]);
await M.run({}, async ({ page }) => { await M.start(page, n); const out = [];
 page.on("response", async (r) => { if (/latex|file|write/i.test(r.url())) out.push(r.url().slice(-60) + r.status()); });
 for (let r = 0; r < 9; r++) { const i = r % 6; const before = M.disk(n); await M.clickM(page, i, "b", 400); await M.type(page, "+" + r); const s = Date.now(); let w = -1; while (Date.now() - s < 25000) { if (M.disk(n) !== before && M.disk(n).includes("+" + r)) { w = Date.now() - s; break; } await sleep(50); } log(r, "edit", i, "on disk after", w, "ms |", (await M.status(page)).slice(13)); if (w > 4000 || w < 0) await M.shot(page, "st-" + r); }
 log(JSON.stringify(out.slice(0, 10)));
}, 80000);
