// full story of the pair blocker: header, messages, Source and back, reload, undo
import * as M from "./m.mjs"; const { log, fs, f, pris } = M; const n = "story.tex"; fs.writeFileSync(pris(n), fs.readFileSync(pris("macros.tex")));
const src = () => /pair \$(.*?)\$/.exec(M.disk(n))[1];
await M.run({}, async ({ page }) => { await M.start(page, n); await M.clickM(page, 1, "a", 500); await M.type(page, "7"); await M.settleD(n, 1200, 3000);
 for (let j = 0; j < 9; j++) await M.clickM(page, 8 + j, 0.5, 250); await M.sleep(900);
 await M.clickM(page, 1, "a", 600); await M.sample(page); await M.type(page, "899"); await M.sleep(3000); log("while behind: disk", src(), "|", await M.status(page), JSON.stringify(await M.msgs(page)), "status samples", JSON.stringify(await M.samples(page))); await M.shot(page, "b3-behind");
 await M.key(page, "Escape"); await M.sleep(700); await M.cropM(page, 1, "b3-left", 260, 60); await M.click(page, "Kinetic"); await M.type(page, "Q"); await M.settleD(n); log("prose typed: disk", src(), M.disk(n).includes("KineticQ"), "| shown", JSON.stringify((await M.maths(page))[1])); await M.cropM(page, 1, "b3-prose", 260, 60);
 if (process.argv[2] === "source") { await M.mode(page, "Source"); log("Source says", /pair \$(.*?)\$/.exec(await M.stext(page))?.[1]); await M.shot(page, "b3-source"); await M.mode(page, "Visual"); await M.sleep(1500); log("back in Visual", JSON.stringify((await M.maths(page))[1])); await M.cropM(page, 1, "b3-back", 260, 60); }
 else { await M.key(page, "Meta+z"); await M.settleD(n, 1200); log("undo 1 disk", src(), M.disk(n).includes("KineticQ")); await M.key(page, "Meta+z"); await M.settleD(n, 1200); log("undo 2 disk", src(), M.dn(n).slice(0, 200), "shown", JSON.stringify((await M.maths(page))[1])); await M.cropM(page, 1, "b3-undo2", 260, 60); await M.key(page, "Meta+Shift+z", 2, 300); await M.settleD(n, 1200); log("redo x2 disk", src()); }
 await page.reload(); await M.sleep(6000); log("after reload", JSON.stringify((await M.maths(page).catch(() => []))[1]), JSON.stringify(await M.msgs(page)), JSON.stringify(await M.rec(page))); await M.shot(page, "b3-reload");
}, 90000);
