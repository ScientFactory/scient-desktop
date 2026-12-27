// Explores the toolbar for math.
import { run, open, F, fs, log, wait, focused, shot, maximize, names, V, clickMath } from "./lib.mjs";
import { mk } from "./cases.mjs";
mk("ui.tex", "\\usepackage{amsmath,amssymb}", ["New 0: some words here.", "Case 1: inline $x+1$ here.", "\\begin{equation}\\label{eq:q}\na=b\n\\end{equation}", "After the equation."]);
await run({}, async ({ page }) => {
  await open(page, "T4-main", "ui.tex", 3000); await maximize(page);
  await V(page).getByText("New 0:").first().click(); await page.keyboard.press("End");
  await page.getByRole("button", { name: "Show formatting tools" }).click(); await wait(page, 900); log("TOOLS", (await names(page)).split("Fit width")[1]); await shot(page, "ui-tools");
  await clickMath(page, 0, 0.5); await wait(page, 700); log("INLINE", (await names(page)).split("Fit width")[1]); await shot(page, "ui-inline");
  await clickMath(page, 1, 0.5); await wait(page, 700); log("DISPLAY", (await names(page)).split("Fit width")[1]); await shot(page, "ui-display");
}, 60000);
