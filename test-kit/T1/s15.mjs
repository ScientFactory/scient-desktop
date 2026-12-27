import * as L from "./lib.mjs"; const { log } = L; const F=L.f("simple.tex");
L.reset("simple.tex"); const same=()=>Buffer.compare(L.fs.readFileSync(F),L.fs.readFileSync(L.pris("simple.tex")))===0;
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Visual"); const k=(x)=>page.keyboard.press(x);
  const u=async(tag)=>{ await L.sleep(500); await L.saved(page,4000); log(tag,"|",L.d("simple.tex"),"| same:",same(),"|",await L.status(page)); };
  // a) visual type/undo/redo
  await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:30}); await u("a type V"); await k("Meta+z"); await u("a undo V"); await k("Meta+Shift+z"); await u("a redo V");
  // b) to Source, undo there
  await L.mode(page,"Source"); await page.locator("diffs-container [data-line]").first().click(); await k("Meta+z"); await u("b undo of V edit in Source"); await L.state(page,"b"); await k("Meta+Shift+z"); await u("b redo in Source");
  // c) type in Source, undo in Source, redo
  await L.cmEnd(page,"Fourth paragraph delta."); await page.keyboard.type(" SRC",{delay:30}); await u("c type S"); await k("Meta+z"); await u("c undo S"); await k("Meta+Shift+z"); await u("c redo S");
  // d) to Visual, undo there
  await L.mode(page,"Visual"); await L.clickEnd(page,"Closing paragraph omega."); await k("Meta+z"); await u("d undo S edit in Visual"); await k("Meta+z"); await u("d undo V edit"); await L.state(page,"d"); 
  await k("Meta+z"); await u("d extra undo"); await k("Meta+Shift+z"); await u("d redo1"); await k("Meta+Shift+z"); await u("d redo2"); await L.shot(page,"15-end");
}, 65000);
