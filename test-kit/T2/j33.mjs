import {readdirSync} from "node:fs";
export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);
 for(const f of ["word1.tex","structure.tex"]){await h.go2(page,f);await h.revive(page,"open");await h.tools(page);const before=new Set(readdirSync(h.F("")));
  const dl=page.waitForEvent("download",{timeout:14000}).catch(()=>null);
  await h.btn(page,"Document").click();await h.wait(page,400);await page.locator("[role=menuitem]:visible").filter({hasText:/^Export/}).click();await h.wait(page,400);await page.locator("[role=menuitem]:visible").filter({hasText:/^Word/}).click();
  await h.wait(page,2500);await h.shot(page,"25-word-"+f);console.log(f,"dialog:",await h.dlgText(page),"| toasts:",await h.toasts(page));
  const d=await dl;if(d){await d.saveAs(`${h.FX}/build/${f}.docx`);console.log("downloaded",d.suggestedFilename());}
  console.log("new files:",readdirSync(h.F("")).filter(x=>!before.has(x)).join(","));await h.shot(page,"25-word2-"+f);await h.esc(page);}
 await h.build(page,"26-structure-error");
 const vd=page.getByText(/View details/).first();if(await vd.isVisible().catch(()=>false)){await vd.click();await h.wait(page,900);await h.shot(page,"26-details");console.log("DETAILS",(await h.dlgText(page))||(await page.evaluate(()=>document.body.innerText)).split("\n").filter(x=>/tex|rror|arning/i.test(x)).slice(0,14).join(" | "));}
};
