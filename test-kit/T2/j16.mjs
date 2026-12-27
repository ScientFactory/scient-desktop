export default async(page)=>{const h=await import("./h.mjs?"+Date.now());for(let i=0;i<3;i++){await page.keyboard.press("Escape");await h.wait(page,150);}
 const F=h.F("lev1.tex");console.log(await h.go2(page,"lev1.tex"));await h.revive(page,"open");await h.tools(page);
 for(const t of ["Hone","Htwo","Hthree"]){await h.S(page,F,t+" heading -> paragraph (Cmd+Opt+0)",async()=>{await h.caretAny(page,t,2);await page.keyboard.press("Meta+Alt+0");},{snap:"16-"+t});}
 await h.S(page,F,"Hone via menu",async()=>{await h.caretAny(page,"Hone",2);await h.btn(page,"Text").click();await h.wait(page,300);await page.getByRole("menuitem",{name:"Paragraph style"}).click();await h.wait(page,400);await page.locator("[role=menuitem]:visible,[role=menuitemradio]:visible").filter({hasText:/^Paragraph\s*⌥/}).first().click();});
};
