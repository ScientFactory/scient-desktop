import * as L from "./lib.mjs";
const [title, rel] = L.PAPERS.gpt4;
const { browser, page } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, title, rel, 25000);
console.log(JSON.stringify(await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  let e = [...pm.children].find((x) => x.textContent.startsWith("References["));
  const path = []; const z = 1;
  while (e) { const kids = [...e.children]; path.push({ tag: e.tagName, cls: String(e.className).slice(0, 80), h: e.offsetHeight, kids: kids.length, st: (e.getAttribute("style") ?? "").slice(0, 120), disp: getComputedStyle(e).display, mt: getComputedStyle(e).marginTop, w: e.offsetWidth });
    if (path.length > 12) break; const t = kids.sort((a, b) => b.offsetHeight - a.offsetHeight)[0]; if (!t || !t.offsetHeight) break; e = t; }
  const last = [...pm.children].find((x) => x.textContent.startsWith("References["));
  const it = [...last.querySelectorAll("li,p,div,span")].filter((x) => x.offsetHeight > 0 && /Brown, Mann|Hoffmann|Chowdhery/.test(x.textContent) && x.children.length < 8).slice(0, 4).map((x) => ({ tag: x.tagName, c: String(x.className).slice(0, 60), h: x.offsetHeight, w: x.offsetWidth, t: x.textContent.slice(0, 90) }));
  return { path, it };
}), null, 1));
const box = page.locator('input[aria-label*="age"]').first();
for (const p of ["26", "27", "60"]) { await box.fill(p); await box.press("Enter"); await page.waitForTimeout(900); await L.shot(page, `gpt4-refs-p${p}`); }
await L.close(browser);
