// helpers used by the j*.mjs jobs
import * as L from "./lib.mjs";
export * from "./lib.mjs";
export const F=(f)=>`${L.FX}/main/${f}`;
const vis=(l)=>l.isVisible().catch(()=>false);
export async function filesOff(page){const b=page.getByRole("button",{name:"Hide files"}).first();if(await vis(b)){await b.click();await L.wait(page,500);}}
/** Opens main/<rel> (or another project) and hides the files column. */
export async function go2(page,rel,{project="T2-main",settle=2500,keep=false}={}){
  const leaf=page.locator(`[role="treeitem"][data-item-path="${rel.split("/")[0]}"], [role="treeitem"][data-item-path="${rel.split("/")[0]}/"]`).first();
  const show=page.getByRole("button",{name:"Show files"}).first();
  if(await vis(show)){await show.click();await L.wait(page,900);}
  if(!(await vis(leaf))&&await vis(page.getByRole("button",{name:"Hide files"}).first())){await filesOff(page);await show.click();await L.wait(page,1500);}
  if(!(await vis(leaf))){await page.mouse.move(1480,500);await page.mouse.wheel(0,rel.includes('/')?-5000:5000);await L.wait(page,500);if(!(await vis(leaf))){await page.mouse.wheel(0,-5000);await L.wait(page,500);}}
  const t=await L.go(page,project,rel,{settle});if(!keep)await filesOff(page);const v=L.btn(page,'Visual');if((await v.getAttribute('aria-pressed').catch(()=>null))!=='true'){await v.click().catch(()=>{});await L.wait(page,1500);}await L.wait(page,500);return t;}
export async function sidebar(page,on=true){const s=page.getByRole("button",{name:on?"Show Document sidebar":"Hide Document sidebar"}).first();if(await vis(s)){await s.click();await L.wait(page,900);}}
export async function tools(page){const s=page.getByRole("button",{name:"Show formatting tools"}).first();if(await vis(s)){await s.click();await L.wait(page,600);}}
export const menu=async(page)=>(await page.locator("[role=menuitem]:visible,[role=menuitemradio]:visible,[role=menuitemcheckbox]:visible").evaluateAll(a=>a.map(e=>e.innerText.replace(/\n/g," / ")+(e.getAttribute("aria-disabled")==="true"||e.hasAttribute("data-disabled")?" [dis]":"")))).join(" | ");
export async function build(page,name){const t0=Date.now();await L.btn(page,"PDF").click();await L.wait(page,1000);
  const rb=page.getByRole("button",{name:/Rebuild/}).first();if(await vis(rb))await rb.click().catch(()=>{});
  for(let i=0;i<60;i++){await L.wait(page,700);const r=await page.evaluate(()=>document.body.innerText);if(i>1&&!/Building|Compiling|Updating/i.test(r))break;}
  await L.wait(page,1200);await L.shot(page,name);
  console.log("BUILD",name,(Date.now()-t0)/1000+"s",(await page.evaluate(()=>document.body.innerText)).split("\n").filter(x=>/did not build|error|warning|\.tex:\d+|Build/i.test(x)).slice(0,8).join(" | "));}
import { appendFileSync as _a } from "node:fs";
/** If Visual has been replaced by "Retry opening document", log it, press Retry, and say so. */
export async function revive(page,label=""){const r=page.getByText("Retry opening document").first();
  if(await vis(r)){_a(new URL("./closures.log",import.meta.url),new Date().toISOString()+" "+label+"\n");console.log("!! VISUAL CLOSED ("+label+"), pressing Retry");await r.click();await L.wait(page,2500);return true;}return false;}
export async function S(page,file,label,fn,o={}){await revive(page,"before "+label);const r=await L.step(page,file,label,fn,{save:1900,...o});await revive(page,"after "+label);return r;}
export const esc=async(page)=>{for(let i=0;i<3;i++){await page.keyboard.press("Escape");await L.wait(page,120);}};
export async function insertMenu(page,...path){await L.btn(page,"Insert").click();await L.wait(page,300);for(const p of path){await page.locator("[role=menuitem]:visible").filter({hasText:p}).first().click();await L.wait(page,400);}await L.wait(page,500);}
export const dlg=(page)=>page.locator("[role=dialog]:visible").last();
export const dlgText=async(page)=>(await page.locator("[role=dialog]:visible").allInnerTexts()).join("//").replace(/\n+/g," / ").slice(0,1500);
