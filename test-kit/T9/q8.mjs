// Review D scenario 8: type in one formula, click the next at once, 20 times. Scenario 9: type, then switch mode at once.
import * as M from "./m.mjs"; const { t, log } = M; const n = "a_quick.tex";
const base = M.mk(n, t`\usepackage{amsmath}`, Array.from({ length: 21 }, (_, i) => `Case ${i}: formula $a+b$ end.`));
await M.run({}, async ({ page }) => { await M.start(page, n);
  const pos = []; for (let i = 0; i < 21; i++) { const b = await M.box(page, i, "b"); pos.push(b); }
  let used = 0; for (let i = 0; i < 20; i++) { if (pos[i].y > 880) break; await page.mouse.click(pos[i].x + pos[i].w * 0.7, pos[i].y + pos[i].h / 2); await page.keyboard.type("xy"); used++; }
  await M.settleD(n, 2500); const L = M.disk(n).split("\n").filter((l) => l.startsWith("Case")); log("typed in", used, "formulas; saved exactly:", L.filter((l) => l.includes("$a+bxy$")).length); L.forEach((l, i) => { if (i < used && !l.includes("$a+bxy$")) log("  differs:", l); }); log(await M.status(page)); await M.shot(page, "q8");
  await M.clickM(page, 2, "b", 300); await page.keyboard.type("q"); await page.getByRole("button", { name: "Source", exact: true }).first().click(); await M.sleep(2500); log("type, Source at once:", M.disk(n).split("\n").find((l) => l.startsWith("Case 2:")), await M.status(page));
}, 70000);
