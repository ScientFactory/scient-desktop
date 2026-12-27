export default async(page)=>{const h=await import("./h.mjs?"+Date.now());
 for(const f of ["mvA","mvB","mvC","mvD"]){const F=h.F(f+".tex");console.log("\n==== "+await h.go2(page,f+".tex",{settle:2000}));await h.sidebar(page);const orig=h.disk(F);
  await h.step(page,F,f+" Move Setone down",async()=>{await h.btn(page,"Move Setone down").click();},{save:2500,snap:"10-"+f});
  if(f==="mvD"&&h.disk(F)!==orig){await page.keyboard.press("Meta+z");await h.wait(page,2300);console.log("undo by keyboard right after the arrow:",h.disk(F)===orig);if(h.disk(F)!==orig){await h.tools(page);await h.btn(page,"Undo").click();await h.wait(page,2300);console.log("toolbar undo:",h.disk(F)===orig);}}
 }};
