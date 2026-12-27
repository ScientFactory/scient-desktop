import * as L from "./lib.mjs";
export default async(page)=>{const F=`${L.FX}/main/label1.tex`;console.log(await L.go(page,"T2-main","label1.tex"));
 for(const h of ["Alphahead","Betahead","Gammahead","Deltahead"]) await L.step(page,F,"Enter at end + type, "+h,async()=>{await L.caretAny(page,h,2);await page.keyboard.press("Meta+ArrowRight");const s=await L.sel(page);await page.keyboard.press("Enter");await L.wait(page,300);await page.keyboard.type("Newtext",{delay:40});return s;},{save:2200,snap:"06-"+h});
 await L.step(page,F,"mid-heading Enter",async()=>{await L.caretAny(page,"Epshead",3);await page.keyboard.press("Enter");return L.sel(page)},{save:1500,snap:"06-midhead"});
};
