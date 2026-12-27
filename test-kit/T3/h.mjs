import { PROJECT, prep, get, visual, sel, notices, shot, report, wait } from "./lib.mjs";
import { readFileSync } from "node:fs";
export async function project(page) {
  if (await page.getByRole("button", { name: `New thread in ${PROJECT}` }).count()) return;
  await page.locator("button").filter({ hasText: /^T\d|^latex-smoke|^LS/ }).last().click();
  await page.getByPlaceholder("Search projects...").fill(PROJECT);
  await page.getByRole("option", { name: PROJECT }).first().click();
  await page.getByRole("button", { name: `New thread in ${PROJECT}` }).first().waitFor();
}
export async function ready(page) {
  const t = Date.now();
  await page.waitForFunction(() => { const e = document.querySelector(".ProseMirror.scient-latex-visual-document"); return e && !e.closest("[inert]") && e.innerText.length > 40 && e.getAttribute("contenteditable") === "true"; }, null, { timeout: 40000 });
  await page.waitForTimeout(500); return Date.now() - t;
}
/** Opens main/<file> (extension included) in the panel, from any state. */
export async function open(page, file) {
  await project(page);
  const leaf = page.locator(`[role="treeitem"][data-item-path="${file}"]`).first();
  const tree = page.locator('[role="treeitem"]').first();
  if (!(await tree.isVisible().catch(() => false))) {
    const show = page.getByRole("button", { name: "Show files" }).first(), files = page.getByRole("button", { name: "Files", exact: true });
    if (!(await show.isVisible().catch(() => false)) && !(await files.isVisible().catch(() => false))) { await page.getByRole("button", { name: "Toggle right panel" }).click(); await page.waitForTimeout(800); }
    if (await files.isVisible().catch(() => false)) await files.click(); else await show.click();
    await tree.waitFor({ timeout: 10000 });
  }
  await leaf.waitFor({ timeout: 3000 }); await leaf.click();
  await page.waitForFunction((n) => [...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === `Rename ${n}`), file.split("/").pop(), { timeout: 15000 });
  return ready(page);
}
/** Fresh copy of a pristine file, opened. */
export async function fresh(page, id, src) { prep([id], src); await page.waitForTimeout(400); return open(page, `${id}.tex`); }
/** Waits until the file on disk is stable and the header says Saved (at least minMs, at most 8 s). */
export async function saved(page, id, orig = null) {
  const t = Date.now(), first = orig ?? readFileSync(`${PRIS}/${id}.tex`, "utf8"); let last = get(id), since = t;
  while (Date.now() - t < 9000) {
    await page.waitForTimeout(150); const now = get(id); if (now !== last) { last = now; since = Date.now(); }
    const s = await page.evaluate(() => document.querySelector("[aria-label^='File status']")?.getAttribute("aria-label"));
    if (/Saved/.test(s || "") && Date.now() - since > (now !== first ? 600 : 2600)) return s;
    if (!/Saved|Saving|Unsaved/.test(s || "") && Date.now() - since > 2600) return "STATUS " + s;
  }
  return "NOT SETTLED: " + await page.evaluate(() => document.querySelector("[aria-label^='File status']")?.getAttribute("aria-label"));
}
export const note = async (page) => (await notices(page)).filter((x) => x !== "Saved").join(" / ").replace(/\n/g, " · ") || "none";
export async function cell(page, text) { const c = page.locator(".ProseMirror.scient-latex-visual-document td, .ProseMirror.scient-latex-visual-document th").filter({ hasText: new RegExp("^\\s*" + text.replace(/[.]/g, "\\.") + "\\s*$") }).first(); await c.scrollIntoViewIfNeeded(); return c.boundingBox(); }
export async function dragCells(page, a, b) { const p = await cell(page, a), q = await cell(page, b); await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2); await page.mouse.down(); await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(250); }
export async function clickCell(page, a, clicks = 1) { const p = await cell(page, a); await page.mouse.click(p.x + p.width / 2, p.y + p.height / 2, { clickCount: clicks }); await page.waitForTimeout(300); }
export async function setClip(page, items) { await page.evaluate(async (o) => { await navigator.clipboard.write([new ClipboardItem(Object.fromEntries(Object.entries(o).map(([t, v]) => [t, new Blob([v], { type: t })])))]); }, items); }
/** Client rect of a text snippet inside the Visual document (n-th match). */
export async function rect(page, text, from = 0, to = text.length, nth = 0) {
  const r = await page.evaluate(([text, from, to, nth]) => {
    const root = document.querySelector(".ProseMirror.scient-latex-visual-document"); const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n, k = 0;
    while ((n = w.nextNode())) { const i = n.data.indexOf(text); if (i < 0) continue; if (k++ < nth) continue;
      n.parentElement.scrollIntoView({ block: "center" });
      const r = document.createRange(); r.setStart(n, i + from); r.setEnd(n, i + to); const b = r.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, y: (b.top + b.bottom) / 2, x: (b.left + b.right) / 2 }; }
    return null; }, [text, from, to, nth]);
  if (!r) throw new Error("text not shown: " + text); return r;
}
/** Clicks so the caret lands just before character `off` of `text`. */
export async function caret(page, text, off = 0, opts = {}) {
  await rect(page, text); await page.waitForTimeout(150);
  const len = text.length; const r = off < len ? await rect(page, text, off, off + 1) : await rect(page, text, len - 1, len);
  await page.mouse.click(off < len ? r.l + 0.4 : r.r - 0.2, r.y, opts); await page.waitForTimeout(150);
}
export const at = (page, t, o) => page.evaluate(([t, o]) => { const r0 = document.querySelector(".ProseMirror.scient-latex-visual-document"); const w = document.createTreeWalker(r0, 4); let n; while ((n = w.nextNode())) { const i = n.data.indexOf(t); if (i < 0) continue; const r = document.createRange(); const end = o >= t.length; r.setStart(n, i + (end ? o - 1 : o)); r.setEnd(n, i + (end ? o : o + 1)); const b = r.getBoundingClientRect(); if (b.width < 1) continue; return { x: end ? b.right - 0.2 : b.left + 0.3, y: (b.top + b.bottom) / 2 }; } return null; }, [t, o]);
export async function dragSel(page, a, ao, b, bo, steps = 10) {
  await rect(page, b); await page.waitForTimeout(250); let p = await at(page, a, ao), q = await at(page, b, bo);
  if (p.y < 170 || p.y > 880) { await rect(page, a); await page.waitForTimeout(250); p = await at(page, a, ao); q = await at(page, b, bo); }
  if (p.y < 160 || p.y > 900 || q.y < 160 || q.y > 900) throw new Error("both ends are not on screen " + p.y + " " + q.y);
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(q.x, q.y, { steps }); await page.waitForTimeout(60); await page.mouse.up(); await page.waitForTimeout(250);
}
export const keys = async (page, ...ks) => { for (const k of ks) { await page.keyboard.press(k); await page.waitForTimeout(60); } };
export const type = (page, t, delay = 25) => page.keyboard.type(t, { delay });
/** The nth display equation on the page (nodes in order). */
export const eq = (page, n) => page.locator(".ProseMirror.scient-latex-visual-document > .node-latexDisplayMath").nth(n);
export async function clickEq(page, n) { const e = eq(page, n); await e.scrollIntoViewIfNeeded(); const b = await (e.locator("math-field, .katex, .ML__latex, svg, .MathJax").first().boundingBox().catch(() => null)) || await e.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(500); }
export const clip = (page) => page.evaluate(async () => { const o = {}; for (const i of await navigator.clipboard.read()) for (const t of i.types) o[t] = (await (await i.getType(t)).text()).slice(0, 600); return o; });
import { copyFileSync } from "node:fs";
import { MAIN, PRIS, R } from "./lib.mjs";
const plain = (page) => page.evaluate(() => [...(document.querySelector(".ProseMirror.scient-latex-visual-document")?.children ?? [])].filter((e) => !e.classList.contains("ProseMirror-widget")).map((e) => e.textContent).join("\n"));
/** Opens main/<doc>.tex once, then restores it from pristine on disk for each scenario; keeps the last result under results/<id>.tex. */
export async function reset(page, state, doc) {
  state.base ??= {}; page.setDefaultTimeout(6000);
  const v = page.getByRole("button", { name: "Visual", exact: true }).first(); if (await v.isVisible().catch(() => false) && (await v.getAttribute("aria-pressed")) !== "true") { await v.click(); await ready(page); }
  copyFileSync(`${PRIS}/${doc}.tex`, `${MAIN}/${doc}.tex`);
  if (state.doc !== doc || !state.base[doc]) { await page.waitForTimeout(400); await open(page, `${doc}.tex`); if (await page.getByRole("button", { name: "Maximize panel" }).count()) { await page.getByRole("button", { name: "Maximize panel" }).first().click(); await page.waitForTimeout(600); } state.doc = doc; state.base[doc] ??= await plain(page); return "opened"; }
  const t = Date.now();
  while (Date.now() - t < 5000) { await page.waitForTimeout(150); if (Date.now() - t > 600 && (await plain(page)) === state.base[doc]) return "reset " + (Date.now() - t); }
  const other = doc === "crlf" ? "macros" : "crlf"; await open(page, `${other}.tex`); await open(page, `${doc}.tex`); return "REOPENED (text differed after reset)";
}
export function keep(doc, id) { copyFileSync(`${MAIN}/${doc}.tex`, `${R}/fixtures/T3/results/${id}.tex`); }
export function change(doc, id) {
  const a = readFileSync(`${PRIS}/${doc}.tex`, "utf8"), b = get(doc); keep(doc, id);
  if (a === b) return "UNCHANGED (byte-identical)";
  let i = 0; while (i < a.length && a[i] === b[i]) i++; let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const ls = (s, p) => s.lastIndexOf("\n", p - 1) + 1, le = (s, p) => { const k = s.indexOf("\n", p); return k < 0 ? s.length : k; };
  return `\n   before ${JSON.stringify(a.slice(ls(a, i), le(a, a.length - j)).slice(0, 1200))}\n   after  ${JSON.stringify(b.slice(ls(b, i), le(b, b.length - j)).slice(0, 1200))}`;
}
export const brief = (s) => `${s.nodes.length ? "NODE[" + s.nodes.join("|") + "] " : ""}${s.gap ? "GAPCURSOR " : ""}near=${JSON.stringify(s.near)}@${s.off}${s.text ? " sel=" + JSON.stringify(s.text) : ""} in ${s.active}`;

/** Clicks a line in Source mode (its text lives in a shadow root). */
export async function srcLine(page, text) { await page.getByRole("button", { name: "Source", exact: true }).first().click(); await page.waitForTimeout(900); const box = await page.evaluate((t) => { const hit = (root) => { for (const e of root.querySelectorAll("*")) { if (e.shadowRoot) { const r = hit(e.shadowRoot); if (r) return r; } if (e.matches("[data-line],.cm-line,.line,[data-content] > div") && (e.textContent || "").includes(t)) { const b = e.getBoundingClientRect(); if (b.width) return { x: b.left, y: b.top, w: b.width, h: b.height, tag: e.tagName + JSON.stringify(e.dataset) }; } } return null; }; return hit(document); }, text); if (!box) throw new Error("no source line " + text); await page.mouse.click(box.x + 60, box.y + Math.min(10, box.h / 2)); await page.waitForTimeout(250); return box; }
export async function toVisual(page) { await page.getByRole("button", { name: "Visual", exact: true }).first().click(); await page.waitForTimeout(400); await ready(page); }
