import * as X from "./x.mjs"; const { log } = X;
await X.run({}, async ({ page }) => { let first = true;
 for (const n of ["lf2.tex", "crlf2.tex"]) { await X.next(page, n, "Visual"); if (first) { await X.big(page); await X.tools(page); first = false; }
  const S = async (name, fn) => { await X.step(page, n, n + " " + name, fn, 900); }; const end = (t) => X.click(page, t, { end: true });
  await S("list item", async () => { await end("Two"); await X.key(page, "Enter"); await X.type(page, "Three"); });
  await S("row below, type", async () => { await X.click(page, "Beta"); await X.menu(page, "Rows & columns", /^Rows/, /below/i); await X.key(page, "ArrowDown"); await X.type(page, "Gamma"); });
  await S("display equation", async () => { await end("Closing paragraph here."); await X.menu(page, "Math", /^Display math/); }); await S("type in it", async () => { await X.type(page, "z+1"); }); await X.shot(page, "b02-" + n);
  await S("Escape, and wait", async () => { await X.key(page, "Escape"); await X.sleep(700); }); log(JSON.stringify(X.disk(X.f(n)).slice(-90)), JSON.stringify(X.eol(X.f(n))));
  if (n === "crlf2.tex") { await page.getByRole("button", { name: "PDF", exact: true }).first().click(); await X.sleep(7000); log("PDF", JSON.stringify(await X.notices(page))); await X.shot(page, "b02-pdf"); }
 }
}, 85000);
