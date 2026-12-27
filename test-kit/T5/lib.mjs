import * as kit from "../kit.mjs";
import { readFileSync, writeFileSync, copyFileSync, appendFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { readdirSync, statSync } from "node:fs";
export * from "../kit.mjs";
export const R = "/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225";
export const FX = `${R}/fixtures/T5`;
export const SHOTS = `${R}/test-record/shots/T5`;
export const PAPERS = {
  atlas: ["T5-1207.7214", "TheATLASJulyPaper.tex", "1207.7214"],
  adam: ["T5-1412.6980", "arxiv.tex", "1412.6980"],
  attention: ["T5-1706.03762", "ms.tex", "1706.03762"],
  umap: ["T5-1802.03426", "main.tex", "1802.03426"],
  vit: ["T5-2010.11929", "main.tex", "2010.11929"],
  gpt4: ["T5-2303.08774", "main.tex", "2303.08774"],
  math: ["T5-math_0211159", "main.tex", "math_0211159"],
};
export const paperPath = (k) => `${FX}/${PAPERS[k][2]}/${PAPERS[k][1]}`;
export const pristine = (k) => `${FX}/_pristine/${PAPERS[k][2]}/${PAPERS[k][1]}`;
export const restore = (k) => copyFileSync(pristine(k), paperPath(k));
export const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16);
export const load = () => loadavg()[0].toFixed(1);
export const log = (...a) => console.log(...a);
export const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 60000 }).catch((e) => log("shot failed", name, String(e).slice(0, 80)));
export const errs = (errors) => [...new Set(errors.filter((e) => !/WebSocket|favicon/.test(e)))].slice(0, 8);
/** Opens the project's Files list without opening a file. */
export async function pick(page, title) {
  await page.locator('button[aria-label^="New thread in "]').first().waitFor({ state: "attached", timeout: 25000 });
  if (await page.getByRole("button", { name: `New thread in ${title}` }).first().isVisible().catch(() => false)) return;
  const nm = await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "").find((a) => a.startsWith("New thread in "))?.slice(14));
  await page.locator(`span[aria-label="${nm}"]`).filter({ visible: true }).last().click();
  await page.getByRole("option").filter({ hasText: title }).first().click();
  await page.waitForTimeout(800);
}
export async function toFiles(page, title) {
  page.setDefaultTimeout(12000);
  await pick(page, title);
  await page.getByRole("button", { name: `New thread in ${title}` }).first().click();
  await page.waitForTimeout(1500);
  const back = page.getByRole("button", { name: "Show files" }).first();
  if (await back.isVisible().catch(() => false)) { await back.click(); await page.waitForTimeout(800); }
  const files = page.getByRole("button", { name: "Files", exact: true });
  const tree = page.locator('[role="treeitem"]').first();
  const shown = async () => (await files.isVisible().catch(() => false)) || (await tree.isVisible().catch(() => false));
  if (!(await shown())) { await page.getByRole("button", { name: "Toggle right panel" }).click(); await page.waitForTimeout(1500); }
  if (!(await tree.isVisible().catch(() => false))) await files.click();
  await tree.waitFor({ timeout: 20000 });
}
/** Installs an in-page watcher that timestamps the opening milestones from now on. */
export const watch = (page) => page.evaluate(() => {
  const t0 = performance.now();
  const w = (window.__w = { t0, ev: {}, states: [], longtasks: [] });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.longtasks.push([Math.round(e.startTime - t0), Math.round(e.duration)]); }).observe({ type: "longtask" }); } catch {}
  const mark = (k) => { if (w.ev[k] === undefined) w.ev[k] = +((performance.now() - t0) / 1000).toFixed(2); };
  let last = "", lastChange = 0, prevH = 0;
  const tick = () => {
    if (w.stop) return;
    const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
    const cover = document.querySelector("[data-latex-staging]");
    const raw = document.querySelector(".cm-content");
    if (raw) mark("sourceShown");
    if (pm) mark("editorMounted");
    if (cover) mark("coverShown");
    if (pm && !pm.hasAttribute("data-latex-loading")) mark("blocksLoaded");
    if (pm && !cover && pm.textContent.trim().length > 0) mark("readable");
    const prep = [...document.querySelectorAll(".scient-latex-opening-stack > *")].find((e) => !e.matches(".scient-latex-visual-workspace"));
    const s = JSON.stringify({ prep: prep?.innerText?.replace(/\s+/g, " ").slice(0, 120), cover: !!cover, loading: !!pm?.hasAttribute("data-latex-loading") });
    if (s !== last) { w.states.push([+((performance.now() - t0) / 1000).toFixed(2), s]); last = s; }
    if (pm && !cover) {
      const pend = pm.querySelectorAll('[data-latex-preview-state="pending"]').length;
      const h = pm.scrollHeight;
      if (pend || h !== prevH) { lastChange = performance.now(); w.ev.settled = undefined; prevH = h; }
      else if (performance.now() - lastChange > 3000 && w.ev.settled === undefined) w.ev.settled = +((lastChange - t0) / 1000).toFixed(2);
    }
    requestAnimationFrame(tick);
  };
  tick();
});
export const marks = (page) => page.evaluate(() => ({ ev: window.__w.ev, states: window.__w.states, blockedMs: window.__w.longtasks.reduce((a, b) => a + b[1], 0), longest: Math.max(0, ...window.__w.longtasks.map((x) => x[1])) }));
/** Click a file in the open tree without waiting. Expands folders. */
export async function clickLeaf(page, rel) {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    const item = page.locator(`[role="treeitem"][data-item-path="${dir}"], [role="treeitem"][data-item-path="${dir}/"]`).first();
    await item.waitFor({ timeout: 15000 });
    if ((await item.getAttribute("aria-expanded")) !== "true") await item.click();
    await page.waitForTimeout(400);
  }
  const leaf = page.locator(`[role="treeitem"][data-item-path="${rel}"]`).first();
  await leaf.waitFor({ timeout: 20000 });
  await leaf.scrollIntoViewIfNeeded();
  await watch(page);
  await leaf.click();
}
export async function waitReady(page, ms = 120000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const r = await page.evaluate(() => window.__w?.ev.readable).catch(() => undefined);
    if (r !== undefined) return r;
    await page.waitForTimeout(100);
  }
  return null;
}
/** Full open: Files list, click, wait until the Visual page is readable. */
export async function open(page, title, rel, ms = 120000) {
  await toFiles(page, title);
  await clickLeaf(page, rel);
  return waitReady(page, ms);
}
export async function waitSaved(page, path, before, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (readFileSync(path, "utf8") !== before) break; await page.waitForTimeout(50); }
  return readFileSync(path, "utf8");
}
/** Closes the window; reports when the page keeps the browser from closing. */
export async function close(browser) {
  const t = Date.now();
  const r = await Promise.race([browser.close().then(() => "ok"), new Promise((r) => setTimeout(() => r("HUNG"), 8000))]);
  log("  close", r, Date.now() - t, "ms");
  process.exit(0);
}
export const para = (page) => page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  for (const p of pm.querySelectorAll("p")) {
    const r = p.getBoundingClientRect();
    if (p.textContent.length > 150 && r.top > 180 && r.top < innerHeight - 60 && r.width > 100 && !p.closest('[contenteditable="false"]')) return { x: r.left + 60, y: r.top + 8, t: p.textContent.slice(0, 40) };
  }
  return null;
});

