// Undo/redo, delete, copy and paste of formulas.
import { run, open, F, fs, maximize, shot, log, wait, clickMath, focused, udiff, V, maths, fileStatus } from "./lib.mjs";
import { mk, caseIndex } from "./cases.mjs";
const t = String.raw;
const base = mk("undo.tex", t`\usepackage{amsmath}`+"\n"+t`\newcommand{\ratio}[2]{\frac{#1}{#2}}`, [t`Case 0: formula $a+b$ in text.`, t`Case 1: formula $\ratio{x}{y}+z$ in text.`, t`Case 2: formula $c_1 +  c_2$ in text.`, t`Case 3: formula $p^2$ in text.`, "Target:"]);
const f = F("undo.tex"); let last = base;
const say = async (page, tag, ms = 1700) => { await wait(page, ms); const now = fs.readFileSync(f, "utf8"); const q = await focused(page); log(tag, "|", q.before === undefined ? "text" : q.before + "‸" + q.after, "|", await fileStatus(page), "|", udiff(last, now).replace(/\n/g, "   "), now === base ? "[= original]" : ""); last = now; };
await run({}, async ({ page }) => {
  await open(page, "T4-main", "undo.tex", 2500); await maximize(page);
  await clickMath(page, 0, 0.9); await page.keyboard.press("End"); await page.keyboard.type("+c", { delay: 60 }); await say(page, "type +c");
  await page.keyboard.press("Meta+z"); await say(page, "undo inside"); await page.keyboard.press("Meta+Shift+z"); await say(page, "redo inside");
  await page.keyboard.press("Escape"); await page.keyboard.press("Meta+z"); await say(page, "undo after leaving"); await page.keyboard.press("Meta+Shift+z"); await say(page, "redo after leaving");
  // delete a whole formula from the text after it
  const i = await caseIndex(page, 2); await clickMath(page, i, 0.8); await page.keyboard.press("End"); await page.keyboard.press("Escape"); await page.keyboard.press("Backspace"); await say(page, "Backspace after formula (1)"); await page.keyboard.press("Backspace"); await say(page, "Backspace (2)"); await page.keyboard.press("Meta+z"); await say(page, "undo delete"); await page.keyboard.press("Meta+z"); await say(page, "undo again");
  // select all in a formula, copy, paste as new content
  await clickMath(page, 1, 0.5); await page.keyboard.press("Meta+a"); await page.keyboard.press("Meta+c"); await wait(page, 400);
  log("clipboard text:", JSON.stringify(await page.evaluate(() => navigator.clipboard.readText().catch((e) => String(e)))));
  await page.keyboard.press("Escape"); await V(page).getByText("Target:").click(); await page.keyboard.press("End"); await page.keyboard.type(" "); await page.keyboard.press("Meta+v"); await say(page, "paste of formula content in text", 2500);
  // select across text and formula, copy, paste
  await V(page).getByText("Case 0:").click(); await page.keyboard.press("Home"); await page.keyboard.press("Shift+End"); await wait(page, 300); await shot(page, "undo-select"); await page.keyboard.press("Meta+c"); await wait(page, 400);
  await V(page).getByText("Target:").click(); await page.keyboard.press("End"); await page.keyboard.type(" "); await page.keyboard.press("Meta+v"); await say(page, "paste line with formula", 2500); await shot(page, "undo-end");
}, 85000);
