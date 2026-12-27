page.setDefaultTimeout(5000);
const cap=async()=>{ const r=await page.evaluate(()=>{const e=document.querySelector(".ProseMirror.scient-latex-visual-document"); const w=document.createTreeWalker(e,4); let n; while(n=w.nextNode()){const i=n.data.indexOf("Caption of"); if(i>=0){const r=document.createRange(); r.setStart(n,i+8); r.setEnd(n,i+9); const b=r.getBoundingClientRect(); if(b.width<2) continue; return {x:b.left,y:(b.top+b.bottom)/2,c:n.parentElement.closest(".ProseMirror").className.slice(0,70)};}}}); await page.mouse.click(r.x,r.y); await wait(page,300); return r; };
const go=async(id,label,ks)=>{ await reset(page,state,"text"); await rect(page,"Romeo"); await wait(page,150); const c=await cap(); const s0=await sel(page); await keys(page,...ks); await wait(page,150); const s=await sel(page); await type(page,"x"); await saved(page,"text"); log(`${label}: from ${brief(s0)}\n   to ${brief(s)}${change("text",id)}\n   note ${await note(page)}`); };
await go("h-cap-down","caption Meta+Down",["Meta+ArrowDown"]);
await go("h-cap-up","caption Meta+Up",["Meta+ArrowUp"]);
await go("h-cap-cend","caption Ctrl+End",["Control+End"]);
await go("h-cap-end","caption End",["End"]);
await go("h-cap-down1","caption ArrowDown",["ArrowDown"]);
await go("h-cap-enter","caption Enter",["Enter"]);
