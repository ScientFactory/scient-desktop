export default async(page)=>{const h=await import("./h.mjs?"+Date.now());const F=h.F("move1.tex");await h.sidebar(page);
 const orig=h.disk(F);
 for(const b of ["Move Setone down","Move Settwo down","Move Cmdfour up","Move Fivelast down"]){
  const before=h.disk(F);
  await h.step(page,F,b,async()=>{await h.btn(page,b).click();},{save:2000,snap:"09-"+b.replace(/ /g,"_")});
  if(h.disk(F)!==before){await page.keyboard.press("Meta+z");await h.wait(page,2200);console.log("undo with focus on the move button:",h.disk(F)===before?"restored":"not restored");
   if(h.disk(F)!==before){await h.tools(page);await h.btn(page,"Undo").click().catch(e=>console.log("no Undo button"));await h.wait(page,2200);console.log("toolbar Undo:",h.disk(F)===before?"restored":"not restored");}}
 }
 // leave the reviewed move in place for the PDF comparison
 if(h.disk(F)===orig){await h.btn(page,"Move Setone down").click();await h.wait(page,2500);}
 // outline click jumps?
 await page.locator("button",{hasText:/^Sixend$/}).first().click();await h.wait(page,900);await h.shot(page,"09-jump");console.log("jump",JSON.stringify(await h.sel(page)));
};
