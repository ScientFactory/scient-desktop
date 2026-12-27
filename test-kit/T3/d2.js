const EQ="\\begin{equation}\nz = 1\n\\end{equation}";
const put=async(id,label,go,items,after)=>{ await reset(page,state,"text"); await setClip(page,items); await go(); await keys(page,"Meta+v"); await wait(page,300); const s=await sel(page); if(after) await type(page,after,15); await saved(page,"text"); log(`${label}\n   after paste: ${brief(s)}${change("text",id)}\n   note ${await note(page)}`); };
await put("p-eq-end","equation at paragraph end + abc",async()=>{await caret(page,"echo foxtrot golf.",18)},{"text/plain":EQ},"abc"); await shot(page,"p-eq-end");
await put("p-eq-mid","equation mid-word + abc",async()=>{await caret(page,"charlie",3)},{"text/plain":EQ},"abc");
await put("p-eq-empty","equation on empty line + abc",async()=>{await caret(page,"echo foxtrot golf.",18); await keys(page,"Enter")},{"text/plain":EQ},"abc");
await put("p-crlf","CRLF text into LF file",async()=>{await caret(page,"echo foxtrot golf.",18)},{"text/plain":" one\r\ntwo\r\n\r\nthree $x^2$\r\nfour"},"");
log("CR bytes in LF file:",(get("text").match(/\r/g)||[]).length);
await put("p-crlf-eq","CRLF equation into LF file",async()=>{await caret(page,"echo foxtrot golf.",18)},{"text/plain":"Words here.\r\n\\begin{equation}\r\nz = 1\r\n\\end{equation}\r\nMore."},"");
log("CR bytes in LF file:",(get("text").match(/\r/g)||[]).length);
