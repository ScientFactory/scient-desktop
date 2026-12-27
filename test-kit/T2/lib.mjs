import * as K from "../kit.mjs";
export * from "../kit.mjs";
import { mkdirSync, writeFileSync, existsSync, readFileSync, appendFileSync } from "node:fs";
export const ROOT="/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225";
export const FX=`${ROOT}/fixtures/T2`;
export const SH=`${ROOT}/test-record/shots/T2`;
export const wait=(p,ms)=>p.waitForTimeout(ms);
export function limit(sec){ setTimeout(()=>{console.log("TIME LIMIT");process.exit(2)},sec*1000).unref(); }
export const shot=async(page,n)=>{await page.screenshot({path:`${SH}/${n}.png`});return n;};
export const panelShot=async(page,n)=>{ // right-hand panel only
  const b=await page.evaluate(()=>{const e=document.querySelector(".ProseMirror.scient-latex-visual-document");if(!e)return null;let n=e;while(n&&n.getBoundingClientRect().left>300&&n.parentElement&&n.parentElement.getBoundingClientRect().left>300)n=n.parentElement;const r=n.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}});
  if(!b||b.w<50)return shot(page,n);
  const vp=page.viewportSize();await page.screenshot({path:`${SH}/${n}.png`,clip:{x:Math.max(0,b.x),y:Math.max(0,b.y),width:Math.min(vp.width-b.x,b.w),height:Math.min(vp.height-Math.max(0,b.y),b.h)}});return n;};
export const buttons=(page)=>page.evaluate(()=>[...document.querySelectorAll("button,[role=menuitem],[role=button],[role=tab],[role=combobox]")].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.left>300}).map(e=>(e.getAttribute("aria-label")||e.textContent.trim()).slice(0,50)+(e.disabled||e.getAttribute("aria-disabled")==="true"?" [dis]":"")).join(" | "));
export const toasts=(page)=>page.evaluate(()=>[...document.querySelectorAll("[role=status],[role=alert],[data-sonner-toast],[class*=toast]")].map(e=>e.innerText.trim()).filter(Boolean).filter((x,i,a)=>a.indexOf(x)===i).join(" || ").slice(0,800));
export function udiff(a,b){ // small LCS line diff
  const x=a.split("\n"),y=b.split("\n");const n=x.length,m=y.length;const d=Array.from({length:n+1},()=>new Uint32Array(m+1));
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)d[i][j]=x[i]===y[j]?d[i+1][j+1]+1:Math.max(d[i+1][j],d[i][j+1]);
  const o=[];let i=0,j=0;while(i<n||j<m){if(i<n&&j<m&&x[i]===y[j]){i++;j++}else if(j<m&&(i>=n||d[i][j+1]>d[i+1][j])){o.push(`+${j+1}: ${JSON.stringify(y[j++])}`)}else{o.push(`-${i+1}: ${JSON.stringify(x[i++])}`)}}
  return o.length?o.join("\n"):"(no change)";}
export const sel=(page)=>page.evaluate(()=>{const s=getSelection();if(!s.anchorNode)return null;const n=s.anchorNode;const t=n.nodeType===3?n.textContent:n.innerText||"";return {text:String(s).slice(0,80),at:n.nodeType===3?t.slice(Math.max(0,s.anchorOffset-15),s.anchorOffset)+"|"+t.slice(s.anchorOffset,s.anchorOffset+15):`<${n.nodeName} ${String(n.className).slice(0,60)}>@${s.anchorOffset}`,active:document.activeElement?.className?.toString().slice(0,60)}});
/** Click with the caret placed at a character offset inside visible text. */
export async function caret(page,text,off=0,nth=0){
  const p=await page.evaluate(({text,off,nth})=>{const root=document.querySelector(".ProseMirror.scient-latex-visual-document");const w=document.createTreeWalker(root,4);let n,k=0;while((n=w.nextNode())){const i=n.textContent.indexOf(text);if(i>=0&&n.parentElement.getBoundingClientRect().width){if(k++===nth){n.parentElement.scrollIntoView({block:"center"});const r=document.createRange();const q=i+(off<0?text.length+off+1:off);r.setStart(n,q);r.setEnd(n,q);let b=r.getClientRects()[0]||r.getBoundingClientRect();if(!b||!b.height){r.setStart(n,Math.max(0,q-1));r.setEnd(n,q);const c=r.getClientRects();const l=c[c.length-1];b={left:l.right,top:l.top,height:l.height}}return{x:b.left,y:b.top+b.height/2}}}}return null},{text,off,nth});
  if(!p)throw new Error("caret: text not found: "+text);
  await wait(page,400);
  const p2=await page.evaluate(({text,off,nth})=>{const root=document.querySelector(".ProseMirror.scient-latex-visual-document");const w=document.createTreeWalker(root,4);let n,k=0;while((n=w.nextNode())){const i=n.textContent.indexOf(text);if(i>=0&&n.parentElement.getBoundingClientRect().width){if(k++===nth){const q=i+(off<0?text.length+off+1:off);const r=document.createRange();const a=Math.max(0,q-1);r.setStart(n,q<n.length?q:a);r.setEnd(n,q<n.length?q+1:q);const c=[...r.getClientRects()].filter(z=>z.width);const b=c[0];return q<n.length?{x:b.left+0.5,y:b.top+b.height/2}:{x:b.right-0.3,y:b.top+b.height/2}}}}return null},{text,off,nth});
  await page.mouse.click(p2.x,p2.y);await wait(page,300);return sel(page);}
