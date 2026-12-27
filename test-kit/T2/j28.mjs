export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const F=h.F("find1.tex");console.log(await h.go2(page,"find1.tex"));await h.revive(page,"open");
 // Find & Replace in Visual
 await h.caretAny(page,"Replaceme one",0);await page.keyboard.press("Meta+f");await h.wait(page,700);await h.shot(page,"20-findbar");
 const ins=await page.evaluate(()=>[...document.querySelectorAll("input,textarea")].map(e=>e.getAttribute("aria-label")||e.placeholder).join(" | "));console.log("inputs",ins);
 const fi=page.getByLabel(/^(Find|Find in document|Search)$/i).first();
 await page.keyboard.type("Replaceme");await h.wait(page,600);
 const ri=page.getByLabel(/Replace/i).locator("visible=true").first();
 await h.S(page,F,"Replace all",async()=>{const i=page.locator("input[aria-label*='eplace'],input[placeholder*='eplace']").first();await i.click();await i.fill("Changed & new");await h.wait(page,300);await h.shot(page,"20-replace");const b=page.getByRole("button",{name:/Replace all|^All$/i}).first();const n=await b.innerText();await b.click();return n;},{snap:"20-replaced"});
 await h.esc(page);
 await h.S(page,F,"undo replace all",async()=>{await h.caretAny(page,"Heading",0);await page.keyboard.press("Meta+z");});
 await h.setMode(page,"Source");await h.wait(page,800);await page.locator(".cm-content").first().click();await page.keyboard.press("Meta+f");await h.wait(page,700);await page.keyboard.type("significant result");await h.wait(page,600);await h.shot(page,"20-find-source");
 console.log("source inputs",await page.evaluate(()=>[...document.querySelectorAll("input,textarea")].map(e=>(e.getAttribute("aria-label")||e.placeholder)+"="+e.value.slice(0,30)).join(" | ")));
 await h.esc(page);await h.setMode(page,"Visual");
};
