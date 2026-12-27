const put=async(id,label,t)=>{ await reset(page,state,"text"); await setClip(page,{"text/plain":t}); await caret(page,"target text.",12); await keys(page,"Meta+v"); await saved(page,"text"); log(`${label} ${JSON.stringify(t)}${change("text",id)}  | ${await note(page)}`); };
await put("n1","no backslash"," 50% of A&B a_b #1 {x} ~ ^ <> end");
await put("n2","percent"," 50% of cases end");
await put("n3","windows path"," see C:\\temp\\data_1 50% & more");
await put("n4","one backslash mid"," a\\b 100% sure");
await put("n5","regex"," match \\d+ 5% of a_b");
await put("n6","email/url"," https://x.org/a_b?c=1&d=2#e 5%");
await put("n7","braces only"," {x} y");
await put("n8","code"," f(a_b) = c^2; #define X");
