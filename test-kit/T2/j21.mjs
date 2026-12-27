export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);await h.revive(page,"start");const d=h.dlg(page);const ic=d.getByRole("button",{name:"Insert citation",exact:true});
 await h.caretAny(page,"Citehere",-1);await h.insertMenu(page,/^References/,/^Citation/);const out=[];
 for(const r of ["amp","dollar","hash","tilde","caret","under","plus","apos","star","ads"]){const b=d.locator("button",{hasText:"Title "+r}).first();await b.click();await h.wait(page,150);out.push(r+": "+(await ic.isDisabled()?"DISABLED":"enabled"));if(r==="amp")await h.shot(page,"17-cite-amp");await b.click();await h.wait(page,100);}
 console.log("PICK then Insert citation:",out.join(" | "));await h.esc(page);
 console.log(await h.go2(page,"multi/main.tex",{settle:3500}));await h.revive(page,"open multi");await h.sidebar(page);await h.shot(page,"18-multi");
 console.log("VISUAL TEXT",(await h.visual(page).innerText()).replace(/\n+/g," / ").slice(0,1800));
 await h.tools(page);await h.caretAny(page,"Opening text",-1);await h.insertMenu(page,/^References/,/^Citation/);
 console.log("MULTI DIALOG",(await h.dlgText(page)));await h.shot(page,"18-multi-cite");
 const b2=d.locator("button",{hasText:/Duplicate key, first/}).first();console.log("dup row disabled:",await b2.isDisabled().catch(e=>"no row"));
 const inp=d.locator("input").last();const o=[];for(const k of ["dup2001","smith&jones2020","under_score:2021","missing2099"]){await inp.fill(k);await h.wait(page,150);o.push(k+": "+(await d.getByRole("button",{name:"Insert",exact:true}).isDisabled()?"DISABLED":"enabled"));}console.log("TYPE",o.join(" | "));
 await h.esc(page);await h.insertMenu(page,/^References/,/^Cross/);console.log("REF",await h.dlgText(page));await h.esc(page);
};
