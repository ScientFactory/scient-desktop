// Exact command names: which ones does the completion menu turn into another command?
import { run, open, fs, F, log, wait, shot, maximize, focused, V } from "./lib.mjs";
import { mk } from "./cases.mjs";
mk("comp.tex", "\\usepackage{amsmath,amssymb}", ["New 0:"]);
const list = "to le ge in ni ne eq pi psi phi eta mu nu xi chi tau rho sum prod int sup inf min max lim log ln exp sin cos det dim ker deg cup cap sub subset sup supset neg not mid cdot dots ldots times div pm mp ll gg sim leq geq neq hat bar vec dot tilde partial nabla infty forall exists emptyset wedge vee oplus otimes ast star circ bullet approx equiv propto perp parallel Re Im hbar ell".split(" ");
await run({}, async ({ page }) => {
  await open(page, "T4-main", "comp.tex", 2000); await maximize(page);
  await V(page).getByText("New 0:").first().click(); await page.keyboard.press("End"); await page.keyboard.type(" "); await page.keyboard.press("Alt+="); await wait(page, 700);
  await page.keyboard.type("\\to", { delay: 60 }); await wait(page, 500); await shot(page, "comp-to");
  log("menu for \\to:", await page.evaluate(() => [...document.querySelectorAll(".scient-latex-command-completion [role=option]")].map((e) => e.textContent + (e.getAttribute("aria-selected") === "true" ? "*" : "")).join(" ")));
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  const wrong = [], right = [];
  for (const c of list) {
    await page.evaluate(() => { const m = document.querySelector("math-field"); m.focus(); m.executeCommand(["switchMode", "math"]); m.setValue("", { silenceNotifications: true }); });
    await page.keyboard.type("\\" + c, { delay: 12 }); await wait(page, 60);
    const m = await page.evaluate(() => [...document.querySelectorAll(".scient-latex-command-completion")].filter((x) => !x.hidden).flatMap((x) => [...x.querySelectorAll("[role=option]")].map((e) => e.textContent)));
    await page.keyboard.press("Space"); await wait(page, 60);
    const v = await page.evaluate(() => document.querySelector("math-field").getValue("latex-without-placeholders"));
    (v.trim() === "\\" + c ? right : wrong).push(c + "→" + v.trim() + " [first: " + m.slice(0, 3).join(",") + "]");
  }
  log("same", right.length, "different", wrong.length + "\n" + wrong.join("\n"));
}, 80000);
