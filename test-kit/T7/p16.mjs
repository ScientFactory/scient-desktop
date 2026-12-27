// byte properties through Visual and Source edits. args: files
import * as L from "./lib.mjs"; const { log } = L; const rd=(p)=>L.fs.readFileSync(p); 
const eol=(b)=>{ const s=b.toString("latin1"); return `crlf ${(s.match(/\r\n/g)||[]).length} lf ${(s.match(/(?<!\r)\n/g)||[]).length} bom ${b.slice(0,3).toString("hex")==="efbbbf"} endsNL ${b[b.length-1]===10}`; };
await L.run({}, async ({ page }) => { for(const n of process.argv.slice(2)){ const F=L.f(n), P=L.pris(n); await L.next(page,n,"Visual"); const txt=L.disk(P).split(/\r?\n/); const t1=(txt.find(l=>/^First paragraph/.test(l))||txt.find(l=>/^[A-Z][a-z ]{12,}/.test(l))).slice(0,20);
  const exact=(w)=>{ let s=rd(F).toString("latin1"); for(const x of w) s=s.replace(x,""); return s===rd(P).toString("latin1"); };
  log("==",n,"start:",eol(rd(P))); await L.clickEnd(page,t1); await page.keyboard.type(" VIS",{delay:20}); await L.sleep(300); await L.saved(page,4000); log("  Visual word:",eol(rd(F)),"| rest unchanged",exact([" VIS"]));
  await L.mode(page,"Source"); await L.cmEnd(page,t1); await page.keyboard.type(" SRC",{delay:20}); await L.sleep(300); await L.saved(page,4000); log("  Source word:",eol(rd(F)),"| rest unchanged",exact([" VIS"," SRC"])); 
  await page.keyboard.press("Enter"); await page.keyboard.type("newline"); await L.sleep(300); await L.saved(page,4000); log("  Enter in Source writes",JSON.stringify(rd(F).toString("latin1").match(/SRC(\r?\n)newline(\r?\n)?/)?.slice(1)));
  await L.mode(page,"Visual"); await L.clickEnd(page,"newline"); await page.keyboard.press("Enter"); await page.keyboard.type("para",{delay:20}); await L.sleep(300); await L.saved(page,4000); log("  Enter in Visual writes",JSON.stringify(rd(F).toString("latin1").match(/newline(\s+)para(\s*)/)?.slice(1)),eol(rd(F)),"|",await L.status(page)); }
}, 88000);
