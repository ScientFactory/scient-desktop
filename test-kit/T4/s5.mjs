// What the author sees after a refused edit: leaving the formula, writing on, Source and back, undo.
import { run, open, F, fs, shot, wait, log, setMode, fileStatus, notes, focused, udiff, clickMath, maths, V } from "./lib.mjs";
import { mk, caseIndex } from "./cases.mjs";
const t = String.raw;
const name = "refused.tex";
const base = mk(name, t`\usepackage{amsmath}`, [t`Case 0: energy $\frac{1}{2}mv^2$ in a sentence.`, "Second paragraph for prose."]);
const say = async (page, tag) => { const m = await maths(page); log(tag, "|", await fileStatus(page), JSON.stringify(await notes(page)), "| field", m[0]?.live, "| src", m[0]?.src, "|", udiff(base, fs.readFileSync(F(name), "utf8"))); await shot(page, "s5-" + tag); };
await run({}, async ({ page }) => {
  await open(page, "T4-main", name, 3500);
  await clickMath(page, 0, 0.5); await page.keyboard.press("Backspace"); await page.keyboard.type("n"); await wait(page, 2500); await say(page, "a-refused");
  await V(page).getByText("Second paragraph").click(); await page.keyboard.press("End"); await wait(page, 1500); await say(page, "b-left");
  await page.keyboard.type(" More prose."); await wait(page, 3000); await say(page, "c-prose");
  await setMode(page, "Source"); await wait(page, 1500); await say(page, "d-source");
  await setMode(page, "Visual"); await wait(page, 4000); await say(page, "e-visual-again");
  if (process.argv[2] === "undo") { await clickMath(page, 0, 0.5); for (let k = 0; k < 3; k++) { await page.keyboard.press("Meta+z"); await wait(page, 700); await say(page, "f-undo" + k); } }
}, 75000);
