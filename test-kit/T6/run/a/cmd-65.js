const cmds=["Bold","Italic","Underline","Strikethrough","Inline code","Clear formatting"]; const L=["\\documentclass{article}","\\begin{document}"]; for(let i=0;i<14;i++) L.push(`Row${i}x alpha${i} beta${i} gamma${i}.`,""); L[2+2*5]="Row5x \\textbf{alpha5} beta5 gamma5."; L.push("\\end{document}",""); fs.writeFileSync(PR+"fmt.tex",L.join("\n")); reset("edge/fmt.tex","fmt.tex");
await open2(page,"T6-edge","fmt.tex"); await tools(page);
const fmtCmd=async(c)=>{ await tb(page,"Text").click(); await page.locator("[role=menuitem]").filter({hasText:"Formatting"}).first().click(); await sleep(250); await page.locator("[role^=menuitem]").filter({hasText:c}).last().click(); await sleep(200); };
for (let i=0;i<6;i++) { await selectPhrase(page,"alpha"+i); await fmtCmd(cmds[i]); await esc(page,1); }
for (let i=0;i<5;i++) { await clickAt(page,"beta"+(6+i),2); await fmtCmd(cmds[i]); const f=await focus(page); await page.keyboard.type("Z"); if(!/document editor/.test(f)) log(cmds[i],"focus after:",f); }
await sleep(500); await saved(page); log(diff("edge/fmt.tex","fmt.tex")); await pshot(page,"80-fmt");
