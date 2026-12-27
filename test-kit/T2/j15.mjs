export default async(page,[f="ed4.tex"])=>{const h=await import("./h.mjs?"+Date.now());const F=h.F(f);console.log(await h.go2(page,f));await h.revive(page,"open");await h.tools(page);
 const S=(l,fn,o)=>h.S(page,F,l,fn,o);
 const ins=async(...path)=>{await h.btn(page,"Insert").click();await h.wait(page,300);let m="";for(const p of path){await page.locator("[role=menuitem]:visible").filter({hasText:p}).first().click();await h.wait(page,450);m=await h.menu(page);}return m;};
 for(const p of ["References","Theorems & proofs","Document blocks","Result","Figure","Table"]){if(["Figure","Table"].includes(p))continue;console.log(p+":",(await ins(p)).split("Part | ").pop());await page.keyboard.press("Escape");await page.keyboard.press("Escape");await h.wait(page,200);}
 await S("insert footnote mid paragraph",async()=>{await h.caretAny(page,"Gammapara five",-1);return ins("References",/footnote/i);},{snap:"15-footnote"});
};
