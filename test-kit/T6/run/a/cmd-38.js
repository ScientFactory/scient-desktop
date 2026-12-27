await page.getByRole("button",{name:"Cancel",exact:true}).first().click().catch(()=>{}); await page.getByRole("button",{name:"Close review",exact:true}).click().catch(()=>{});
reset("edge/review.tex","review.tex"); await open2(page,"T6-edge","review.tex"); await settle(page);
const P=FX+"edge/review.tex"; const sample=async(tag,mode)=>{ // in-page observer at 50ms
 await page.evaluate(()=>{ window.__s=[]; const t0=performance.now(); let last=""; window.__i=setInterval(()=>{ const e=document.querySelector("[aria-label^='File status']"); const k=(e?.innerText||"?").trim()+" | "+(e?.getAttribute("aria-label")||"").slice(13,60)+" | "+getComputedStyle(e||document.body).color; if(k!==last){ window.__s.push([Math.round(performance.now()-t0),k]); last=k; } },25); });
 const t0=Date.now(); const typed=[]; for (let b=1;b<=4;b++){ const tx=" w"+b; await page.keyboard.type(tx,{delay:60}); typed.push(Date.now()-t0); for(let j=0;j<4;j++){ if(b<=2&&mode==="shots") await page.screenshot({path:SH+`40-${tag}-b${b}-${j}.png`,clip:{x:960,y:44,width:540,height:80}}); await sleep(mode==="shots"?120:300);} if(b===2) await sleep(900); }
 await sleep(1500); const s=await page.evaluate(()=>{clearInterval(window.__i); return window.__s;}); log(tag,"bursts end at",typed.join(","),"\n  "+s.map(x=>x.join(" ")).join("\n  ")); };
await vis(page,"Closing words").click(); await page.keyboard.press("Meta+ArrowRight"); await sample("visual","shots");
await setMode(page,"Source"); await page.locator(".cm-line").filter({hasText:"Text between"}).first().click(); await page.keyboard.press("Meta+ArrowRight"); await sample("source","shots");
log(diff("edge/review.tex","review.tex"));
