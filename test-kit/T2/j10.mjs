export default async(page)=>{const h=await import("./h.mjs?"+Date.now());const F=h.F("ed1.tex");console.log(await h.go2(page,"ed1.tex"));await h.sidebar(page,false);await h.tools(page);
 for(const m of ["Text","Insert","Math","Document"]){await h.btn(page,m).click();await h.wait(page,500);console.log(m+":",await h.menu(page));await h.shot(page,"11-menu-"+m);await page.keyboard.press("Escape");await h.wait(page,200);}
 await page.locator("button[aria-label^='List']").first().click();await h.wait(page,500);console.log("List:",await h.menu(page));await page.keyboard.press("Escape");
 const S=(l,fn,o={})=>h.step(page,F,l,fn,{save:2000,...o});
 await S("split Betapara mid (Enter)",async()=>{await h.caretAny(page,"Betapara one",-1);await page.keyboard.press("Enter");});
 await S("join back (Backspace)",async()=>{await page.keyboard.press("Backspace");});
 await S("type in the messy first paragraph",async()=>{await h.caretAny(page,"Indented alpha",-1);await page.keyboard.type("X");});
 await S("split messy paragraph at Third line",async()=>{await h.caretAny(page,"Third line",0);await page.keyboard.press("Enter");},{snap:"11-messy"});
 await S("undo split",async()=>{await page.keyboard.press("Meta+z");});
 await S("new list item after Itemone",async()=>{await h.caretAny(page,"Itemone word",-1);await page.keyboard.press("Enter");await page.keyboard.type("Newitem");});
 await S("Tab indents Newitem",async()=>{await page.keyboard.press("Tab");});
 await S("Shift+Tab outdents",async()=>{await page.keyboard.press("Shift+Tab");},{snap:"11-list"});
};
