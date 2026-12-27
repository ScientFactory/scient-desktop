await esc(page,3); reset("edge/fmt.tex","fmt.tex"); await sleep(800); await saved(page);
const cmds=["Bold","Italic","Underline","Strikethrough","Inline code","Clear formatting"];
for (let i=0;i<6;i++) { await selectPhrase(page,"alpha"+i); await sub(page,"Text","Formatting",cmds[i]); await esc(page,2); }
for (let i=0;i<3;i++) { await clickAt(page,"beta"+(6+i),2); await sub(page,"Text","Formatting",cmds[i]); await esc(page,2); const f=await focus(page); await page.keyboard.type("Z"); if(!/document editor/.test(f)) log(cmds[i],"focus after:",f); }
await sleep(300); await saved(page); log(rows("edge/fmt.tex",/Row[0-8]x|uline|ulem/)); await pshot(page,"80-fmt");
