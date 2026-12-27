import * as L from "./lib.mjs";
const f=process.argv[2],F=`${L.FX}/main/${f}`;const part=process.argv[3];
await L.session(85,async page=>{
await L.open(page,"T2-main",f,{settleMs:5000});await L.max(page);await L.wait(page,1000);await L.shot(page,"02-"+part+"-before");
const list={a:[["section title","Sectionword"],["bold run","boldrunword"],["banner title","Bannertitle"],["starred arg","Starredarg"],["emph run","emphrunword"]],
b:[["title","Titleword"],["author","Authorone"],["href","hrefword"],["table cell","Cellword"],["bold cell","Boldcell"],["caption","Captionword"],["paragraph heading","Runinword"],["footnote","Footnoteword"]]}[part];
for(const [n,t] of list){
 await L.step(page,F,"Enter in "+n,async()=>{const s=await L.caretAny(page,t,4);await page.keyboard.press("Enter");await L.wait(page,300);await page.keyboard.type("Z");return s;},{save:3200,snap:`02-${part}-${n.replace(/ /g,"_")}`});
}});
