export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);console.log(await h.go2(page,"find1.tex"));await h.revive(page,"open");await h.shot(page,"20-find-page");
 const box=page.getByLabel("Search Document").first();
 const cnt=async()=>page.evaluate(()=>{const i=document.querySelector("[aria-label='Search Document']");let n=i;for(let k=0;k<5;k++)n=n.parentElement;return n.innerText.replace(/\n+/g," ").slice(0,120);});
 const words=["significant","statistically significant","significant result","italic phrase","codeword","linkedword","Source broken","café","1–2","mathword","Footnoteneedle","Cellneedle","Captionneedle","verbneedle","שלום עולם","Heading needle","Replaceme"];
 for(const m of ["Visual","Source"]){await h.setMode(page,m);await h.wait(page,800);if(m==="Source"){await page.keyboard.press("Escape");}
  const out=[];for(const w of words){await box.click();await box.fill(w);await h.wait(page,450);out.push(`${w} => ${await cnt()}`);}console.log("FIND in "+m+"\n"+out.join("\n"));await h.shot(page,"20-find-"+m);await box.fill("");}
 await h.setMode(page,"Visual");
};
