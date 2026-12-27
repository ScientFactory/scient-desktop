import {writeFileSync} from "node:fs";
export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const D=h.F("inc/");const S=(f,l,fn,o)=>h.S(page,D+f,l,fn,o);
 await h.caretAny(page,"One",1);await h.wait(page,500);await h.shot(page,"28-label");
 const m0=h.disk(D+"main.tex");
 await S("one.tex","rename label in the footer",async()=>{const l=page.getByText("sec:one",{exact:true}).last();await l.click();await h.wait(page,500);await h.shot(page,"28-label-edit");await page.keyboard.press("Meta+a");await page.keyboard.type("sec:uno");await page.keyboard.press("Enter");},{snap:"28-label2",save:2500});
 console.log("main.tex change:",h.udiff(m0,h.disk(D+"main.tex")),"| text now:",(await h.visual(page).innerText()).replace(/\n+/g," / ").slice(0,80));
 // edit a chapter, delete its include in the root on disk-independent route: Source of main via the app
 await S("gone.tex","edit gone.tex, then Cmd+S at once",async()=>{await h.caretAny(page,"Goneword",-1);await page.keyboard.type("Q");await page.keyboard.press("Meta+s");},{save:1500});
 await h.build(page,"28-pdf");
 const dbl=async(txt)=>{await h.btn(page,"PDF").click();await h.wait(page,1500);const b=await page.evaluate(t=>{const w=document.createTreeWalker(document.body,4);let n;while((n=w.nextNode()))if(n.textContent.includes(t)&&n.parentElement.closest(".textLayer")){const r=n.parentElement.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}}return null},txt);if(!b){console.log("dbl",txt,"no text layer hit");return;}
  await page.mouse.dblclick(b.x,b.y);await h.wait(page,1800);console.log("DBL",txt,"->",await h.fileTitle(page),"| selected:",JSON.stringify((await h.sel(page))?.text),"| msg:",await h.toasts(page));await h.shot(page,"28-dbl-"+txt.replace(/\W/g,""));if(!/main/.test(await h.fileTitle(page)))await h.go2(page,"inc/main.tex");};
 for(const t of ["Chapterone","Rowcell a","End text"])await dbl(t);
};
