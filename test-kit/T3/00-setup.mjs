import { addProject, MAIN, prep, openApp, openFile, PROJECT, shot, limit, visual } from "./lib.mjs";
limit(150);
prep(["structure"], "structure.tex"); prep(["text"], "text.tex");
console.log(addProject(MAIN, PROJECT).slice(-200));
const { browser, page } = await openApp();
try {
  const t = Date.now(); await openFile(page, PROJECT, "structure.tex");
  await shot(page, "00-structure");
  console.log(await visual(page).evaluate((e) => [...e.children].map((c) => c.tagName + "." + c.className.slice(0, 80) + " | " + c.innerText.slice(0, 40).replace(/\n/g, "/")).join("\n")));
  console.log(await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.innerText.trim()).filter(Boolean).join(" ; ")));
  await openFile(page, PROJECT, "text.tex"); await shot(page, "00-text");
} catch (e) { console.log(e); await shot(page, "00-err"); }
await browser.close();
