import * as L from "./lib2.mjs"; const E = `${L.FX}/edge`;
const { browser, page, errors } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, "T5-edge", "crlf-umap.tex", 25000); console.log("start", L.eol(`${E}/crlf-umap.tex`));
await L.tell(page, "visual word", E, () => L.typeAfter(page, "This paper is laid", " VIS"));
await L.tell(page, "visual Enter", E, async () => { await page.keyboard.press("Enter"); await page.keyboard.type("Split here "); });
await L.tell(page, "visual heading", E, () => L.typeAfter(page, "Theoretical Foundations", " H"));
await L.setMode(page, "Source"); await page.waitForTimeout(1500);
await L.tell(page, "source", E, async () => { await L.src(page, "documentclass", " % note"); await page.keyboard.press("Enter"); await page.keyboard.type("% second"); });
console.log("end", L.eol(`${E}/crlf-umap.tex`), JSON.stringify(L.errs(errors))); await L.close(browser);
