const T=async(id,label,t,delay=20)=>{ await reset(page,state,"text"); await caret(page,"target text.",12); await type(page,t,delay); await saved(page,"text"); const v=await page.evaluate(()=>[...document.querySelectorAll(".scient-latex-visual-document > p")].map(p=>p.innerText).find(x=>x.startsWith("Paragraph three"))); log(`${label} ${JSON.stringify(t)}${change("text",id)}\n   shown ${JSON.stringify(v)} | ${await note(page)}`); };
await T("s-quotes","quotes",` "double" 'single' it's`);
await T("s-dash","dashes"," a - b -- c --- d ...");
await T("s-spec","specials"," 50% A&B a_b #1 {x} ~ ^ <>");
await T("s-bs","backslash"," a\\b c");
await T("s-dollar","dollar"," cost $5 and");
await T("s-uni","unicode"," nb\u00a0sp café naïve Å ß שלום 😀 – — “q” €");
await T("s-fast","fast typing, no delay"," The quick brown fox jumps over the lazy dog and keeps on running through the field for a long while.",0);
await shot(page,"s-fast");
