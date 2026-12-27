export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);await h.shot(page,"22-bverb");
 console.log(await h.go2(page,"misc2.tex"));await h.revive(page,"open");await h.shot(page,"22-misc2");const F=h.F("misc2.tex");
 console.log((await h.visual(page).innerText()).replace(/\n+/g," / ").slice(0,900));
 for(const t of ["Afterbv","Afterlst","Afterdef","Afteriffalse","Lastone"])await h.S(page,F,"type after "+t,async()=>{await h.caretAny(page,t,-1);await page.keyboard.type("X");},{save:1400});
 for(const t of ["code %","newcommand","hidden words"])await h.S(page,F,"click source block, Delete: "+t,async()=>{const p=await h.caretAny(page,t,1,0,{click:false});await page.mouse.click(p.x,p.y);await h.wait(page,300);const s=await h.sel(page);await page.keyboard.press("Delete");return [s?.at,s?.text];},{save:1500,snap:"22-del-"+t.slice(0,4).trim()});
 await h.setMode(page,"Source");await h.wait(page,1500);await h.shot(page,"20-source-mode");await h.setMode(page,"Visual");
};
