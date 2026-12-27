// M1: open Edit LaTeX right after typing; autosave happens; Apply
reset("edge/review.tex","review.tex"); await page.setViewportSize({width:1500,height:950}); const mx=page.getByRole("button",{name:"Restore panel"}).first(); if(await mx.isVisible().catch(()=>0)) await mx.click();
await open2(page,"T6-edge","review.tex"); await tools(page); await settle(page);
const eq=async(i)=>{ const m=page.locator(".ProseMirror.scient-latex-visual-document .node-latexDisplayMath").nth(i); const b=await m.boundingBox(); await page.mouse.click(b.x+b.width/2,b.y+b.height/2); await sleep(500); };
log("eqs", await page.locator(".node-latexDisplayMath").count());
await vis(page,"First paragraph").click(); await page.keyboard.press("End"); await page.keyboard.type(" Typed.",{delay:15}); 
await eq(0); log("status at open", await fileStatus(page)); await pshot(page,"20-eq-footer"); log(fmt((await controls(page,960)).filter(c=>+c.box.split(",")[1]>600)));
await page.getByRole("button",{name:"Edit LaTeX"}).last().click(); await sleep(400); await pshot(page,"20-editlatex"); log("focus",await focus(page)); log(fmt((await controls(page,960)).filter(c=>+c.box.split(",")[1]>400)));
