// Types new math in fresh paragraphs. typ.mjs <set>
import { run, open, F, fs, log, wait, focused, shot, fileStatus, notes, maximize, udiff, V, names } from "./lib.mjs";
import { mk } from "./cases.mjs";
const t = String.raw;
const sets = {
  A: [["$", "a+b", "@ArrowRight", " end"], ["$x^2$", " end"], ["$", "x/y", "@ArrowRight", "@ArrowRight", " end"], ["$", "\\frac", "@Enter", "a", "@Tab", "b", "@Escape", " end"], ["$", "\\sqrt", "@Enter", "x+1", "@Escape", " end"], ["$$", "~400", "a=b", "@Escape", " end"], ["$", "x_i^2", "@Escape", " end"]],
  B: [["$", "\\alpha", "@Enter", "+\\beta", "@Enter", "@Escape", " end"], ["$", "\\sum", "@Enter", "_i=1", "@ArrowRight", "^n", "@ArrowRight", "i", "@Escape", " end"], ["$", "\\int", "@Enter", "_0", "@ArrowRight", "^1", "@ArrowRight", "fdx", "@Escape", " end"], ["$", "(a/b", "@ArrowRight", ")", "@Escape", " end"], ["$", "\\text", "@Enter", "if so", "@Escape", " end"], ["$", "sinx+cosy", "@Escape", " end"], ["$", "a<=b", "@Escape", " end"]],
  C: [["$", "alpha beta", "@Escape", " end"], ["$", "e^-x", "@Escape", " end"], ["$", "|x|", "@Escape", " end"], ["$", "x'", "@Escape", " end"], ["$5 and 6$", " end"], ["\\(", "x", "\\)", " end"], ["\\alpha", " end"]],
};
const set = process.argv[2] ?? "A", name = "typ" + set + ".tex", list = sets[set];
mk(name, t`\usepackage{amsmath,amssymb}`, list.map((_, i) => "New " + i + ":"));
await run({}, async ({ page }) => {
  await open(page, "T4-main", name, 3000); await maximize(page);
  if (set === "A") log(await names(page));
  for (let i = 0; i < list.length; i++) {
    const base = fs.readFileSync(F(name), "utf8"); const trail = [];
    await V(page).getByText("New " + i + ":").first().click(); await page.keyboard.press("End"); await page.keyboard.type(" ");
    for (const s of list[i]) {
      if (s[0] === "@") await page.keyboard.press(s.slice(1)); else if (s[0] === "~") await wait(page, +s.slice(1)); else await page.keyboard.type(s, { delay: 70 });
      await wait(page, 250); const q = await focused(page); trail.push(s + "→" + (q.before === undefined ? "[text]" : q.before + "‸" + q.after));
    }
    await wait(page, 2300);
    log("## typ" + set + i, JSON.stringify(list[i]), "\n   trail", trail.join(" ; "), "\n  ", await fileStatus(page), JSON.stringify((await notes(page))), "\n  ", udiff(base, fs.readFileSync(F(name), "utf8")).split("\n").join("\n   "));
  }
  await shot(page, "typ" + set);
}, 85000);
