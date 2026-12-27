const SHOT=["f-fig","f-table"]; const CASES=[["f-fig",1,["Escape"],"T"],["f-eq",2,["Escape"],"T"],["f-table",4,["Escape"],"T"],["f-fig-ent",1,["Escape","Enter"],"T"],["f-fig-bs",1,["Escape","Backspace"],""],["f-table-del",4,["Escape","Delete"],""],["f-table-ent",4,["Enter"],"T"],["f-table-right",4,["End","ArrowRight"],"T"],["f-list-right",0,["End","ArrowRight"],"T"]];
for (const [id,n,ks,typed] of CASES) { try {
  const r=await reset(page,state,"structure"); await clickEq(page,n);
  const s0=await sel(page); await keys(page,...ks); await wait(page,150); const s1=await sel(page);
  if(SHOT.includes(id)) await shot(page,id+"-before");
  if(typed) await type(page,typed);
  const st=await saved(page,"structure"); if(SHOT.includes(id)) await shot(page,id+"-after");
  log(`--- ${id}: eq${n} [${ks}] type "${typed}" (${r})\n   start ${brief(s0)}\n   then  ${brief(s1)} | ${st}${change("structure",id)}\n   notice: ${(await notices(page)).filter(x=>x!=="Saved").join(" / ")}`);
} catch(e){log(id,"ERR",String(e).slice(0,300));} }
