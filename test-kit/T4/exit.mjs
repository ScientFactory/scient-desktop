// Ways out of a formula: normal and with a refused edit. For each key: is the caret in the text afterwards?
import { run, open, F, fs, log, wait, focused, shot, fileStatus, notes, maximize, udiff, clickMath } from "./lib.mjs";
import { mk, caseIndex } from "./cases.mjs";
const t = String.raw; const keys = ["Escape", "Tab", "Enter", "ArrowRight", "Shift+Tab"];
const body = []; for (const f of [t`a+b`, t`\frac{1}{2}mv^2`]) for (const k of keys) body.push("Case " + body.length + ": see $" + f + "$ here.");
const base = mk("exit.tex", t`\usepackage{amsmath}`, body);
await run({}, async ({ page }) => {
  await open(page, "T4-main", "exit.tex", 2500); await maximize(page);
  for (let n = 0; n < body.length; n++) {
    const i = await caseIndex(page, n); const refused = n >= keys.length; await clickMath(page, i, 0.5, 0.5, 600);
    if (refused) { await page.keyboard.press("Backspace"); await page.keyboard.type("n"); await wait(page, 900); }
    await page.keyboard.press("End"); await wait(page, 150);
    const k = keys[n % keys.length]; let out = []; for (let r = 0; r < 3; r++) { await page.keyboard.press(k); await wait(page, 350); const q = await focused(page); out.push(q.before === undefined ? "text" : q.before + "‸" + q.after); if (q.before === undefined) break; }
    const before = fs.readFileSync(F("exit.tex"), "utf8"); await page.keyboard.type("Q"); await wait(page, 1700);
    log(n, refused ? "REFUSED" : "clean", k, out.join(" ; "), "| typed Q →", udiff(before, fs.readFileSync(F("exit.tex"), "utf8")).replace(/\n/g, "  "), "|", (await notes(page)).join().slice(0, 60)); if (n === 5) await shot(page, "exit-refused");
  }
}, 85000);