export async function selectText(page,a,b){ // drag-free: click start, shift+click end
  await caret(page,a.text,a.off??0,a.nth??0);
  const p2=await page.evaluate(({text,off,nth})=>{const root=document.querySelector(".ProseMirror.scient-latex-visual-document");const w=document.createTreeWalker(root,4);let n,k=0;while((n=w.nextNode())){const i=n.textContent.indexOf(text);if(i>=0){if(k++===nth){const q=i+(off<0?text.length+off+1:off);const r=document.createRange();r.setStart(n,Math.max(0,q-1));r.setEnd(n,q);const c=[...r.getClientRects()].filter(z=>z.width).pop();return{x:c.right-0.3,y:c.top+c.height/2}}}}return null},{text:b.text,off:b.off??-1,nth:b.nth??0});
  await page.keyboard.down("Shift");await page.mouse.click(p2.x,p2.y);await page.keyboard.up("Shift");await wait(page,300);return sel(page);}
/** Creates main/<name>.tex from text before the app opens. */
export function mk(dir,name,text){mkdirSync(`${FX}/${dir}`,{recursive:true});writeFileSync(`${FX}/${dir}/${name}`,text);return `${FX}/${dir}/${name}`;}
export const errs=(e)=>e.filter(x=>!/WebSocket|favicon|net::ERR/.test(x)).slice(0,6);
/** Selects a project in the new-thread project picker, then opens the file with the kit. */
export async function open(page,project,rel,o={}){
  const nt=page.getByRole("button",{name:`New thread in ${project}`}).first();
  if(!(await nt.isVisible().catch(()=>false))){
    let hit=null;for(let i=0;i<20&&!hit;i++){hit=await page.evaluate(()=>{const b=[...document.querySelectorAll("button")].find(b=>{const r=b.getBoundingClientRect();return r.left>270&&r.width>40&&r.width<320&&r.top>300&&r.top<480&&b.textContent.trim()});if(!b)return null;const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}});if(!hit)await wait(page,400);}
    if(!hit)throw new Error("no project picker");await page.mouse.click(hit.x,hit.y);await wait(page,700);
    await page.keyboard.type(project,{delay:20}).catch(()=>{});await wait(page,500);
    await page.locator("[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]").filter({hasText:project}).first().click({timeout:8000});
    await wait(page,1200);
  }
  await K.openFile(page,project,rel,o);
}
/** Opens another file when the panel is already open: Files tab, then the leaf. */
export async function max(page){const b=page.getByRole("button",{name:"Maximize panel"});if(await b.isVisible().catch(()=>false)){await b.click();await wait(page,1200);}}
/** Session: one window, short timeouts so a missing control fails fast, always closed. */
export async function session(sec,fn,o={}){limit(sec);const a=await K.openApp({width:1600,height:1000,...o});a.page.setDefaultTimeout(6000);
  try{await fn(a.page,a);}catch(e){console.log("FAILED",String(e).slice(0,400));await shot(a.page,"zz-fail");}finally{console.log("errors",JSON.stringify(errs(a.errors)));await a.browser.close();}}
export const btn=(page,name,exact=true)=>page.getByRole("button",{name,exact}).first();
/** Runs an edit, waits for autosave, prints the exact file change. */
export async function step(page,file,label,fn,{save=3800,snap}={}){
  const before=K.disk(file);let note="";
  try{const r=await fn();if(r!==undefined)note=JSON.stringify(r);}catch(e){note="STEP ERROR "+String(e).slice(0,250);}
  // Poll the disk: stop 900 ms after the file last changed, or give up at `save` ms.
  let last=before,stamp=Date.now(),t0=Date.now();while(Date.now()-t0<save){await wait(page,250);const d=K.disk(file);if(d!==last){last=d;stamp=Date.now();}if(last!==before&&Date.now()-stamp>900)break;}
  const after=K.disk(file);const t=await toasts(page);
  console.log(`\n### ${label}\n${note}\n${udiff(before,after)}\nstatus: ${await K.fileStatus(page)}${t?`\nmessages: ${t}`:""}`);
  if(snap)await shot(page,snap);return {before,after};}
