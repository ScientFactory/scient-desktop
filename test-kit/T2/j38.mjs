export default async(page)=>{const h=await import("./h.mjs?"+Date.now());await h.esc(page);
 for(const [f,t] of [["unk.tex","Second line"],["mess1.tex","Aeight"],["ed4.tex","Indented alpha"],["structure.tex","Text after a run-in"]]){await h.go2(page,f);await h.revive(page,"open");
 await h.S(page,h.F(f),f+": type in the paragraph with an unknown command",async()=>{const s=await h.caretAny(page,t,-1);await page.keyboard.type("X");return s;},{save:1500,snap:"29-unk-"+f});}
};
