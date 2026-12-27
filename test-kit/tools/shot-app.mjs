// Screenshot of the test app's first screen, for diagnosing. Usage: node shot-app.mjs out.png
import { openApp } from "../kit.mjs";
const { browser, page, errors } = await openApp();
try { await page.waitForTimeout(6000); await page.screenshot({ path: process.argv[2] });
  console.log(page.url().replace(/token=[^&]+/, "token=…"), JSON.stringify(errors.slice(0, 4)));
  console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "").filter((l) => l.startsWith("New thread in")))));
} finally { await browser.close(); }
