// Writes new formulas in empty math created with Alt+= (or Math > Display math). new.mjs <set>
import { run, open, F, fs, log, wait, focused, shot, fileStatus, notes, maximize, udiff, V } from "./lib.mjs";
import { mk } from "./cases.mjs";
const t = String.raw;
const sets = {
  A: [["a+b"], ["x/y", "@ArrowRight", "+1"], ["\\frac", "@Enter", "a", "@Tab", "b"], ["\\int", "@Enter", "_0", "@ArrowRight", "~600", "^1"], ["\\sum", "@Enter", "_i=1", "@ArrowRight", "~600", "^n"], ["x_i^2"], ["\\text", "@Enter", "if so"]],
  B: [["sinx+cosy"], ["(a/b", "@ArrowRight", ")"], ["\\sqrt", "@Enter", "x+1", "@ArrowRight", "+2"], ["\\alpha", "@Enter", "+\\beta", "@Enter"], ["e^-x", "@ArrowRight", "+1"], ["|x|"], ["x'"], ["a<=b"]],
  C: [["\\int", "@Enter", "_0^1", "@ArrowRight", "f(x)dx"], ["x_1^2"], ["x_10"], ["\\lim", "@Enter", "_x\\to", "@Enter", "0"], ["\\left(", "~200", "a", "\\right)"], ["\\mathbb", "@Enter", "R"], ["\\mathrm", "@Enter", "ab"], ["a \\cdot b"]],
  D: [["@Shift+Backslash", "x", "@Shift+Backslash", "+1"], ["x\\to", "@Enter", "0"], ["x\\to", "~900", "@Enter", "0"], ["x\\to 0"], ["\\max", "@Enter", "_x"], ["\\sin", "@Enter", "x"], ["\\in", "@Enter", "A"], ["\\le", "@Enter", "b"]],
  E: [["\\int", "@Enter", "~900", "^1", "@ArrowRight", "~900", "_0", "~900"], ["\\sum", "@Enter", "_", "i=1", "@ArrowUp", "n", "~900"], ["\\prod", "@Enter", "_k", "@Tab", "x"], ["x^2", "@ArrowRight", "~900", "_1", "~900"], ["\\to", "@Tab", "0"], ["\\le"," ","b"]],
};
const set = process.argv[2] ?? "A", name = "new" + set + ".tex", list = sets[set];
mk(name, t`\usepackage{amsmath,amssymb}`, list.map((_, i) => "New " + i + ":"));
await run({}, async ({ page }) => {
  await open(page, "T4-main", name, 2500); await maximize(page);
  for (let i = 0; i < list.length; i++) {
    const base = fs.readFileSync(F(name), "utf8"); const trail = [];
    await V(page).getByText("New " + i + ":").first().click(); await page.keyboard.press("End"); await page.keyboard.type(" "); await page.keyboard.press("Alt+="); await wait(page, 700);
    trail.push(JSON.stringify(await focused(page)).slice(0, 60));
    for (const s of list[i]) {
      if (s[0] === "@") await page.keyboard.press(s.slice(1)); else if (s[0] === "~") await wait(page, +s.slice(1)); else await page.keyboard.type(s, { delay: 70 });
      await wait(page, 200); const q = await focused(page); trail.push(s + "→" + (q.before === undefined ? "[text]" : q.before + "‸" + q.after));
    }
    await wait(page, 1500); const live = (await focused(page)).live; const st = await fileStatus(page), no = await notes(page);
    await page.keyboard.press("Escape"); await wait(page, 200); await page.keyboard.type(" end"); await wait(page, 1500);
    log("## new" + set + i, JSON.stringify(list[i]), "\n   trail", trail.join(" ; "), "\n   field", live, "|", st, JSON.stringify(no.filter((x) => !x.includes(".tex"))), "\n  ", udiff(base, fs.readFileSync(F(name), "utf8")).split("\n").join("\n   "));
  }
  await shot(page, "new" + set);
}, 85000);
