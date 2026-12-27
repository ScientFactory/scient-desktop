const rep=(k,n)=>Array(n).fill(k);
const go=async(id,label,start,ks,del)=>{ await reset(page,state,"text"); await start(); for(const k of ks) await page.keyboard.press(k); await wait(page,200); const s=await sel(page); if(del) await keys(page,del); await saved(page,"text"); log(`${label}\n   ${brief(s)}${del?change("text",id):""}\n   note ${await note(page)}`); };
await go("k-formula","Shift+Right x3 across formula, Backspace",()=>caret(page,"formula ",7),rep("Shift+ArrowRight",3),"Backspace");
await go("k-para","Shift+Right across paragraph end x3, Backspace",()=>caret(page,"foxtrot golf.",12),rep("Shift+ArrowRight",3),"Backspace");
await go("k-down","Shift+Down x4 from Hotel through list, Backspace",()=>caret(page,"juliet",0),rep("Shift+ArrowDown",4),"Backspace");
await go("k-totable","Shift+Down from Between into table, Backspace",()=>caret(page,"list and",0),rep("Shift+ArrowDown",2),"Backspace");
await go("k-word","Alt+Shift+Right x3 from formula-before, Backspace",()=>caret(page,"has ",0),rep("Alt+Shift+ArrowRight",5),"Backspace");
await go("k-out","cell: Shift+Down x3",()=>clickCell(page,"Bob"),rep("Shift+ArrowDown",3),null); await shot(page,"k-out");
await go("k-end","Shift+Meta+Down from Romeo, Backspace",()=>caret(page,"Romeo",0),["Meta+Shift+ArrowDown"],"Backspace");
