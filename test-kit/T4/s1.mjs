import { run, open, shot, wait, log, maths, clickMath, focused, report, F, reset, fs } from "./lib.mjs";
reset("macros.tex"); const f=F("macros.tex"), b=fs.readFileSync(f,"utf8");
await run({}, async ({ page }) => {
  await open(page, "T4-main", "macros.tex", 5000);
  log(JSON.stringify((await maths(page)).map(m=>[m.i,m.kind,m.src,m.text])));
  await clickMath(page,1,0.4); log(JSON.stringify(await focused(page)));
  const pos=[]; for(let k=0;k<8;k++){await page.keyboard.press("ArrowRight"); await wait(page,120); const q=await focused(page); pos.push(q.pos===undefined?q:[q.pos,q.before]);} log(JSON.stringify(pos));
  await clickMath(page,1,0.32); log(JSON.stringify(await focused(page)));
  await page.keyboard.type("7"); await report(page,"typed 7 in pair",f,b);
  await shot(page,"s1");
}, 70000);
