// Table-driven formula cases for tester T4.
import * as kit from "../kit.mjs";
import { fs, F, P, log, wait, maths, clickMath, focused, notes, udiff, crop } from "./lib.mjs";

/** Writes a fixture (pristine and working copy) with one paragraph per block. */
export function mk(name, preamble, blocks, cls = "article") {
  const text = ["\\documentclass{" + cls + "}", preamble, "\\begin{document}", blocks.join("\n\n"), "\\end{document}", ""].join("\n");
  fs.writeFileSync(P(name), text);
  fs.writeFileSync(F(name), text);
  return text;
}

/** Index of the formula(s) in the paragraph that starts with "Case N:". */
export const caseIndex = (page, n) => page.evaluate((n) => {
  const V = ".node-latexInlineMath, .node-latexDisplayMath";
  const root = document.querySelector(".ProseMirror.scient-latex-visual-document");
  const all = [...root.querySelectorAll(V)].filter((e) => !e.parentElement.closest(V));
  const at = [...root.children].findIndex((c) => new RegExp("^Case " + n + ":").test(c.textContent.trim()));
  if (at < 0) return -1;
  for (const c of [...root.children].slice(at, at + 2)) { const m = c.matches(V) ? c : c.querySelector(V); if (m) return all.indexOf(m); }
  return -1;
}, n);

const spell = (q) => (q.before === undefined ? "[text]" : q.before + "‸" + q.after);

/**
 * Runs [id, formulaIndex, clickX, steps] cases in one window.
 * A step "@Key" presses a key, "~ms" waits, "^x" clicks the formula again; any other step is typed.
 */
export async function cases(page, file, list, { ms = 2600, prefix = "c", byCase = true } = {}) {
  const results = [];
  for (const [id, n, at0, steps] of list) {
    const i = byCase ? await caseIndex(page, n) : n;
    const [fx, fy] = Array.isArray(at0) ? at0 : [at0, 0.5];
    try {
      const base = fs.readFileSync(file, "utf8");
      const src = (await maths(page))[i]?.src ?? "?";
      await clickMath(page, i, fx, fy, 700);
      const at = await focused(page);
      const trail = [];
      for (const s of steps) {
        if (s[0] === "@") await page.keyboard.press(s.slice(1));
        else if (s[0] === "~") await wait(page, Number(s.slice(1)));
        else if (s[0] === "^") await clickMath(page, i, ...s.slice(1).split(",").map(Number), 500);
        else await page.keyboard.type(s, { delay: 60 });
        await wait(page, 120);
        if (s[0] === "@" || s[0] === "^") trail.push(s + "→" + spell(await focused(page)));
      }
      await wait(page, ms);
      const now = await focused(page);
      const messages = await notes(page);
      const status = await kit.fileStatus(page);
      const change = udiff(base, fs.readFileSync(file, "utf8"));
      await crop(page, i, prefix + "-" + id);
      log("## " + id + " | src " + src + " | click " + spell(at) + " | steps " + JSON.stringify(steps));
      if (trail.length) console.log("   trail " + trail.join(" ; "));
      console.log("   field: " + (now.live ?? "[text]") + " | " + status + " " + JSON.stringify(messages));
      console.log("   " + change.split("\n").join("\n   "));
      results.push({ id, src, now, messages, change });
    } catch (e) {
      log("CASE ERROR", id, String(e).slice(0, 300));
    }
  }
  return results;
}
