// pair macro: edit, open k others, return, edit
import * as M from "./m.mjs"; const { log, fs, f, pris } = M; const src = fs.readFileSync(pris("macros.tex"), "utf8");
await M.run({}, async ({ page }) => { for (const k of process.argv[2].split(",").map(Number)) { const n = "pair" + k + (process.argv[3] ?? "") + ".tex"; fs.writeFileSync(pris(n), src); await M.start(page, n);
  await M.clickM(page, 1, "a", 500); await M.type(page, "7"); await M.settleD(n, 1200, 3000);
  for (let j = 0; j < k; j++) await M.clickM(page, 8 + j, 0.5, 300); await M.sleep(1200);
  const live = (await M.maths(page)).filter((m) => m.live !== null).map((m) => m.i).join(); await M.clickM(page, 1, "a", 600); const at = M.spell(await M.foc(page)); await M.key(page, "ArrowRight"); await M.type(page, "8"); await M.settleD(n, 1800, 4000); const q = await M.foc(page);
  log("k=" + k, "live after:", live, "| return", at, "| field", q.live, "caret", M.spell(q), "| disk", /pair \$(.*?)\$/.exec(M.disk(n))[1], "|", await M.status(page), JSON.stringify(await M.msgs(page))); await M.cropM(page, 1, "b1-k" + k, 260, 60); }
}, 110000);
