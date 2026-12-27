import * as L from "./lib.mjs";
export default async(page,[f,key])=>{const F=`${L.FX}/main/${f}`;console.log(await L.go(page,"T2-main",f));
 await L.shot(page,"07-bnd-before");
 const starts=["Afterhead","Afterlist","Afterfig","Aftertab","Aftereq","Afterverb","Afterweird","Paraone","Lastpara"];
 const ends=["Afterhead text.","Itemtwo text","Afterlist text.","Afterfig text.","Aftertab text.","Aftereq text.","Afterverb text.","Afterweird text.","Paratwo joined text."];
 const orig=L.disk(F);
 for(const t of key==="Backspace"?starts:ends){
  await L.step(page,F,`${key} at ${key==="Backspace"?"start":"end"} of "${t}"`,async()=>{const s=await L.caretAny(page,t,key==="Backspace"?0:-1);await page.keyboard.press(key);await L.wait(page,250);const a=await L.sel(page);return {before:s?.at,after:a?.at,sel:a?.text};},{save:1700,snap:`07-${key}-${t.split(" ")[0]}`});
  if(L.disk(F)!==orig){await page.keyboard.press("Meta+z");await L.wait(page,2300);const ok=L.disk(F)===orig;console.log(ok?"undo: restored":"undo: NOT restored\n"+L.udiff(orig,L.disk(F)));if(!ok)return;}
  else {await page.keyboard.press("Escape");}
 }};
