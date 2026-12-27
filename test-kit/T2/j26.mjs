export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);console.log(await h.go2(page,"misc1.tex"));await h.revive(page,"open");await h.shot(page,"22-misc");const F=h.F("misc1.tex");
 console.log((await h.visual(page).innerText()).replace(/\n+/g," / ").slice(0,900));
 for(const t of ["Before bv","Afterbv","Afterlst","Afterdef","Afteriffalse","Lastone"])await h.S(page,F,"type after "+t,async()=>{await h.caretAny(page,t,-1);await page.keyboard.type("X");},{save:1500});
 for(const t of ["code % \\input","\\newcommand{\\late}","hidden words"])await h.S(page,F,"select source block and Delete: "+t,async()=>{const s=await h.caretAny(page,t,1);await page.keyboard.press("Escape");await h.wait(page,150);const s2=await h.sel(page);await page.keyboard.press("Delete");return [s?.at,s2?.at,s2?.text];},{save:1500,snap:"22-del"});
};
