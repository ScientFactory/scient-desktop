import * as L from "./lib.mjs"; const { log } = L; const files=process.argv.slice(2); L.reset(...files);
const eol=(b)=>({crlf:(b.toString("latin1").match(/\r\n/g)||[]).length,lf:(b.toString("latin1").match(/(?<!\r)\n/g)||[]).length,bom:b.slice(0,3).toString("hex")==="efbbbf",endsNL:b[b.length-1]===10});
// exact byte check: remove the inserted words from the new file and compare with pristine
const exact=(n)=>{ const s=L.fs.readFileSync(L.f(n)).toString("latin1").replace(" VIS","").replace(" SRC",""); return s===L.fs.readFileSync(L.pris(n)).toString("latin1"); };
await L.run({}, async ({ page }) => { let first=true;
  for(const n of files){ const crlf=n==="crlf.tex"; if(first) await L.open(page,"T7-main",n,"Visual"); else await L.another(page,n,"Visual"); first=false; await L.sleep(500);
    const t1=crlf?L.disk(L.pris(n)).split(/\r?\n/).find(l=>/^[A-Z][a-z ]{12,}/.test(l)).slice(0,20):"First paragraph alpha."; log(n,"start",JSON.stringify(eol(L.fs.readFileSync(L.pris(n))))); await L.clickEnd(page,t1); await page.keyboard.type(" VIS",{delay:20}); await L.sleep(400); await L.saved(page); log("after Visual",JSON.stringify(eol(L.fs.readFileSync(L.f(n)))),"exact",exact(n),await L.status(page));
    await L.mode(page,"Source"); const t2=crlf?t1:"Fourth paragraph delta."; await L.cmEnd(page,t2); await page.keyboard.type(" SRC",{delay:20}); await L.sleep(400); await L.saved(page); log("after Source",JSON.stringify(eol(L.fs.readFileSync(L.f(n)))),"exact",exact(n)); if(!exact(n)) log(JSON.stringify(L.disk(L.f(n)).slice(-300)));
    await page.keyboard.press("Enter"); await page.keyboard.type("newline"); await L.sleep(400); await L.saved(page); log("Enter in Source: line ends",JSON.stringify(L.disk(L.f(n)).match(/SRC(\r?\n)newline(\r?\n)?/)?.slice(1)),JSON.stringify(eol(L.fs.readFileSync(L.f(n)))));
    await L.mode(page,"Visual"); await L.clickEnd(page,t1); await page.keyboard.press("Enter"); await page.keyboard.type("para",{delay:20}); await L.sleep(400); await L.saved(page); log("Enter in Visual",JSON.stringify(eol(L.fs.readFileSync(L.f(n)))),JSON.stringify(L.disk(L.f(n)).match(/.{8}(\r?\n)+para.{4}/s)?.[0])); }
}, 85000);
