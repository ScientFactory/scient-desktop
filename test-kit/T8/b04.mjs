import * as X from "./x.mjs"; const { log } = X;
await X.run({}, async ({ page }) => { let first = true;
 for (const n of ["crlf2.tex", "mixed.tex", "mixed.tex:V"]) { const [file, v] = n.split(":"); const V = v ? "Visual" : "Source"; const e = () => JSON.stringify(X.eol(X.f(file)));
  if (v) X.fs.copyFileSync(X.pris("mixed.tex"), X.pris("mixed2.tex")); const g = v ? "mixed2.tex" : file; await X.next(page, g, V); if (first) { await X.big(page); await X.tools(page); first = false; } log("==", g, V, JSON.stringify(X.eol(X.f(g))));
  const S = async (name, fn) => { await X.step(page, g, name, fn, 900); log("     ", JSON.stringify(X.eol(X.f(g)))); };
  const end = async (t) => { if (v) await X.click(page, t, { end: true }); else { await X.cmEnd(page, t); await X.key(page, "Meta+ArrowRight"); } };
  await S("type", async () => { await end(v ? "First paragraph" : "First paragraph on"); await X.type(page, " Typed"); });
  await S("Enter + text", async () => { await end(v ? "Closing paragraph here." : "Closing paragraph"); await X.key(page, "Enter", v ? 1 : 2); await X.type(page, "New one."); });
  await S("list item", async () => { await end("Two"); await X.key(page, "Enter"); await X.type(page, v ? "Three" : "\\item Three"); });
  await S("table row", async () => { if (v) { await X.click(page, "Beta"); await X.menu(page, "Rows & columns", /^Rows/, /below/i); } else { await end("Beta"); await X.key(page, "Enter"); await X.type(page, "Gamma & 3 \\\\"); } });
  await S("paste two paragraphs", async () => { await end(v ? "New one." : "New one."); await X.paste(page, " P one.\n\nP two."); });
  await S("paste CRLF text", async () => { await X.paste(page, " W one.\r\n\r\nW two."); });
  if (v) { const a = X.fs.readFileSync(X.pris("mixed.tex"), "latin1").split("\n"), b = X.fs.readFileSync(X.f(g), "latin1").split("\n"); log("mixed lines", JSON.stringify(b)); } else X.fs.copyFileSync(X.f(g), X.FX + "main/after-src-" + g + ".txt");
  const last = X.disk(X.f(g)); await S("undo all", async () => { await X.key(page, "Meta+z", 25); }); log("undo ->", X.dn(g)); await S("redo all", async () => { await X.key(page, "Meta+Shift+z", 25); }); log("redo same:", X.disk(X.f(g)) === last); }
}, 100000);
