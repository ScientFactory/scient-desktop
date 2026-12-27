import * as L from "./lib.mjs";
export async function build(page,name){ // PDF mode, wait for the build to settle, report
  const t0=Date.now();await L.btn(page,"PDF").click();await L.wait(page,1200);
  const rb=page.getByRole("button",{name:/Rebuild/}).first();if(await rb.isVisible().catch(()=>false))await rb.click().catch(()=>{});
  let r="";for(let i=0;i<40;i++){await L.wait(page,700);r=await page.evaluate(()=>document.body.innerText);if(i>1&&!/Building|Compiling|Updating/i.test(r))break;}
  await L.wait(page,1200);await L.shot(page,name);
  console.log("BUILD",name,(Date.now()-t0)/1000+"s",(await page.evaluate(()=>document.body.innerText)).split("\n").filter(x=>/did not build|error|warning|\.tex:\d+|Build/i.test(x)).slice(0,8).join(" | "));
}
export default async(page,[f="head2.tex"])=>{const F=`${L.FX}/main/${f}`;console.log(await L.go(page,"T2-main",f));
 await L.step(page,F,"Enter at end of Labelhead (2nd copy)",async()=>{const s=await L.caretAny(page,"Labelhead",-1);await page.keyboard.press("Enter");await L.wait(page,300);return s;},{save:1800,snap:"05-labelhead"});
 await L.step(page,F,"End key route",async()=>{await L.caretAny(page,"Labelhead",3);await page.keyboard.press("End");await page.keyboard.press("Enter");await page.keyboard.type("Q");return L.sel(page);},{save:2000});
 await L.step(page,F,"Double Enter in title",async()=>{const s=await L.field(page,"Titleword",4);await page.keyboard.press("Enter");await page.keyboard.press("Enter");return s;},{save:1800});
 await L.step(page,F,"Double Enter in caption",async()=>{const s=await L.field(page,"Captionword",4);await page.keyboard.press("Enter");await page.keyboard.press("Enter");await page.keyboard.type("Z");await page.keyboard.press("Tab");return s;},{save:3000,snap:"05-caption"});
 await build(page,"05-head2-pdf");await L.btn(page,"Visual").click();
};
