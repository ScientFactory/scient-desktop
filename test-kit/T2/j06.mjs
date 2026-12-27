import * as L from "./lib.mjs";
export default async(page)=>{const has=()=>page.locator('[role="treeitem"][data-item-path="move1.tex"]').first().isVisible().catch(()=>false);
console.log("has",await has());await L.btn(page,"Hide files").click();await L.wait(page,600);await L.btn(page,"Show files").click();await L.wait(page,1500);console.log("after toggle",await has());
if(!(await has())){const m=page.locator("button").filter({hasText:/^$/});await page.mouse.click(1581,107);await L.wait(page,600);const mi=await page.locator("[role=menuitem]").allInnerTexts();console.log(mi);const r=page.locator("[role=menuitem]",{hasText:/refresh/i}).first();if(await r.isVisible().catch(()=>false)){await r.click();await L.wait(page,1500);}else await page.keyboard.press("Escape");console.log("after menu",await has());}
};
