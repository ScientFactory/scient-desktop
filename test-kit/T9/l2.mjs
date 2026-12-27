// who calls focus on the math field after the label field is clicked: stack of focus()
import * as M from "./m.mjs"; const { log } = M; const n = "lab6.tex";
await M.run({}, async ({ page }) => { await M.start(page, n); await M.clickM(page, 0, "d"); await M.sleep(600);
 await page.evaluate(() => { window.__st = []; const o = HTMLElement.prototype.focus; HTMLElement.prototype.focus = function (...a) { window.__st.push(this.tagName + "." + String(this.className).slice(0, 25) + "\n" + new Error().stack.split("\n").slice(2, 12).join("\n")); return o.apply(this, a); }; });
 const ta = page.getByRole("textbox", { name: "Equation reference label" }).filter({ visible: true }).last(); await ta.click(); await M.sleep(700); await page.evaluate(() => { window.__st.push("==== second"); }); await ta.click(); await M.sleep(500); log((await page.evaluate(() => window.__st)).join("\n--\n").replace(/http:\/\/127[^ )]*\/(src|node_modules)\//g, "$1/").replace(/\?[tv]=[0-9a-f]+/g, "").slice(0, 5000));
}, 60000);
