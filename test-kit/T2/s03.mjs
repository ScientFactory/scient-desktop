import * as L from "./lib.mjs";
const f="enter2.tex",F=`${L.FX}/main/${f}`;
await L.session(85,async page=>{
await L.open(page,"T2-main",f,{settleMs:5000});await L.max(page);await L.wait(page,1000);
await page.evaluate(()=>[...document.querySelectorAll(".ProseMirror.scient-latex-visual-document p")].pop().scrollIntoView({block:"end"}));await L.wait(page,500);await L.shot(page,"03-untouched");
console.log(await page.evaluate(()=>[...document.querySelectorAll("*")].filter(e=>e.children.length===0&&/Titleword|Captionword/.test(e.textContent)).map(e=>e.outerHTML.slice(0,200)+" @ "+JSON.stringify(e.getBoundingClientRect())).join("\n")));
for(const [n,t,o] of [["title","Titleword",4],["author","Authorone",4],["caption","Captionword",4],["banner title (2nd run)","Bannertitle",4],["banner subtitle","Bannersub",4],["end of section heading","heading",-1]])
 await L.step(page,F,"Enter in "+n,async()=>{const s=await L.caretAny(page,t,o);await page.keyboard.press("Enter");await L.wait(page,300);await page.keyboard.type("Z");return s;},{save:3200,snap:`03-${n.replace(/\W/g,"_")}`});
});
