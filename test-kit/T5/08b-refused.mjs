// 08-edits.mjs <paper>: ten ordinary edits, each checked against the disk
import * as L from "./lib.mjs";
const k = process.argv[2]; const [title, rel] = L.PAPERS[k]; L.restoreAll(L.PAPERS[k][2]); const D = `${L.FX}/${L.PAPERS[k][2]}`;
const { browser, page, errors } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, title, rel, 25000);
const V = ".ProseMirror.scient-latex-visual-document";
// chooses a target element and puts the caret after its first long word
async function aim(kind) {
  const h = await page.evaluateHandle(([V, kind]) => {
    const pm = document.querySelector(V);
    const ok = (e) => !e.closest(".scient-latex-visual-raw");
    const sel = { para: "p", abstract: "[data-environment=abstract] p, .scient-latex-abstract p, [class*=abstract] p, [class*=abstract] .scient-latex-inline-field-content", caption: "figcaption .scient-latex-inline-field-content, figcaption, [class*=caption] .scient-latex-inline-field-content", item: "li p", cell: "td .scient-latex-inline-field-content, td", heading: "h1, h2, h3" }[kind];
    let c = [...pm.querySelectorAll(sel)].filter((e) => ok(e) && /[A-Za-z]{4,}/.test(e.textContent));
    if (kind === "para") c = c.filter((e) => e.textContent.length > 250 && !e.closest("li,td,figcaption,[class*=abstract]"));
    return c[kind === "para" ? Math.min(4, c.length - 1) : 0] ?? null;
  }, [V, kind]);
  const el = h.asElement(); if (!el) return null;
  await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
  return page.evaluate((e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const n = w.currentNode; if (n.parentElement.closest(".katex,.scient-latex-math-preview,button,[contenteditable=false]") && !n.parentElement.closest(".scient-latex-inline-field-content")) continue; const m = /[A-Za-z]{4,}/.exec(n.data); if (m) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const b = r.getClientRects()[0]; if (b) return { x: b.left, y: b.top, w: b.width, h: b.height, word: m[0], text: e.textContent.slice(0, 40) }; } } return null; }, el);
}
const word = async (a) => { await page.mouse.dblclick(a.x + a.w / 2, a.y + a.h / 2); await page.waitForTimeout(250); };
async function step(name, act) {
  const b = L.snap(D); let note = "";
  try { note = (await act()) ?? ""; } catch (e) { note = "SCRIPT " + String(e).slice(0, 90); }
  let c = []; const t = Date.now();
  if (note !== "no target") { while (Date.now() - t < 3500) { c = L.changes(b, L.snap(D)); if (c.length) break; await page.waitForTimeout(60); } await page.waitForTimeout(500); c = L.changes(b, L.snap(D)); }
  console.log(`${k} | ${name} | ${note} | ${c.length ? c.join(" ;; ") : "NO CHANGE"} | ${(await L.fileStatus(page)).replace("File status: ", "")} | ${await L.notice(page)}`);
  await page.keyboard.press("Escape");
}
const replace = (kind) => async () => { const a = await aim(kind); if (!a) return "no target"; await word(a); await page.keyboard.type("Zword"); return a.word; };
for (const kind of ["para", "abstract", "caption", "item", "cell", "heading"]) await step("fix word: " + kind, replace(kind));
await step("add sentence", async () => { const a = await aim("para"); await page.mouse.click(a.x + 2, a.y + 4); await page.keyboard.press("End"); const at = await page.evaluate(() => { const s = getSelection(); return s.anchorNode?.textContent?.slice(Math.max(0, s.anchorOffset - 20), s.anchorOffset) + "^"; }); await page.keyboard.type(" Added sentence.", { delay: 10 }); return at; });
await step("delete words", async () => { const a = await aim("para"); await page.mouse.click(a.x + 1, a.y + 4); await page.keyboard.press("Home"); for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+Shift+ArrowRight"); const s = await page.evaluate(() => getSelection().toString()); await page.keyboard.press("Backspace"); return JSON.stringify(s); });
await step("bold", async () => { const a = await aim("para"); await word(a); await page.keyboard.press("Meta+b"); return a.word; });
await step("formula", async () => { const r = await page.evaluate((V) => { const m = [...document.querySelectorAll(V + " p .scient-latex-math-preview")].find((e) => e.getBoundingClientRect().width > 8 && !e.closest(".scient-latex-visual-raw")); if (!m) return null; m.scrollIntoView({ block: "center" }); const b = m.getBoundingClientRect(); return { x: b.right - 2, y: b.top + b.height / 2 }; }, V); if (!r) return "no target"; await page.waitForTimeout(400); await page.mouse.click(r.x, r.y); await page.waitForTimeout(500); await page.keyboard.press("End"); await page.keyboard.type("+9"); await page.waitForTimeout(400); await L.shot(page, `edit-${k}-formula`); });
await L.shot(page, `edit-${k}-after`);
if (/not reached/.test(await L.fileStatus(page))) {
  const has = () => Object.values(L.snap(D)).some((t) => /\+9/.test(t));
  await L.setMode(page, "Source"); await page.waitForTimeout(2500); console.log("AFTER in Source:", await L.fileStatus(page), "|", (await L.notice(page)).slice(0, 200), "| on disk", has()); await L.shot(page, `refused-${k}-source`);
  await L.setMode(page, "Visual").catch(() => {}); await page.waitForTimeout(3500); console.log("AFTER in Visual:", await L.fileStatus(page), "|", (await L.notice(page)).slice(0, 200), "| on disk", has()); await L.shot(page, `refused-${k}-visual`);
}
console.log("status", await L.fileStatus(page), JSON.stringify(L.errs(errors)));
await L.close(browser);
