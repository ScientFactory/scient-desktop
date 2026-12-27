const SHOT=["g-fig-down","g-eq-right"]; const CASES=[["g-fig-right",1,["End","ArrowRight"],"T"],["g-eq-right",2,["End","ArrowRight"],"T"],["g-fig-down",1,["ArrowDown"],"T"],["g-table-down",4,["ArrowDown"],"T"],["g-list-left",0,["Home","ArrowLeft"],"T"],["g-eq-left",3,["Home","ArrowLeft"],"T"],["g-table-tab",4,["Tab"],"T"],["g-fig-esc2",1,["Escape","Escape"],"T"],["g-fig-esc-down",1,["Escape","ArrowDown"],"T"],["g-fig-esc-right",1,["Escape","ArrowRight"],"T"]];
for (const [id,n,ks,typed] of CASES) { try {
  const r=await reset(page,state,"structure"); await clickEq(page,n);
  const s0=await sel(page); await keys(page,...ks); await wait(page,150); const s1=await sel(page);
  if(SHOT.includes(id)) await shot(page,id+"-before");
  if(typed) await type(page,typed);
  const st=await saved(page,"structure"); if(SHOT.includes(id)) await shot(page,id+"-after");
  log(`--- ${id}: eq${n} [${ks}] type "${typed}" (${r})\n   start ${brief(s0)}\n   then  ${brief(s1)} | ${st}${change("structure",id)}\n   notice: ${(await notices(page)).filter(x=>x!=="Saved").join(" / ")}`);
} catch(e){log(id,"ERR",String(e).slice(0,300));} }
