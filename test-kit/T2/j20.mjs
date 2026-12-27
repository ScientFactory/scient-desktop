export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);
 const F=h.F("keys/keys.tex");const d=h.dlg(page);const ins=d.getByRole("button",{name:"Insert",exact:true});
 const base=(await h.dlgText(page));
 await h.caretAny(page,"Citehere",-1);await h.insertMenu(page,/^References/,/^Citation/);
 const rows=["amp","dollar","hash","tilde","caret","under","colon","dash","dot","plus","slash","paren","apos","star","ads"];const out=[];
 for(const r of rows){const b=d.locator("button",{hasText:"Title "+r}).first();await b.click();await h.wait(page,200);const v=await d.locator("input").last().inputValue();const dis=await ins.isDisabled();if(r==="amp"){await h.shot(page,"17-cite-amp");console.log("amp picked:",(await h.dlgText(page)).slice(-300));}out.push(`${r}: Insert ${dis?"DISABLED":"enabled"} field=${v}`);await b.click();await h.wait(page,120);}
 console.log("PICKING\n"+out.join("\n"));
 const inp=d.locator("input").last();const o2=[];
 for(const k of ["ka&b1","kb$c2","kc#d3","kd~e4","ke^f5","kf_g6","kg:h7","kh-i8","ki.j9","2019A&A...629A..54U","notinbib","kf_g6,kg:h7","kf_g6, kg:h7","a{b","a%b"]){await inp.fill(k);await h.wait(page,200);const t=await h.dlgText(page);o2.push(`${k}: Insert ${await ins.isDisabled()?"DISABLED":"enabled"} ${/[^/]*(missing|unknown|not found|invalid|no entry|duplicate|cannot)[^/]*/i.exec(t)?.[0]??""}`);}
 console.log("TYPING\n"+o2.join("\n"));await h.shot(page,"17-cite-typed");
 await h.S(page,F,"insert two typed keys",async()=>{await inp.fill("kf_g6, kg:h7");await h.wait(page,200);await ins.click();},{snap:"17-cited"});
 await h.esc(page);await h.caretAny(page,"Refhere",-1);await h.insertMenu(page,/^References/,/^Cross/);const o3=[];const ri=d.locator("input").last();
 for(const k of ["sec:keys","res:sub-1.a","step:2","eq:odd_label-1.b","later:label","a&b"]){await ri.fill(k);await h.wait(page,200);o3.push(`${k}: Insert ${await ins.isDisabled()?"DISABLED":"enabled"}`);}
 console.log("REF TYPING\n"+o3.join("\n"));await ri.fill("res:sub-1.a");await h.wait(page,200);await h.shot(page,"17-ref-typed");console.log(await h.dlgText(page));
 await h.S(page,F,"insert ref to equation",async()=>{await ri.fill("eq:odd_label-1.b");await h.wait(page,200);await ins.click();});await h.esc(page);
};
