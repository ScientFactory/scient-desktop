import * as L from "./lib.mjs";
const { browser, page } = await L.openApp();
await L.open(page, "T5-synth", "structure.tex", 15000);
const names = () => page.evaluate(() => [...document.querySelectorAll("button,[role=tab]")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.left > 950; }).map((b) => (b.getAttribute("aria-label") || b.innerText.trim() || b.title).slice(0, 50)).join(" | "));
console.log(await names());
await L.shot(page, "structure-visual-1");
const plus = page.getByRole("button", { name: /new tab|add tab|open.*tab/i }).first();
if (await plus.isVisible().catch(() => false)) { await plus.click(); await page.waitForTimeout(800); console.log("AFTER +", await names()); await L.shot(page, "dbg-plus"); }
await L.close(browser);
