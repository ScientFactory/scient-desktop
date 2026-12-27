import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex","note.md");
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-main", "simple.tex", "Visual");
  await L.clickEnd(page, "First paragraph alpha.");
  await page.keyboard.type(" ONE", { delay: 30 });
  L.outside("simple.tex","paragraph omega.","paragraph omega. OUTSIDE");
  await L.sleep(1500); 
  await page.getByText("The source changed elsewhere", {exact:false}).first().click(); await L.sleep(700); await L.shot(page,"02-msg-open");
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"Open Source"}).last().click(); await L.sleep(2000);
  await L.state(page,"open source"); await L.shot(page,"02-source"); log("src", await L.stext(page)); 
  // type in Source now
  await L.cmEnd(page,"Fourth paragraph delta."); await page.keyboard.type(" SRC",{delay:30}); await L.sleep(3000);
  await L.state(page,"typed in source"); log("disk", L.d("simple.tex"));
  await L.mode(page,"Visual"); await L.state(page,"back in Visual"); await L.shot(page,"02-back-visual"); log(await L.vtext(page)); log(await L.vstate(page));
  log((await L.buttons(page)).slice(17));
}, 70000);
