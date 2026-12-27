import {readdirSync,statSync} from "node:fs";
export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);const D=h.FX+"/arxiv/1706.03762/";
 console.log(await h.go2(page,"1706.03762/ms.tex",{project:"T2-arxiv",settle:5000}));await h.revive(page,"open");
 const S=(f,l,fn,o)=>h.S(page,D+f,l,fn,o);const snap=()=>Object.fromEntries(readdirSync(D).filter(f=>/tex$/.test(f)).map(f=>[f,h.disk(D+f)]));const b=snap();
 await S("introduction.tex","type in the included introduction",async()=>{await h.caretAny(page,"Recurrent neural networks",-1);await page.keyboard.type(" (RNNs)");});
 await S("introduction.tex","bold on a word in it",async()=>{const s=await h.selRange(page,["Attention mechanisms",0],["Attention mechanisms",-1]);await page.keyboard.press("Meta+b");return s;});
 await h.sidebar(page);await h.shot(page,"27-outline");
 const btns=await page.evaluate(()=>[...document.querySelectorAll("button[style*='--outline-level']")].map(e=>e.textContent));console.log("outline",btns.length,btns.join(" | "));
 for(const t of ["Conclusion","Training"]){const x=page.locator("button[style*='--outline-level']",{hasText:t}).first();if(await x.count()){const t0=Date.now();await x.click();await h.wait(page,900);const s=await h.sel(page);const vis=await page.evaluate(t=>[...document.querySelectorAll(".ProseMirror.scient-latex-visual-document h1,.ProseMirror.scient-latex-visual-document h2")].filter(e=>e.textContent.includes(t)).map(e=>Math.round(e.getBoundingClientRect().top)),t);console.log("jump",t,s?.at,"heading y",vis);}}
 await h.shot(page,"27-jump");
 const a=snap();console.log("files changed:",Object.keys(a).filter(k=>a[k]!==b[k]).join(","));
};