/** All text sources of a project folder, by relative path. */
export function snap(dir, rel = "") {
  const out = {};
  for (const n of readdirSync(dir + "/" + rel)) { const r = rel ? rel + "/" + n : n; if (n.startsWith(".")) continue; if (statSync(dir + "/" + r).isDirectory()) Object.assign(out, snap(dir, r)); else if (/\.(tex|bib|bbl|sty)$/.test(n)) out[r] = readFileSync(dir + "/" + r, "utf8"); }
  return out;
}
/** Smallest single differing span per changed file. */
export function changes(a, b) {
  const out = [];
  for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) { const x = a[f] ?? "", y = b[f] ?? ""; if (x === y) continue;
    let i = 0; while (i < x.length && x[i] === y[i]) i++; let j = 0; while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
    out.push(`${f}: …${JSON.stringify(x.slice(Math.max(0, i - 18), i)).slice(1, -1)}[${JSON.stringify(x.slice(i, x.length - j)).slice(1, -1).slice(0, 130)} -> ${JSON.stringify(y.slice(i, y.length - j)).slice(1, -1).slice(0, 130)}]`); }
  return out;
}
export const notice = (page) => page.evaluate(() => [...document.querySelectorAll("div,p,span,[role=status],[role=alert]")].filter((e) => e.children.length === 0 && e.getBoundingClientRect().width > 0).map((e) => e.textContent.trim()).filter((t) => /unavailable in Visual|could not|not reached|cannot|can't|Edit this part|conflict|failed/i.test(t) && t.length < 200).filter((t, i, a) => a.indexOf(t) === i).slice(0, 3).join(" / "));
export function restoreAll(d) { for (const [r, t] of Object.entries(snap(`${FX}/_pristine/${d}`))) if (!existsSync(`${FX}/${d}/${r}`) || readFileSync(`${FX}/${d}/${r}`, "utf8") !== t) copyFileSync(`${FX}/_pristine/${d}/${r}`, `${FX}/${d}/${r}`); }
