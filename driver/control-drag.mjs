// Control without Scient: the app's own drag call (Playwright dragTo with 5 steps) on the same
// pages, in a bare Electron window. Usage: node control-drag.mjs <repo checkout> <electron app folder>
import { createRequire } from "node:module";
import path from "node:path";
const [repo, app] = process.argv.slice(2);
const { _electron } = createRequire(path.join(repo, "apps/server/package.json"))("playwright-core");
const executablePath = createRequire(path.join(repo, "apps/desktop/package.json"))("electron");
const electron = await _electron.launch({ executablePath, args: [app] });
const page = await electron.firstWindow();
const cases = [["lanes.html?mode=plain", "#card-7", "#lane-done"], ["sortable.html", "[data-key=one]", "[data-key=three]"], ["sortable.html", "[data-key=three]", "[data-key=one]"]];
for (const [name, from, to] of cases)
  for (let i = 1; i <= 3; i++) {
    await page.goto(`http://127.0.0.1:47811/${name}`);
    await page.evaluate(() => { window.seen = []; for (const type of ["dragstart", "dragenter", "dragover", "drop", "dragend"]) window.addEventListener(type, (e) => { const last = window.seen.at(-1); const text = `${type}@${e.target.dataset?.key ?? e.target.id ?? ""}`; if (last !== text) window.seen.push(text); }, true); });
    await page.locator(from).dragTo(page.locator(to), { steps: 5, timeout: 10000 });
    await page.waitForTimeout(200);
    console.log(`control ${name} ${from} -> ${to}, try ${i}: ${JSON.stringify(await page.evaluate(() => ({ page: window.log.map((e) => e.what), browserSent: window.seen })))}`);
  }
await electron.close();
