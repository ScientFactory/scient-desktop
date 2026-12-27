export default async(page,[rel="1706.03762/ms.tex"])=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const n="27-"+rel.split("/")[0];
 const t0=Date.now();const tree=page.locator('[role="treeitem"]').first();
 if(!(await page.evaluate(()=>document.body.innerText.includes("T2-arxiv")))){const rp=page.getByRole("button",{name:"Restore panel size"}).first();if(await rp.isVisible().catch(()=>false)){await rp.click();await h.wait(page,1200);}await h.open(page,"T2-arxiv",rel,{settleMs:1000});}else await h.go2(page,rel,{project:"T2-arxiv"});
 await h.max(page);const v=h.btn(page,"Visual");await v.click();await h.visual(page).waitFor({timeout:30000});console.log(await h.fileTitle(page),"visual up after",(Date.now()-t0)/1000);await h.wait(page,4000);await h.revive(page,"open arxiv");
 const cites=async()=>page.evaluate(()=>{const r=document.querySelector(".ProseMirror.scient-latex-visual-document");const t=r.innerText;return {len:t.length,first:(t.match(/\[[^\]\n]{1,60}\]/g)||[]).slice(0,25).join(" "),raw:(t.match(/\\[a-zA-Z]+/g)||[]).slice(0,30).join(" ")}});
 console.log("BEFORE",JSON.stringify(await cites()));await h.shot(page,n);
 await h.build(page,n+"-pdf");await v.click();await h.wait(page,4500);console.log("AFTER",JSON.stringify(await cites()));await h.shot(page,n+"-after");
};
