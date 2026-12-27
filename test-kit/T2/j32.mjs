export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const F=h.F("find1.tex");await h.go2(page,"find1.tex");await h.revive(page,"open");await h.tools(page);
 await h.btn(page,"Document").click();await h.wait(page,400);await page.locator("[role=menuitem]:visible").filter({hasText:/Find & Replace/}).click();await h.wait(page,700);await page.getByLabel("Find text").first().fill("Replaceme");
 console.log(await page.evaluate(()=>[...document.querySelectorAll("button")].map(b=>b.getAttribute("aria-label")||"").filter(x=>/replace|find|match|case/i.test(x)).join(" | ")));
 await page.mouse.click(281,176);await h.wait(page,500);await h.shot(page,"20-replace");
 await h.S(page,F,"Replace all",async()=>{await page.locator("input:visible[aria-label*='eplace']").first().fill("Changed & new");await h.wait(page,300);await page.getByRole("button",{name:/replace all/i}).first().click();},{snap:"20-replaced"});
 await h.esc(page);await h.S(page,F,"one undo after replace all",async()=>{await h.caretAny(page,"Heading",0);await page.keyboard.press("Meta+z");});
 // export menu
 await h.btn(page,"Document").click();await h.wait(page,400);await page.locator("[role=menuitem]:visible").filter({hasText:/^Export/}).click();await h.wait(page,500);console.log("EXPORT:",await h.menu(page));await h.shot(page,"25-export-menu");await h.esc(page);
 await h.setMode(page,"PDF");await h.wait(page,1500);await page.getByRole("button",{name:"More Document actions"}).first().click();await h.wait(page,600);console.log("MORE:",await h.menu(page));await h.shot(page,"25-more");await h.esc(page);await h.setMode(page,"Visual");
};
