import * as M from "./m.mjs"; const { log, t } = M;
await M.run({}, async ({ page }) => { await M.start(page, "macros.tex"); await M.shot(page, "a1");
 const ms = await M.maths(page); log(JSON.stringify(ms.map((m) => [m.i, m.kind, m.src, m.live])));
 await M.clickM(page, 1, "a"); log(M.spell(await M.foc(page))); await M.type(page, "7"); await M.settleD("macros.tex"); log(M.ud(M.disk("macros.tex"), M.X?.pris ?? "") .slice(0, 0), M.dn("macros.tex")); await M.shot(page, "a1b");
}, 90000);
