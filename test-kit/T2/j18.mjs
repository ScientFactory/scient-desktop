export default async(page,[f="ed3.tex"])=>{const h=await import("./h.mjs?"+Date.now());const esc=async()=>{for(let i=0;i<3;i++){await page.keyboard.press("Escape");await h.wait(page,120);}};await esc();
 const F=h.F(f);const S=(l,fn,o)=>h.S(page,F,l,fn,o);
 await S("delete column",async()=>{await h.caretAny(page,"Bcell",1);await h.btn(page,"Rows & columns").click();await h.wait(page,350);await page.locator("[role=menuitem]:visible").filter({hasText:/^Columns/}).click();await h.wait(page,350);await page.locator("[role=menuitem]:visible").filter({hasText:/Delete column/}).click();});
 await S("caption edit",async()=>{await h.field(page,"Capword",7);await page.keyboard.type(" R&D 5% a_b");await page.keyboard.press("Tab");},{snap:"14-cap"});
 console.log(await h.go2(page,"ed4.tex"));await h.revive(page,"open");await h.tools(page);
 const ins=async(...path)=>{await h.btn(page,"Insert").click();await h.wait(page,300);let m="";for(const p of path){await page.locator("[role=menuitem]:visible").filter({hasText:p}).first().click();await h.wait(page,400);m=await h.menu(page);}return m.split("Part | ").pop();};
 for(const p of [/^References/,/^Theorems/,/^Document blocks/]){console.log(String(p),await ins(p));await esc();}
 for(const p of ["Table","Figure","Result"]){await h.caretAny(page,"Omegapara end.",-1);console.log("INSERT",p,"menu after:",await ins(new RegExp("^"+p)));await h.wait(page,600);await h.shot(page,"15-insert-"+p);console.log("dialog:",(await page.locator("[role=dialog]:visible").allInnerTexts()).join("//").replace(/\n+/g," / ").slice(0,500));await esc();}
};
