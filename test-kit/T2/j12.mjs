export default async(page,[f="mess2.tex"])=>{const h=await import("./h.mjs?"+Date.now());const F=h.F(f);console.log(await h.go2(page,f));await h.revive(page,"open");await h.shot(page,"12-mess");
 for(const t of ["Aten","Aeleven","Atwelve","Athirteen"]) await h.S(page,F,"type at "+t,async()=>{await h.caretAny(page,t,-1);await page.keyboard.type("X");});
 for(const [t,l] of [["second line after comment.","Afive"],["second line after comment line.","Asix"],["line.","Aone"]])
  await h.S(page,F,"Enter before second source line of "+l,async()=>{await h.caretAny(page,t,0);await page.keyboard.press("Enter");});
 await h.S(page,F,"join Aseven to Asix (Backspace)",async()=>{await h.caretAny(page,"Aseven",0);await page.keyboard.press("Backspace");});
};
