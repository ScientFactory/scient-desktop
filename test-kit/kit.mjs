// Driver kit for the combined LaTeX test app. Each tester gets its own browser window, paired
// to the running dev app's backend. Usage: import { openApp, WT } from ".../kit.mjs"
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
export const WT = "/Users/yaacov/REPOs/ScientFactory-worktrees/scient-desktop-latex-combined-20261225";
const NODE = `${process.env.HOME}/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin/node`;
const require = createRequire(`${WT}/apps/web/`);
export const { chromium } = require("playwright");

function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env))
    if (!/^(T3CODE_|SCIENT_|ELECTRON_RUN_AS_NODE|DISABLE_UPDATES|VITE_)/.test(k)) env[k] = v;
  env.SCIENT_NEXT_DEVELOPMENT_STATE = "true";
  return env;
}
/** Runs the app's own command-line tool against the test app's state (never the installed app). */
export function cli(...args) {
  return execFileSync(NODE, [`${WT}/apps/server/src/bin.ts`, ...args, "--base-dir", `${WT}/.scient-next`], {
    cwd: WT, env: cleanEnv(), encoding: "utf8",
  });
}
export function pairingUrl() {
  const out = cli("pair");
  const url = /Pairing URL: (\S+)/.exec(out)?.[1];
  if (!url) throw new Error("no pairing URL in: " + out.slice(-400));
  return url;
}
export function addProject(path, title) {
  return cli("project", "add", "--title", title, path);
}
/**
 * Opens a paired browser window on the test app.
 *  flags:   localStorage entries set before the app loads (default turns the dev-only compiler off,
 *           which is what shipped builds do).
 *  profile: a folder for a persistent browser profile. Use it when a test needs browser storage to
 *           survive closing the window (draft recovery, reopen after a crash). Without it every
 *           window starts with empty storage.
 * Returns { browser, context, page, errors }. Always `await browser.close()` at the end.
 */
export async function openApp({ headless = true, width = 1500, height = 950, flags = { "scient.compiler": "off" }, dark = false, profile } = {}) {
  const ctxOptions = { viewport: { width, height }, colorScheme: dark ? "dark" : "light" };
  let browser, context;
  if (profile) {
    context = await chromium.launchPersistentContext(profile, { headless, ...ctxOptions });
    browser = context;
  } else {
    browser = await chromium.launch({ headless });
    context = await browser.newContext(ctxOptions);
  }
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  await context.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
  }, flags);
  const page = context.pages()[0] ?? (await context.newPage());
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
  await page.goto(pairingUrl());
  await page.waitForURL((u) => !String(u).includes("/pair"), { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(4000);
  return { browser, context, page, errors };
}
/**
 * Opens a file of a project in the right-hand panel and waits `settleMs` for the editor.
 * Works from any state: starts a new (empty) thread in that project, opens the panel if it is
 * closed, goes to the Files list, expands folders and clicks the file.
 */
export async function openFile(page, projectTitle, relPath, { settleMs = 8000 } = {}) {
  await page.getByRole("button", { name: `New thread in ${projectTitle}` }).first().click();
  await page.waitForTimeout(1500);
  const leaf = page.locator(`[role="treeitem"][data-item-path="${relPath}"]`).first();
  const files = page.getByRole("button", { name: "Files", exact: true });
  const tree = page.locator('[role="treeitem"]').first();
  const shown = async () => (await files.isVisible().catch(() => false)) || (await tree.isVisible().catch(() => false));
  if (!(await shown())) {
    await page.getByRole("button", { name: "Toggle right panel" }).click();
    await page.waitForTimeout(1500);
  }
  if (!(await tree.isVisible().catch(() => false))) {
    if (await files.isVisible().catch(() => false)) await files.click();
    else {
      // A remembered window (profile) reopens the last file instead of the Files list.
      const base = relPath.split("/").pop();
      const open = await page.evaluate((name) => [...document.querySelectorAll("*")].some((e) => e.children.length === 0 && e.textContent.trim() === name && e.getBoundingClientRect().left > 300), base);
      if (open) { await page.waitForTimeout(settleMs); return; }
      throw new Error(`openFile: the panel shows neither the Files list nor ${base}. Take a screenshot and open it by hand (the + beside the file tabs opens a new tab with a Files tile).`);
    }
  }
  const parts = relPath.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    const item = page.locator(`[role="treeitem"][data-item-path="${dir}"], [role="treeitem"][data-item-path="${dir}/"]`).first();
    await item.waitFor({ timeout: 15000 });
    if ((await item.getAttribute("aria-expanded")) !== "true") await item.click();
    await page.waitForTimeout(400);
  }
  await leaf.waitFor({ timeout: 20000 });
  await leaf.click();
  await page.waitForTimeout(settleMs);
}
/** Switches the LaTeX surface mode: "Source" | "Split" | "Visual" | "PDF". */
export async function setMode(page, mode) {
  await page.getByRole("button", { name: mode, exact: true }).first().click();
  await page.waitForTimeout(1500);
}
/** The file status shown in the header, e.g. "File status: Saved". */
export async function fileStatus(page) {
  return page.evaluate(() => [...document.querySelectorAll("[aria-label^='File status']")].map((e) => e.getAttribute("aria-label")).join(" | "));
}

/** Reads a file from disk (the truth for "what is in the source"). */
export const disk = (path) => readFileSync(path, "utf8");
/** Line-level difference between two texts: [{line, before, after}] (first 40). CR/LF shown as \r \n. */
export function lineDiff(before, after) {
  const a = before.split("\n"), b = after.split("\n"), out = [];
  for (let i = 0; i < Math.max(a.length, b.length) && out.length < 40; i++)
    if (a[i] !== b[i]) out.push({ line: i + 1, before: a[i] === undefined ? null : JSON.stringify(a[i]), after: b[i] === undefined ? null : JSON.stringify(b[i]) });
  return out;
}
/** The Visual editor's main editable element. Table cells and titles are separate small editors. */
export const visual = (page) => page.locator(".ProseMirror.scient-latex-visual-document").first();
