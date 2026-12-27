import * as L from "./lib.mjs";
const { browser, page, errors } = await L.openApp();
await L.shot(page, "dbg-home");
console.log(page.url().replace(/[?#].*/, ""), await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.innerText.trim()).filter(Boolean).slice(0, 90).join(" | ")));
console.log(L.errs(errors));
await browser.close();
