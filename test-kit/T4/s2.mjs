import { run, open, shot, wait, log, maths, clickMath, focused, report, F, reset, fs, setMode } from "./lib.mjs";
reset("macros.tex"); const f=F("macros.tex"), b=fs.readFileSync(f,"utf8");
await run({}, async ({ page }) => {
  await open(page, "T4-main", "macros.tex", 4000);
  await clickMath(page,1,0.4); await page.keyboard.type("7"); await report(page,"1: typed 7 in pair",f,b,3000);
  const b1=fs.readFileSync(f,"utf8");
  for(let i=8;i<=18;i++) await clickMath(page,i,0.5,0.5,350);
  await wait(page,1200); log("live fields", (await maths(page)).filter(m=>m.live!==null).map(m=>m.i).join());
  await clickMath(page,1,0.4); log("return", JSON.stringify(await focused(page)));
  await page.keyboard.type("8"); await report(page,"2: typed 8 after return (3s)",f,b1,3000); await shot(page,"s2-lost-a"+(process.argv[2]||""));
  await wait(page,7000); await report(page,"3: +10s",f,b1,100);
  await page.keyboard.type("9"); await report(page,"4: typed 9 more",f,b1,3000);
  // leave the field and look
  await page.keyboard.press("Escape"); await wait(page,500);
  await page.locator(".ProseMirror p").first().click({position:{x:5,y:5}}); await report(page,"5: after leaving",f,b1,1500);
  log(JSON.stringify((await maths(page))[1])); await shot(page,"s2-lost-b"+(process.argv[2]||""));
  await setMode(page,"Source"); await wait(page,1000); log("Source line:", await page.locator(".cm-line").filter({hasText:"Ratio"}).first().innerText());
  await setMode(page,"Visual"); await wait(page,3000); log("back in Visual", JSON.stringify((await maths(page))[1])); await shot(page,"s2-lost-c"+(process.argv[2]||""));
}, 90000);
