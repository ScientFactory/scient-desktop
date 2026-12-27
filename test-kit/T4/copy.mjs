// Copy a line with text and a formula, paste it in another paragraph; drag selection across a formula; paste $..$ text.
import { run, open, F, fs, maximize, shot, log, wait, udiff, V } from "./lib.mjs"; import { mk } from "./cases.mjs"; const t = String.raw;
mk("copy.tex", t`\newcommand{\ratio}[2]{\frac{#1}{#2}}`, [t`Alpha $\ratio{x}{y} +  z$ omega.`, "Target one.", "Target two.", "Target three."]); const f = F("copy.tex"); let last = fs.readFileSync(f, "utf8");
const say = async (p, tag) => { await wait(p, 2300); const n = fs.readFileSync(f, "utf8"); log(tag, "|", udiff(last, n).replace(/\n/g, "   ")); last = n; };
const at = (p, s, end) => p.evaluate(([s, end]) => { const w = document.createTreeWalker(document.querySelector(".ProseMirror.scient-latex-visual-document"), 4); let n; while ((n = w.nextNode())) { const i = n.textContent.indexOf(s); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + s.length); const b = r.getBoundingClientRect(); return { x: end ? b.right - 0.5 : b.left + 0.5, y: b.top + b.height / 2 }; } } }, [s, end]);
await run({}, async ({ page }) => {
  await open(page, "T4-main", "copy.tex", 2500); await maximize(page);
  const a = await at(page, "Alpha", false), b = await at(page, "omega.", true);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2, a.y, { steps: 5 }); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up(); await wait(page, 400); await shot(page, "copy-drag");
  await page.keyboard.press("Meta+c"); await wait(page, 500); log("clipboard", JSON.stringify(await page.evaluate(() => navigator.clipboard.readText())));
  let q = await at(page, "Target one.", true); await page.mouse.click(q.x, q.y); await page.keyboard.press("Meta+v"); await say(page, "paste line");
  await page.evaluate(() => navigator.clipboard.writeText("and $\\ratio{a}{b}$ or \\(c^2\\) done")); q = await at(page, "Target two.", true); await page.mouse.click(q.x, q.y); await page.keyboard.press("Meta+v"); await say(page, "paste plain text with $..$");
  await page.keyboard.press("Meta+z"); await say(page, "undo paste");
  const c = await at(page, "Alpha", false), d = await at(page, "omega.", true); await page.mouse.click(c.x, c.y); await page.keyboard.down("Shift"); await page.mouse.click(d.x, d.y); await page.keyboard.up("Shift"); await page.keyboard.type("Z"); await say(page, "type over selection"); await page.keyboard.press("Meta+z"); await say(page, "undo"); await shot(page, "copy-end");
}, 60000);
