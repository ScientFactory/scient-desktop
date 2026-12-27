export default async(page,[f="ed3.tex"])=>{const h=await import("./h.mjs?"+Date.now());for(let i=0;i<3;i++){await page.keyboard.press("Escape");await h.wait(page,150);}
 const F=h.F(f);console.log(await h.go2(page,f));await h.revive(page,"open");await h.tools(page);
 const S=(l,fn,o)=>h.S(page,F,l,fn,o);
 const tm=async(menu,sub,item)=>{await h.btn(page,menu).click();await h.wait(page,400);if(sub){await page.locator("[role=menuitem]:visible").filter({hasText:sub}).first().click();await h.wait(page,400);}const m=await h.menu(page);if(item)await page.locator("[role=menuitem]:visible").filter({hasText:item}).first().click();else{await page.keyboard.press("Escape");await page.keyboard.press("Escape");}return m;};
 await h.caretAny(page,"Bcell",1);
 
 await S("insert row below",async()=>{await h.caretAny(page,"Bcell",1);return tm("Rows & columns",/^Rows/,/below/i);},{snap:"14-row"});
 await S("undo",async()=>{await page.keyboard.press("Meta+z");});
 await S("insert row above first (row comment, hline)",async()=>{await h.caretAny(page,"Acell",1);return tm("Rows & columns",/^Rows/,/above/i);});
 await S("undo",async()=>{await page.keyboard.press("Meta+z");});
 await S("insert column right of 1",async()=>{await h.caretAny(page,"Bcell",1);return tm("Rows & columns",/^Columns/,/right/i);},{snap:"14-col"});
 await S("delete column 1",async()=>{await h.caretAny(page,"Bcell",1);return tm("Rows & columns",/^Columns/,/delete|remove/i);});
 await S("caption edit",async()=>{await h.field(page,"Capword",7);await page.keyboard.type(" R&D 5% a_b");await page.keyboard.press("Tab");},{snap:"14-cap"});
};
