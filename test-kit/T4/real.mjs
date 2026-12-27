// Edits formulas of different kinds in a real paper. real.mjs <project> <offset> <count>
import { run, open, fs, FX, BASE, maximize, shot, log, wait, maths, clickMath, focused, notes, udiff, fileStatus } from "./lib.mjs";
const [proj, off = "0", count = "10"] = process.argv.slice(2); const f = FX + proj + "/main.tex";
await run({}, async ({ page }) => {
  const s = Date.now(); await open(page, "T4-" + proj, "main.tex", 6000); await maximize(page); await wait(page, 3000); log("opened in", ((Date.now() - s) / 1000).toFixed(1));
  const all = (await maths(page)).filter((m) => m.src && m.src.length > 2); log("formulas with a preview", all.length);
  // spread over the document, alternating displays and inline formulas, preferring structure
  const rank = (m) => (/\\frac|\\sum|\\int|\\sqrt/.test(m.src) ? 0 : /\\[A-Za-z]+/.test(m.src) ? 1 : 2);
  const D = all.filter((m) => m.kind === "D"), I = all.filter((m) => m.kind === "I"); const pick = []; const take = (l, n) => { for (let k = 0; k < n; k++) { const seg = l.slice(Math.floor(k * l.length / n), Math.floor((k + 1) * l.length / n)); if (seg.length) pick.push(seg.sort((a, b) => rank(a) - rank(b))[0]); } };
  take(D, 10); take(I, 10);
  for (const m of pick.slice(+off, +off + +count)) {
    try {
      const base = fs.readFileSync(f, "utf8"); await clickMath(page, m.i, 0.35, 0.5, 900); const at = await focused(page); if (at.before === undefined) { log(m.kind, "NOT EDITABLE", m.src.slice(0, 120).replace(/\n/g, " ")); continue; }
      const kind = process.argv[5] ?? "q"; if (kind === "del") await page.keyboard.press("Backspace"); else if (kind === "end") { await page.keyboard.press("End"); await page.keyboard.type("+q", { delay: 50 }); } else await page.keyboard.type("q", { delay: 50 }); await wait(page, 2400); const now = await focused(page), no = (await notes(page)).filter((x) => /saved yet|unavailable/.test(x)); const st = await fileStatus(page); const d = udiff(base, fs.readFileSync(f, "utf8"));
      log(m.kind, no.length ? "REFUSED" : d === "(no change)" ? "LOST?" : "saved", "|", at.before.slice(-40) + "‸" + (at.after ?? "").slice(0, 40), "|", no[0] ?? "", st, "\n     " + d.split("\n").map((x) => x.slice(0, 260)).join("\n     "));
      if (no.length || d === "(no change)") { await page.keyboard.press("Meta+z"); await wait(page, 700); }
    } catch (e) { log("ERR", m.src.slice(0, 60), String(e).slice(0, 160)); }
  }
  await shot(page, "real-" + proj + off);
}, 100000);
