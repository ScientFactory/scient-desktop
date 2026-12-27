import * as L from "./lib.mjs";
const f=process.argv[2]??"head1.tex",F=`${L.FX}/main/${f}`;
await L.session(85,async page=>{
await L.open(page,"T2-main",f,{settleMs:4500});await L.max(page);
console.log(await page.evaluate(()=>[...document.querySelectorAll("input,textarea,[contenteditable=true]")].map(e=>`${e.tagName}|${e.getAttribute("aria-label")}|${String(e.className).slice(0,50)}|${(e.value??e.innerText).slice(0,40).replace(/\n/g,"/")}`).join("\n")));
for(const h of ["Plainhead","Labelhead","Commenthead","Blankhead"])
 await L.step(page,F,"Enter at end of "+h,async()=>{const s=await L.caretAny(page,h,-1);await page.keyboard.press("Enter");await L.wait(page,250);await page.keyboard.type("Newpara ");await page.keyboard.type("x");return s;},{save:3000,snap:"04-"+h});
for(const h of ["Titleword","Authorone","Captionword"])
 await L.step(page,F,"Enter in "+h,async()=>{const s=await L.field(page,h,4);await page.keyboard.press("Enter");await L.wait(page,250);await page.keyboard.type("Z");await page.keyboard.press("Tab");return s;},{save:3000,snap:"04-"+h});
});
