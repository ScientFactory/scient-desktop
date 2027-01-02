// Apply only to the disposable CI harness, after both production builds are complete.
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
let source = readFileSync(file, "utf8");
function before(marker, code) {
  if (source.split(marker).length !== 2) throw Error("Unexpected harness: " + marker);
  source = source.replace(marker, () => code + "\n  " + marker);
}
before("import * as NodeHttp from", 'import { beginProbe } from "./phase-probe.mjs";');
before(
  'await page.goto(url, { waitUntil: "commit" });',
  'const finishLoad = await beginProbe(page, (threadId ? "thread-" : "home-") + cache);',
);
before("return { ...timing, ...network,", "await finishLoad(timing);");
before(
  'yield* browserPromise("press", async () => {',
  'const finishClick = mode.kind === "measure" ? yield* browserPromise("profile click", () => beginProbe(page, "switch-" + name + "-" + mode.round)) : undefined;',
);
before(
  'if (mode.kind === "trace") yield* mark(page, END_LABEL);',
  'if (finishClick) yield* browserPromise("record click", () => finishClick());',
);
before(
  "yield* browserPromise(`${name} ${step}`, act).pipe(",
  'const finishWheel = mode.kind === "measure" && name === "scroll-long" ? yield* browserPromise("profile scroll", () => beginProbe(h.page, "scroll-" + mode.round)) : undefined;',
);
before(
  'if (mode.kind === "trace") yield* mark(h.page, END_LABEL);',
  'if (finishWheel) yield* browserPromise("record scroll", () => finishWheel());',
);
before(
  "const startedAt = yield* nowMs;\n  const before = yield* read;",
  'const finishIdle = yield* browserPromise("profile streaming", () => beginProbe(h.page, label));',
);
before(
  "const renders = yield* stopRenders(h, `idle:",
  'yield* browserPromise("record streaming", () => finishIdle());',
);
function replace(marker, code) {
  if (source.split(marker).length !== 2) throw Error("Unexpected harness: " + marker);
  source = source.replace(marker, () => code);
}
replace(
  'await page.getByRole("button", { name: "Add panel surface" }).click();',
  `const newTab = page.locator("[data-right-panel-tabbar]").getByRole("button", { name: "New tab", exact: true });
   if (await newTab.isVisible()) {
     await newTab.click();
     const launcher = page.locator("[data-scient-launcher]:visible").first();
     await launcher.waitFor();
     const diff = launcher.getByRole("button", {name: "Diff", exact: true});
     if (!(await diff.isVisible())) await launcher.getByRole("button", {name: /^More/}).click();
     await diff.click();
   } else {
     await page.getByRole("button", { name: "Add panel surface" }).click();`,
);
replace(
  'await page.getByRole("menuitem", { name: /^Diff/ }).first().click({ timeout: 10_000 });',
  `await page.getByRole("menuitem", { name: /^Diff/ }).first().click({ timeout: 10_000 });
   }
   await page.locator('[data-right-panel-tab-list] [data-active-tab="true"] button').filter({hasText:/^Diff$/}).first().waitFor();`,
);
replace(
  "() => tab.click({ timeout: 10_000 }),",
  `async () => {
  await tab.click({ timeout: 10_000 });
  await h.page.locator('[data-right-panel-tab-list] [data-active-tab="true"] button').filter({hasText:new RegExp("^"+label+"$")}).first().waitFor({timeout: 5000});
},`,
);
writeFileSync(file, source);
