// share of each paper's text that the author can edit in Visual
import * as L from "./lib.mjs";
const { browser, page } = await L.openApp();
for (const k of process.argv.slice(2)) {
  const [title, rel] = L.PAPERS[k];
  await L.open(page, title, rel, 25000);
  console.log(k, JSON.stringify(await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
    const len = (e) => e.textContent.replace(/\s+/g, " ").length;
    const raw = [...pm.querySelectorAll(".scient-latex-visual-raw")]; const kinds = {};
    let ed = 0, lock = 0; const w = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const n = w.currentNode, p = n.parentElement; const l = n.length; if (p.closest(".katex,.scient-latex-math-preview,style")) continue; let e = p; while (e && e.contentEditable === "inherit" && e !== pm) e = e.parentElement; const isEd = e && e.contentEditable !== "false" && !p.closest(".scient-latex-visual-raw"); if (isEd) ed += l; else lock += l; }
    for (const c of pm.children) { const m = /node-(\w+)/.exec(c.className)?.[1] ?? c.tagName; kinds[m] = (kinds[m] ?? 0) + 1; }
    return { editableChars: ed, lockedChars: lock, share: +(ed / (ed + lock)).toFixed(2), rawBlocks: raw.length, rawChars: raw.reduce((a, e) => a + len(e), 0), kinds };
  })));
}
await L.close(browser);
