import { openApp, openFile, setMode, fileStatus, addProject, visual, lineDiff } from "../kit.mjs";
import { readFileSync, copyFileSync, writeFileSync, existsSync } from "node:fs";
export * from "../kit.mjs";
export const R = "/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225";
export const MAIN = `${R}/fixtures/T3/main`, PRIS = `${R}/fixtures/T3/pristine`, SHOTS = `${R}/test-record/shots/T3`;
export const PROJECT = "T3-main";
export function limit(seconds) { setTimeout(() => { console.log("TIME LIMIT"); process.exit(3); }, seconds * 1000).unref(); }
// one fixture copy per scenario: <id>.tex
export function prep(names, src) { for (const n of names) copyFileSync(`${PRIS}/${src}`, `${MAIN}/${n}.tex`); }
export const get = (n) => readFileSync(`${MAIN}/${n}.tex`, "utf8");
export const wait = (page, ms) => page.waitForTimeout(ms);
export async function shot(page, name) { await page.screenshot({ path: `${SHOTS}/${name}.png` }); }
export function report(id, src) {
  const a = readFileSync(`${PRIS}/${src}`, "utf8"), b = get(id);
  // minimal common prefix/suffix diff
  if (a === b) { console.log(`[${id}] UNCHANGED`); return; }
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const ls = (s, p) => Math.max(0, s.lastIndexOf("\n", p - 1) + 1), le = (s, p) => { const k = s.indexOf("\n", p); return k < 0 ? s.length : k; };
  console.log(`[${id}] BEFORE ${JSON.stringify(a.slice(ls(a, i), le(a, a.length - j)).slice(0, 1500))}`);
  console.log(`[${id}] AFTER  ${JSON.stringify(b.slice(ls(b, i), le(b, b.length - j)).slice(0, 1500))}`);
}
// state of selection
export const sel = (page) => page.evaluate(() => {
  const s = getSelection(); const a = document.activeElement;
  const nodes = [...document.querySelectorAll(".ProseMirror-selectednode")].map((e) => (e.className + " :: " + e.innerText.slice(0, 40)).slice(0, 160));
  const near = s.anchorNode ? (s.anchorNode.textContent || "").slice(0, 60) : null;
  return { text: s.toString().slice(0, 300), collapsed: s.isCollapsed, near, off: s.anchorOffset, active: a ? `${a.tagName}.${String(a.className).slice(0, 60)}` : null, nodes, gap: !!document.querySelector(".ProseMirror-gapcursor") };
});
export const notices = (page) => page.evaluate(() => [...document.querySelectorAll("[role=status],[role=alert],[data-sonner-toast],.toast")].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 8));