/** Caret in any small field or the main editor by visible text (searches the whole document). */
export async function caretAny(page,text,off=0,nth=0,{click=true}={}){
  const f=({text,off,nth,scroll})=>{const root=document.querySelector(".ProseMirror.scient-latex-visual-document");const w=document.createTreeWalker(root,4);let n,k=0;while((n=w.nextNode())){const i=n.textContent.indexOf(text);if(i<0)continue;const q=i+(off<0?text.length+off+1:off);const r=document.createRange();const e=q<n.length;r.setStart(n,e?q:q-1);r.setEnd(n,e?q+1:q);const c=[...r.getClientRects()].filter(z=>z.width);if(!c.length)continue;if(k++===nth){if(scroll){n.parentElement.scrollIntoView({block:"center"});return true}const b=e?c[0]:c[c.length-1];return{x:e?b.left+.5:b.right-.3,y:b.top+b.height/2}}}return null};
  if(!(await page.evaluate(f,{text,off,nth,scroll:true})))throw new Error("text not found: "+text);
  await wait(page,350);const p=await page.evaluate(f,{text,off,nth,scroll:false});if(!p)throw new Error("text gone after scroll: "+text);if(click){await page.mouse.click(p.x,p.y);await wait(page,350);return sel(page);}return p;}
/** Selects from one text position to another with click and Shift+click. */
export async function selRange(page,a,b){await caretAny(page,...a);const p=await caretAny(page,b[0],b[1]??-1,b[2]??0,{click:false});await page.keyboard.down("Shift");await page.mouse.click(p.x,p.y);await page.keyboard.up("Shift");await wait(page,300);return sel(page);}

/** Click into an input/textarea (titles, captions) whose value contains text; caret at offset. */
export async function field(page,text,off){
  const h=await page.evaluateHandle(({text})=>[...document.querySelectorAll("input,textarea,[contenteditable=true]")].find(e=>(e.value??e.innerText??"").includes(text)&&!e.classList.contains("scient-latex-visual-document"))??null,{text});
  const el=h.asElement();if(!el)throw new Error("no field with "+text);
  await el.scrollIntoViewIfNeeded();await el.click();await wait(page,300);
  return el.evaluate((e,{text,off})=>{if(e.value!==undefined){const i=e.value.indexOf(text)+off;e.setSelectionRange(i,i);}return `<${e.tagName} ${e.getAttribute("aria-label")||e.className}>`},{text,off});}
/** Opens a file in the already open window through the breadcrumb/Files list, or from a new thread. */
export async function go(page,project,rel,o={}){
  const sf=btn(page,"Show files");
  const nt=page.getByRole("button",{name:`Browse ${project}`}).first();
  const treeUp=()=>page.locator('[role="treeitem"]').first().isVisible().catch(()=>false);
  const here=await page.evaluate(p=>document.body.innerText.includes(p)&&document.querySelector("[aria-label='Show files']")!==null,project);
  if((await treeUp())||(here&&await sf.isVisible().catch(()=>false))){
    if(!(await treeUp())){await sf.click();await wait(page,700);}
    const parts=rel.split("/");const item=p=>page.locator(`[role="treeitem"][data-item-path="${p}"], [role="treeitem"][data-item-path="${p}/"]`).first();
    if(await page.locator('[role="treeitem"]').first().isVisible().catch(()=>false)){
      for(let i=1;i<parts.length;i++){const d=item(parts.slice(0,i).join("/"));if((await d.getAttribute("aria-expanded"))!=="true")await d.click();await wait(page,300);}
      await item(rel).click();
    }else throw new Error("files list not shown");
  }else{await open(page,project,rel,{settleMs:1000});}
  await max(page);
  const vis=page.locator(".ProseMirror.scient-latex-visual-document").first();
  await vis.waitFor({timeout:20000}).catch(()=>{});await wait(page,o.settle??2500);
  return fileTitle(page);}
export const fileTitle=(page)=>page.evaluate(()=>[...document.querySelectorAll("button")].map(b=>b.getAttribute("aria-label")||"").find(x=>x.startsWith("Rename ")));
