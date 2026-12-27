import * as kit from "../kit.mjs";
import fs from "node:fs";
export * from "../kit.mjs";
export { fs };
export const BASE = "/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225";
export const FX = BASE + "/fixtures/T9/";
export const SH = BASE + "/test-record/shots/T9/";
export const PROJ = process.env.T9P || "main";
export const f = (n) => FX + PROJ + "/" + n;
export const pris = (n) => FX + "pristine/" + n;
export const reset = (...names) => { for (const n of names) { try { fs.chmodSync(f(n), 0o644); } catch {} fs.copyFileSync(pris(n), f(n)); } };
export const resetMulti = () => { fs.cpSync(FX + "pristine/multi", FX + "multi", { recursive: true, force: true }); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
export const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", ...a);
export async function up(ms = 45000) { const s = Date.now(); while (Date.now() - s < ms) { try { const r = JSON.parse(fs.readFileSync(kit.WT + "/.scient-next/scient-next-dev/server-runtime.json", "utf8")); process.kill(r.pid, 0); await fetch("http://127.0.0.1:" + r.port + "/", { signal: AbortSignal.timeout(3000) }); await fetch("http://127.0.0.1:6090/", { signal: AbortSignal.timeout(3000) }); return true; } catch {} await sleep(2000); } return false; }
export async function run(opts, fn, limit = 240000) {
  if (!(await up())) { log("APP NOT UP"); process.exit(3); }
  const app = await fastApp(opts);
  const timer = setTimeout(async () => { log("TIME LIMIT"); await app.browser.close().catch(() => {}); process.exit(2); }, limit);
  try { await fn(app); } catch (e) { log("SCRIPT ERROR", String(e).slice(0, 800)); await shot(app.page, "error-" + process.argv[1].split("/").pop()).catch(() => {}); }
  finally { clearTimeout(timer); const er = app.errors.filter((e) => !e.includes("WebSocket")); if (er.length) log("errors", er.length, JSON.stringify([...new Set(er)].slice(0, 5)).slice(0, 900)); await app.browser.close().catch(() => {}); }
}
export const shot = (page, n) => page.screenshot({ path: SH + n + ".png" });
export const status = (page) => kit.fileStatus(page);
// visible notices in the panel: any text matching save/conflict/recovery words
export const notices = (page) => page.evaluate(() => {
  const out = new Set();
  for (const e of document.querySelectorAll("summary,[role=alert],[role=status],button,p,span,div,strong")) {
    const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const r = e.getBoundingClientRect();
    if (own && r.width > 0 && r.height > 0 && own.length < 300 && /changed on disk|compare|unsaved|could ?n.t|could not|failed|retry|recover|earlier|previous draft|not saved|saving|discard|use disk|keep|conflict|unavailable|too large|deleted|missing|moved|permission|read-only|review/i.test(own) && !e.closest("diffs-container,.ProseMirror")) out.add(own);
  }
  return [...out];
});
export const clickEnd = async (page, text) => { await page.locator(".ProseMirror.scient-latex-visual-document").getByText(text, { exact: false }).first().click(); await page.keyboard.press("End"); };
export const cm = (page) => page.locator("diffs-container [contenteditable=true]").first();
export const cmEnd = async (page, text) => { await page.locator("diffs-container [data-line]").filter({ hasText: text }).first().click(); await page.keyboard.press("End"); };
export const vtext = (page) => page.evaluate(() => document.querySelector(".ProseMirror.scient-latex-visual-document")?.innerText ?? null);
export const stext = (page) => page.evaluate(() => { for (const h of document.querySelectorAll("diffs-container")) { const c = h.shadowRoot?.querySelector("[data-line]") ? h.shadowRoot : null; if (c) return [...c.querySelectorAll("[data-line]")].map((l) => l.textContent.replace(/\n$/, "")).join("\n"); } return ""; });
export const vstate = (page) => page.evaluate(() => { const e = document.querySelector(".ProseMirror.scient-latex-visual-document"); return e ? { editable: e.getAttribute("contenteditable"), inert: !!e.closest("[inert]") } : null; });
export const buttons = (page) => page.evaluate(() => [...document.querySelectorAll("button,summary")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.left > 600; }).map((b) => (b.getAttribute("aria-label") || b.textContent.trim()).slice(0, 60)));
export const state = async (page, tag) => log(tag, "|", await status(page), "|", JSON.stringify(await notices(page)));
export const d = (n, base = pris(n)) => JSON.stringify(kit.lineDiff(kit.disk(base), kit.disk(f(n))), null, 0);
// The sidebar hides projects without threads, so choose the project in the composer's picker first.
export async function pick(page, title) {
  if (await page.getByRole("button", { name: `New thread in ${title}` }).first().isVisible().catch(() => false)) return;
  const nm = await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "").find((a) => a.startsWith("New thread in "))?.slice(14));
  await page.locator(`span[aria-label="${nm}"]`).filter({ visible: true }).last().click();
  await page.getByPlaceholder("Search projects...").fill(title); await sleep(300);
  await page.getByRole("option").filter({ hasText: title }).first().click();
  await sleep(800);
}
export async function open(page, title, rel, mode) {
  page.setDefaultTimeout(8000);
  await pick(page, title);
  await kit.openFile(page, title, rel, { settleMs: 1500 });
  if (mode) { await page.getByRole("button", { name: mode, exact: true }).first().click(); }
  await ready(page, mode);
}
export async function ready(page, mode) {
  if (mode === "Visual") { for (let i = 0; i < 24; i++) { const s = await vstate(page); if (s && s.editable === "true" && !s.inert) break; await sleep(250); } }
  await sleep(700);
}
export const mode = async (page, m) => { await page.getByRole("button", { name: m, exact: true }).first().click(); await ready(page, m); };
export const outside = (n, from, to) => fs.writeFileSync(f(n), kit.disk(f(n)).replace(from, to));
export async function until(fn, ms = 6000) { const s = Date.now(); while (Date.now() - s < ms) { if (await fn()) return Date.now() - s; await sleep(100); } return -1; }
export const saved = (page, ms = 6000) => until(async () => (await status(page)) === "File status: Saved", ms);
export const active = (page) => page.evaluate(() => { let a = document.activeElement; const p = []; while (a) { p.push(a.tagName + "." + String(a.className).slice(0, 40) + "[" + (a.getAttribute("aria-label") || a.getAttribute("role") || "") + "]"); a = a.shadowRoot?.activeElement; } return p.join(" > "); });
export const composer = (page) => page.evaluate(() => document.querySelector(".composer-tiptap")?.innerText.trim());
export async function another(page, rel, m) { // open a second file from the panel's file list
  if (!(await page.locator(`[role="treeitem"]`).first().isVisible().catch(() => false))) { await page.getByRole("button", { name: "Show files" }).first().click(); await sleep(600); }
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) { const dir = parts.slice(0, i).join("/"); const it = page.locator(`[role="treeitem"][data-item-path="${dir}"], [role="treeitem"][data-item-path="${dir}/"]`).first(); if ((await it.getAttribute("aria-expanded")) !== "true") await it.click(); await sleep(300); }
  await page.locator(`[role="treeitem"][data-item-path="${rel}"]`).first().click(); await sleep(1000); if (m) await mode(page, m);
}
import { execFileSync as xf } from "node:child_process";
export const df = (a, b) => { try { xf("diff", ["--strip-trailing-cr", a, b]); return fs.readFileSync(a).equals(fs.readFileSync(b)) ? "IDENTICAL" : "same text, different bytes"; } catch (e) { return "\n" + e.stdout.toString().slice(0, 1800); } };
export const dn = (n) => df(pris(n), f(n));
export const crashed = (page) => page.getByText("Something went wrong.").isVisible().catch(() => false);
export async function reopen(page, title, rel, view) { // after a restart with a profile: the panel may bring the file back by itself
  page.setDefaultTimeout(8000);
  const w = await until(async () => (await status(page)) !== "", 5000);
  if (w < 0) { for (let i = 0; i < 3; i++) { try { await open(page, title, rel, view); return "opened by hand"; } catch (e) { await sleep(500); } } return "FAILED to open"; }
  await ready(page, view); return "came back by itself in " + w;
}
export const rec = (page) => page.evaluate(() => { const e = document.querySelector(".scient-latex-visual-recovery"); return e ? e.innerText.replace(/\s+/g, " ") : null; });
// status sampler inside the page: [ms, status] on every change
export const sample = (page) => page.evaluate(() => { const t0 = performance.now(); window.__s = []; let last = null; window.__iv = setInterval(() => { const s = [...document.querySelectorAll("[aria-label^='File status']")].map((e) => e.getAttribute("aria-label").slice(13, 60)).join("|"); if (s !== last) { last = s; window.__s.push([Math.round(performance.now() - t0), s]); } }, 20); });
export const samples = (page) => page.evaluate(() => { clearInterval(window.__iv); return window.__s; });
export const edEnd = (page, v, t) => (v === "Visual" ? clickEnd : cmEnd)(page, t);

