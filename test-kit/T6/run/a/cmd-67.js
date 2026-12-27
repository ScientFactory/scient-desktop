log("so far", diff("edge/fmt.tex","fmt.tex")); reset("edge/fmt.tex","fmt.tex"); await sleep(900); await saved(page);
const cmds=["Bold","Italic","Underline","Strikethrough","Inline code","Clear formatting"];
for (let i=0;i<6;i++) { await selectPhrase(page,"alpha"+i); await sub(page,"Text","Formatting",cmds[i]); }
for (let i=0;i<5;i++) { await clickAt(page,"beta"+(6+i),2); await sub(page,"Text","Formatting",cmds[i]); const f=await focus(page); await page.keyboard.type("Z"); if(!/document editor/.test(f)) log(cmds[i],"focus after:",f); }
await sleep(400); await saved(page); log(JSON.stringify(lineDiff(disk(PR+"fmt.tex"),disk(FX+"edge/fmt.tex")).map(x=>x.after))); await pshot(page,"80-fmt");
