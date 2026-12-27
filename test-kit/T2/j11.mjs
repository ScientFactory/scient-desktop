export default async(page,[f="mess1.tex"])=>{const h=await import("./h.mjs?"+Date.now());const F=h.F(f);console.log(await h.go2(page,f));await h.shot(page,"12-mess");
 for(const t of ["Aone","Atwo","Athree","Afour","Afive","Asix","Aseven","Aeight","Anine","Aten","Aeleven","Atwelve","Athirteen"])
  await h.step(page,F,"type at "+t,async()=>{await h.caretAny(page,t,-1);await page.keyboard.type("X");},{save:1700});
 for(const [t,l] of [["second line after comment.","Afive"],["second line after comment line.","Asix"]])
  await h.step(page,F,"Enter before second source line of "+l,async()=>{await h.caretAny(page,t,0);await page.keyboard.press("Enter");},{save:1700});
};
