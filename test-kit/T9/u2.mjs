import * as M from "./m.mjs"; const { log, t } = M; const v = process.argv[2], n = "undo2" + v + ".tex";
const base = M.mk(n, t`\usepackage{amsmath}`, [t`Case 0: formula $a+b$ in text.`, t`Case 1: formula $\frac{1}{2}mv^2$ in text.`, "Case 2: display\n" + t`\[\frac{1}{2}\]`, "Case 3: display\n" + t`\begin{align}` + "\n" + t`  x &= y + 1 \label{a}\\[2pt]` + "\n" + t`  z &= w % keep` + "\n" + t`\end{align}`, "End words."]);
await M.run({}, async ({ page }) => { await M.start(page, n); let last = base;
 const say = async (tag, ms = 900) => { const c = await M.settleD(n, ms, 2500); log(tag, "|", M.spell(await M.foc(page)), "|", (await M.status(page)).slice(13), JSON.stringify(await M.msgs(page)), "|", M.ud(last, c).replace(/\n/g, "  "), c === base ? "[= pristine]" : ""); last = c; };
 const u = async (k = 1, r) => { await M.key(page, r ? "Meta+Shift+z" : "Meta+z", k, 150); };
 if (v === "S") { // save stall in align
  await M.sample(page); await M.clickM(page, 3, "w"); await M.type(page, "+q", 60); await say("+q"); await M.clickM(page, 3, "y"); await M.type(page, "k"); for (let i = 0; i < 20; i++) { await M.sleep(1000); const c = M.disk(n); if (c !== last || i === 3 || i === 19) { log("t+" + i, (await M.status(page)).slice(13), M.ud(last, c)); if (c !== last) { last = c; break; } } } log(JSON.stringify(await M.samples(page))); await M.shot(page, "u2-stall");
  await M.clickM(page, 3, "x"); await M.type(page, "j"); await say("x j", 3000);
 } else if (v === "F") { // caret after undo in a display fraction, refused edit then undo
  await M.clickM(page, 2, "2"); await M.type(page, "7"); await say("7"); await u(); await say("undo"); await M.type(page, "8"); await say("8"); await M.shot(page, "u2-F"); await u(); await say("undo a"); await u(4); await say("undo x4"); await page.getByRole("button", { name: /^Undo/ }).first().click(); await say("toolbar undo"); await M.key(page, "Backspace"); await say("Backspace"); await M.click(page, "End words."); await say("clicked text"); await M.cropM(page, 2, "u2-F2");
 } else { // refused inline edit; undo inside; then outside
  await M.clickM(page, 1, "m"); await M.key(page, "Backspace"); await M.type(page, "n"); await say("m→n"); await u(); await say("undo inside"); await u(); await say("undo inside 2"); await u(2, 1); await say("redo x2"); await M.click(page, "End words."); await say("leave by click"); await u(); await say("undo from text"); await u(3); await say("undo x3"); await M.cropM(page, 1, "u2-R"); await M.shot(page, "u2-Rfull");
  await M.clickM(page, 1, "n"); await u(); await say("click back in, undo"); await u(2); await say("undo x2 more"); }
}, 70000);
