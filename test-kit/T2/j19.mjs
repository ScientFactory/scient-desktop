export default async(page)=>{const h=await import("./h.mjs?"+Date.now());const esc=async()=>{for(let i=0;i<3;i++){await page.keyboard.press("Escape");await h.wait(page,120);}};await esc();
 console.log(await h.go2(page,"keys/keys.tex"));await h.revive(page,"open");await h.tools(page);await h.shot(page,"17-keys");
 const F=h.F("keys/keys.tex");const open=async(kind)=>{await h.btn(page,"Insert").click();await h.wait(page,300);await page.locator("[role=menuitem]:visible").filter({hasText:/^References/}).click();await h.wait(page,350);await page.locator("[role=menuitem]:visible").filter({hasText:kind}).first().click();await h.wait(page,900);};
 const dlg=async()=>(await page.locator("[role=dialog]:visible").allInnerTexts()).join("//").replace(/\n+/g," / ").slice(0,2500);
 await h.caretAny(page,"Citehere",-1);await open(/^Citation/);console.log("CITE DIALOG",await dlg());await h.shot(page,"17-cite-dialog");
 console.log(await page.evaluate(()=>[...document.querySelectorAll("[role=dialog] input,[role=dialog] button,[role=dialog] [role=option],[role=dialog] [role=checkbox]")].map(e=>`${e.tagName}|${e.getAttribute("role")}|${e.getAttribute("aria-label")||e.placeholder||e.innerText.slice(0,40)}|dis=${e.disabled||e.getAttribute("aria-disabled")}`).join("\n")));
 await esc();await h.caretAny(page,"Refhere",-1);await open(/^Cross/);console.log("REF DIALOG",await dlg());await h.shot(page,"17-ref-dialog");await esc();
};
