import { run, open, F, fs, log, wait, focused, shot, maximize, names, V, clickMath } from "./lib.mjs";
await run({}, async ({ page }) => {
  await open(page, "T4-main", "ui.tex", 3000); await maximize(page);
  await page.getByRole("button", { name: "Show formatting tools" }).click(); await wait(page, 700);
  await V(page).getByText("New 0:").first().click(); await page.keyboard.press("End");
  const menu = async (n, tag) => { await page.getByRole("button", { name: n, exact: true }).first().click(); await wait(page, 900); log(tag, (await names(page)).split("Document |")[1]?.slice(0, 1800)); await shot(page, "ui2-" + tag); await page.keyboard.press("Escape"); await wait(page, 500); };
  await menu("Insert", "insert-text"); await menu("Math", "math-text");
  await clickMath(page, 0, 0.5); await menu("Math", "math-inline");
  await clickMath(page, 1, 0.5); await menu("Math", "math-display");
}, 60000);
