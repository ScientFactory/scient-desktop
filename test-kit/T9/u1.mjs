import * as M from "./m.mjs"; const { log, t } = M; const n = "undo.tex";
const base = M.mk(n, t`\usepackage{amsmath}` + "\n" + t`\newcommand{\ratio}[2]{\frac{#1}{#2}}`, [t`Case 0: formula $a+b$ in text.`, t`Case 1: formula $\ratio{x}{y} +  z$ in text.`, t`Case 2: formula $\frac{1}{2}mv^2$ in text.`, "Case 3: display\n" + t`\[\frac{1}{2}\]`, "Case 4: display\n" + t`\begin{align}` + "\n" + t`  x &= y + 1 \label{a}\\[2pt]` + "\n" + t`  z &= w % keep` + "\n" + t`\end{align}`, "End words."]);
await M.run({}, async ({ page }) => { await M.start(page, n); let last = base;
 const say = async (tag, ms = 1100) => { const c = await M.settleD(n, ms, 3000); log(tag, "|", M.spell(await M.foc(page)), "|", (await M.status(page)).slice(13), "|", M.ud(last, c).replace(/\n/g, "  "), c === base ? "[= pristine]" : ""); last = c; };
 const u = async (k = 1, r) => { await M.key(page, r ? "Meta+Shift+z" : "Meta+z", k, 150); };
 const set = process.argv[2];
 if (set === "A") {
  await M.clickM(page, 0, "b"); await M.type(page, "+c", 60); await say("type +c in 0"); await u(); await say("undo inside"); await u(); await say("undo inside 2"); await u(3, 1); await say("redo x3 inside");
  await M.key(page, "Escape"); await say("left"); await u(); await say("undo after leaving"); await u(); await say("undo 2"); await u(1, 1); await say("redo 1"); await u(1, 1); await say("redo 2");
  await M.clickM(page, 1, "z"); await M.type(page, "+w", 60); await say("type +w in 1"); await M.click(page, "End words."); await u(); await say("undo from text (1)"); await u(); await say("undo from text (2)"); await u(); await say("undo from text (3)"); await u(6, 1); await say("redo x6"); await u(8); await say("undo x8"); await M.cropM(page, 1, "u1-A", 260, 100);
 } else if (set === "B") {
  await M.clickM(page, 3, "2"); await M.type(page, "7"); await say("den 7"); await u(); await say("undo"); await M.type(page, "8"); await say("type 8"); await u(); await say("undo a"); await u(); await say("undo b"); await u(); await say("undo c"); await M.cropM(page, 3, "u1-B");
  await M.clickM(page, 2, "m"); await M.key(page, "Backspace"); await M.type(page, "n"); await say("refused m→n"); log(JSON.stringify(await M.msgs(page))); await M.click(page, "End words.", { end: true }); await M.type(page, " More."); await say("typed prose"); await u(); await say("undo prose"); log(JSON.stringify((await M.maths(page))[2])); await u(); await say("undo 2"); await u(); await say("undo 3"); await u(); await say("undo 4"); log(JSON.stringify((await M.maths(page))[2])); await M.cropM(page, 2, "u1-B2");
 } else { const r = await M.box(page, 4); 
  await M.clickM(page, 4, "w"); await M.type(page, "+q", 60); await say("align +q"); await M.clickM(page, 4, "y"); await M.type(page, "k"); await say("align k"); await u(); await say("undo"); await u(); await say("undo"); await u(); await say("undo"); await u(2, 1); await say("redo x2"); await u(4); await say("undo x4"); await M.cropM(page, 4, "u1-C");
  // select-all then type, undo; toolbar undo
  await M.clickM(page, 0, "b"); await M.key(page, "Meta+a"); await M.type(page, "k"); await say("select all, k"); await page.getByRole("button", { name: /^Undo/ }).first().click(); await say("toolbar undo"); await page.getByRole("button", { name: /^Redo/ }).first().click(); await say("toolbar redo"); await page.getByRole("button", { name: /^Undo/ }).first().click(); await say("toolbar undo");
  // undo in Source after Visual
  await M.clickM(page, 0, "b"); await M.type(page, "+e", 50); await say("type +e"); await M.mode(page, "Source"); await page.locator("diffs-container [data-line]").filter({ hasText: "End words" }).first().click(); await u(); await say("undo in Source"); await u(); await say("undo in Source 2"); await M.mode(page, "Visual"); await M.sleep(800); log(JSON.stringify((await M.maths(page))[0])); }
}, 80000);
