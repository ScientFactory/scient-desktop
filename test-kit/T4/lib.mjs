import * as kit from "../kit.mjs";
import fs from "node:fs";
export * from "../kit.mjs";
export { fs };
export const BASE = "/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225";
export const FX = BASE + "/fixtures/T4/";
export const SH = BASE + "/test-record/shots/T4/";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
export const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", ...a);
export async function run(opts, fn, limit = 280000) {
  const app = await kit.openApp(opts);
  app.page.setDefaultTimeout(6000);
  const timer = setTimeout(async () => { log("TIME LIMIT"); await app.browser.close().catch(() => {}); process.exit(2); }, limit);
  try { await fn(app); } catch (e) { log("SCRIPT ERROR", String(e.stack||e).slice(0, 900)); await shot(app.page, "error-" + process.argv[1].split("/").pop()).catch(() => {}); }
  finally { clearTimeout(timer); const er = app.errors.filter((e) => !/WebSocket|favicon/.test(e)); if (er.length) log("errors", er.length, JSON.stringify([...new Set(er)].slice(0, 5)).slice(0, 900)); await app.browser.close().catch(() => {}); }
}
export const shot = (page, n) => page.screenshot({ path: SH + n + ".png" });
export const wait = (p, ms) => p.waitForTimeout(ms);
/** Opens T4 project file via the composer's project picker (kit.openFile only finds projects shown in the sidebar). */
export async function open(page, proj, rel, settle = 7000) {
  const have = await page.getByRole("button", { name: `New thread in ${proj}` }).count();
  if (!have) {
    await page.locator("button").filter({ hasText: /^(T\d|LS)(T\d-|latex-smoke)/ }).last().click();
    await wait(page, 700);
    await page.getByRole("option", { name: new RegExp(proj + "$") }).or(page.getByRole("menuitem", { name: new RegExp(proj + "$") })).or(page.getByRole("menuitemradio", { name: new RegExp(proj + "$") })).first().click();
    await wait(page, 1200);
  }
  await kit.openFile(page, proj, rel, { settleMs: 1000 });
  await page.locator(".ProseMirror.scient-latex-visual-document").first().waitFor({ timeout: 40000 });
  await wait(page, settle);
}
const VIEWS = ".node-latexInlineMath, .node-latexDisplayMath";
/** All formulas in document order: {i, src, kind, rect, live(value of math-field)}. */
export const maths = (page) => page.evaluate((V) => {
  const root = document.querySelector(".ProseMirror.scient-latex-visual-document");
  return [...root.querySelectorAll(V)].filter((e) => !e.parentElement.closest(V)).map((e, i) => {
    const mf = e.querySelector("math-field"), pv = e.querySelector(".scient-latex-math-preview"); const r = e.getBoundingClientRect();
    return { i, kind: e.className.includes("Display") ? "D" : "I", src: pv?.getAttribute("aria-label") ?? null, live: mf ? mf.getValue("latex-without-placeholders") : null, pos: mf ? mf.position : null, last: mf ? mf.lastOffset : null, focus: mf ? (mf.hasFocus?.() ?? false) : false, x: r.x, y: r.y, w: r.width, h: r.height, text: e.innerText?.replace(/\s+/g, " ").trim().slice(0, 160) };
  });
}, VIEWS);
export async function scrollTo(page, i) {
  await page.evaluate(([V, i]) => { const root = document.querySelector(".ProseMirror.scient-latex-visual-document"); [...root.querySelectorAll(V)].filter((e) => !e.parentElement.closest(V))[i].scrollIntoView({ block: "center" }); }, [VIEWS, i]);
  await wait(page, 250);
}
/** Clicks formula i at a fraction of its ink box. */
export async function clickMath(page, i, fx = 0.5, fy = 0.5, settle = 900) {
  await scrollTo(page, i);
  const b = await page.evaluate(([V, i]) => {
    const root = document.querySelector(".ProseMirror.scient-latex-visual-document"); const e = [...root.querySelectorAll(V)].filter((e) => !e.parentElement.closest(V))[i];
    const ink = e.querySelector("math-field")?.shadowRoot?.querySelector(".ML__base, .ML__latex") ?? e.querySelector(".scient-latex-math-preview .ML__base, .scient-latex-math-preview .ML__latex, .scient-latex-math-preview > *") ?? e.querySelector(".scient-latex-math-preview") ?? e;
    const r = ink.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, [VIEWS, i]);
  await page.mouse.click(b.x + b.w * fx, b.y + b.h * fy); await wait(page, settle); return b;
}
/** Focused field: value, caret position, surrounding. */
export const focused = (page) => page.evaluate(() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; const mf = document.activeElement?.closest?.("math-field"); return mf ? { live: mf.getValue("latex-without-placeholders"), pos: mf.position, last: mf.lastOffset, before: mf.getValue(0, mf.position, "latex"), after: mf.getValue(mf.position, mf.lastOffset, "latex"), sel: JSON.stringify(mf.selection.ranges) } : { active: document.activeElement?.className?.toString().slice(0, 80) }; });
/** Visible messages about saving anywhere on the page, with position. */
export const notes = (page) => page.evaluate(() => { const out = []; for (const e of document.querySelectorAll("*")) { const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim(); if (!own || own.length > 240) continue; const r = e.getBoundingClientRect(); if (r.width && r.height && /not saved|could ?n.t|cannot|can.t|refus|kept here|source only|only in source|invalid|unavailable|unsaved|earlier draft|failed/i.test(own)) out.push(own + ` @${Math.round(r.x)},${Math.round(r.y)}`); } return [...new Set(out)]; });
export const F = (rel, proj = "main") => FX + proj + "/" + rel;
export const P = (rel) => FX + "pristine/" + rel;
export const reset = (rel) => fs.copyFileSync(P(rel), F(rel));
/** LCS line diff as one string. */
export function udiff(a, b) {
  const x = a.split("\n"), y = b.split("\n"); let s = 0; while (s < x.length && s < y.length && x[s] === y[s]) s++; let ex = x.length, ey = y.length; while (ex > s && ey > s && x[ex - 1] === y[ey - 1]) { ex--; ey--; }
  const o = []; for (let i = s; i < ex; i++) o.push(`-${i + 1}: ${x[i]}`); for (let i = s; i < ey; i++) o.push(`+${i + 1}: ${y[i]}`); return o.length ? o.slice(0, 30).join("\n") : "(no change)";
}
/** Reports live field, status, notes and disk diff against `base` text. */
export async function report(page, tag, file, base, ms = 3500) {
  await wait(page, ms);
  log(`## ${tag}`); log("focused", JSON.stringify(await focused(page))); log("status", await kit.fileStatus(page), JSON.stringify(await notes(page))); log("disk\n" + udiff(base, fs.readFileSync(file, "utf8")));
}
/** Zoomed crop of the document page (deviceScaleFactor 1): saves clip around formula i. */
export async function crop(page, i, n, padX = 160, padY = 45) { const m = (await maths(page))[i]; const vp = page.viewportSize(); const x = Math.max(0, m.x - padX), y = Math.max(0, m.y - padY); await page.screenshot({ path: SH + n + ".png", clip: { x, y, width: Math.min(vp.width - x, m.w + 2 * padX), height: Math.min(vp.height - y, m.h + 2 * padY) } }); }
export const V = (page) => page.locator(".ProseMirror.scient-latex-visual-document").first();
export async function maximize(page) { await page.getByRole("button", { name: "Maximize panel" }).first().click(); await wait(page, 1500); }
export const names = (page) => page.evaluate(() => [...document.querySelectorAll("button,[role=menuitem],[role=option],[role=menuitemradio],[role=menuitemcheckbox]")].filter((e) => e.getBoundingClientRect().width).map((e) => (e.getAttribute("aria-label") || e.textContent.trim()).slice(0, 40) + (e.disabled || e.getAttribute("aria-disabled") === "true" ? "[x]" : "")).join(" | "));