// Same as kit.openApp, but waits for the sidebar instead of a fixed 4 s.
export async function fastApp({ width = 1500, height = 950, flags = { "scient.compiler": "off" }, dark = false, profile } = {}) {
  const o = { viewport: { width, height }, colorScheme: dark ? "dark" : "light" }; let browser, context;
  const url = kit.pairingUrl();
  if (profile) { context = await kit.chromium.launchPersistentContext(profile, { headless: true, ...o }); browser = context; }
  else { browser = await kit.chromium.launch({ headless: true }); context = await browser.newContext(o); }
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await context.addInitScript((e) => { for (const [k, v] of Object.entries(e)) localStorage.setItem(k, v); }, flags);
  const page = context.pages()[0] ?? (await context.newPage()); const errors = [];
  page.on("pageerror", (e) => errors.push(String(e))); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
  await page.goto(url); await page.waitForURL((u) => !String(u).includes("/pair"), { timeout: 45000 }).catch(() => {});
  await page.locator('button[aria-label^="New thread in "]').first().waitFor({ timeout: 30000 }).catch(() => {}); await sleep(600);
  return { browser, context, page, errors };
}
// Start the next case in the same window: close the file tab, throw away any parked recovery copy, restore the file, open it again.
export async function fresh(page, n, m) {
  const c = page.getByRole("button", { name: "Close " + n }); if (await c.first().isVisible().catch(() => false)) { await c.first().click(); await sleep(400); }
  await page.evaluate((n) => { for (const k of Object.keys(localStorage)) if (k.includes(n) || /latex.*(draft|recover)/i.test(k)) localStorage.removeItem(k); }, n);
  reset(n); await sleep(300); await open(page, "T9-main", n, m);
}
export const st = async (p, t, n) => { log(t, "|", await status(p), "| editable", (await vstate(p))?.editable, "| rec", await rec(p), "|", JSON.stringify((await notices(p)).filter((x) => !/^Unsaved writing is held|^File changed on disk$/.test(x)))); log("   disk", d(n)); };
// next case, own file, same window
export async function next(page, n, m, state = {}) { reset(n); if (!page.__opened) { await open(page, "T9-" + PROJ, n, m); page.__opened = true; return; }
  await page.getByRole("button", { name: "New tab" }).first().click(); await sleep(300);
  const files = page.getByRole("button", { name: "Files", exact: true }); const row = page.locator(`[role="treeitem"][data-item-path="${n}"]`).first();
  await until(async () => (await files.first().isVisible().catch(() => false)) || (await row.isVisible().catch(() => false)), 3000);
  if (!(await row.isVisible().catch(() => false))) { await files.first().click(); await row.waitFor({ timeout: 5000 }); }
  await row.click(); const ok = await until(async () => page.getByRole("button", { name: "Rename " + n }).isVisible(), 5000); if (ok < 0) log("!! did not open", n);
  if (m) { await page.getByRole("button", { name: m, exact: true }).first().click(); await until(async () => (m === "Visual" ? (await vstate(page))?.editable === "true" && (await vtext(page))?.length > 20 : (await stext(page)).length > 20), 6000); } await sleep(400); }
export const choose = async (page, which) => { const s = page.getByText("File changed on disk. Compare versions").first(); if (!(await s.isVisible().catch(() => false))) return "no choice shown"; await s.click(); await sleep(250); const b = page.getByRole("button", { name: which === "disk" ? /^Use disk and keep/ : /^Save my draft over/ }).first(); const dis = await b.isDisabled(); if (dis) return "button disabled"; await b.click(); await sleep(900); return "clicked"; };
