import * as L from "./lib.mjs";
export default async(page)=>{ // state of the failed document; then retry
 await L.shot(page,"08-fail-state");console.log(await L.toasts(page));
 const r=page.getByText("Retry opening document").first();if(await r.isVisible().catch(()=>false)){await r.click();await L.wait(page,3500);await L.shot(page,"08-after-retry");console.log("after retry:",await L.toasts(page));
 const F=`${L.FX}/main/bnd3.tex`;const b=L.disk(F);await L.caretAny(page,"Paraone",3);await page.keyboard.press("Meta+z");await L.wait(page,2500);console.log("undo after retry:",L.udiff(b,L.disk(F)));}
};
