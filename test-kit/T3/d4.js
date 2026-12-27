const put=async(id,label,items,src="text")=>{ await reset(page,state,src); await setClip(page,items); await caret(page,"echo foxtrot golf.",18); await keys(page,"Meta+v"); await saved(page,src); log(`${label}${change(src,id)}\n   CRs ${(get(src).match(/\r/g)||[]).length} note ${await note(page)}`); };
await put("p-lf-mix","LF: one/two/blank/three math/four",{"text/plain":" one\ntwo\n\nthree $x^2$\nfour"});
await put("p-crlf-plain","CRLF plain only",{"text/plain":" one\r\ntwo\r\n\r\nthree\r\nfour"});
await put("p-crlf-math","CRLF one para with math",{"text/plain":" one $x^2$\r\nfour"});
await put("p-lf-math","LF one para with math",{"text/plain":" one $x^2$\nfour"});
await put("p-crlf-2p","CRLF two paras with math",{"text/plain":" one $x^2$\r\n\r\nfour"});
await put("p-lf-2p","LF two paras with math",{"text/plain":" one $x^2$\n\nfour"});
