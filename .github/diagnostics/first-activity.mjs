#!/usr/bin/env node
// Click on Send in a new conversation to the first genuine agent activity on screen: thinking, a tool
// call or answer text. Generic Working and Thinking rows never count. Every visible change of the
// timeline is logged, so the rule can be checked. Usage: first-activity.mjs --out FILE [--rounds 4]
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { log, machine, makeProject, playwrightFrom, prepareHome, resolveTarget, sleep, startServer } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: "string" }, rounds: { type: "string", default: "2" }, shots: { type: "string" },
  only: { type: "string", default: "t3,scient" },
  target: { type: "string", multiple: true }, // label=source:<built checkout>, in place of --only
  harness: { type: "string", default: "candidate" },
  reduced: { type: "boolean", default: false }, quick: { type: "boolean", default: false }, kinds: { type: "string", default: "text,think,headed,tool" }, css: { type: "string" },
  trees: { type: "string", default: path.join(here, "../trees") },
} });
// Variants are clones of the scient bundle with reveal constants changed (see README.md).
const specs = { t3: `exe:${values.trees}/t3/t3`, ...Object.fromEntries(["scient", "scient-nobuffer", "scient-quick", "scient-steady", "scient-goal"].map((name) => [name, `bundle:${values.trees}/${name}`])) };
const targets = values.target
  ? values.target.map((entry) => ({ label: entry.slice(0, entry.indexOf("=")), ...resolveTarget(entry.slice(entry.indexOf("=") + 1), process.execPath) }))
  : values.only.split(",").map((label) => ({ label, ...resolveTarget(specs[label], process.execPath) }));
const COMPOSER = '.ProseMirror[contenteditable="true"]';
// One new conversation each, then two follow-ups in the last one.
const KINDS = values.kinds.split(",");
// The cold conversation takes each kind in turn; the rest are new conversations in the warm app.
const planOf = (round) => [KINDS[round % KINDS.length], ...(values.quick ? KINDS : [...KINDS, ...KINDS.toReversed()])];
let counter = 0;

/** Runs in the page: what the reader can see in the timeline, frame by frame. */
function watch(token) {
  const now = (ts) => performance.timeOrigin + ts;
  const state = (window.__first = { done: false, rows: [], progress: [] });
  const startPath = location.pathname;
  addEventListener("pointerdown", (event) => (state.down ??= now(event.timeStamp)), true);
  addEventListener("click", (event) => (state.click ??= now(event.timeStamp)), true);
  const opaque = (el) => { let value = 1; for (let at = el; at && at !== document.body; at = at.parentElement) value *= Number(getComputedStyle(at).opacity); return value; };
  /** A word drawn on screen: has a box in the viewport, is not faded out and not behind the reveal. */
  const drawn = (pattern) => {
    for (const root of document.querySelectorAll('[data-timeline-row-kind]:not([data-message-role="user"])')) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const hit = pattern.exec(node.data);
      if (!hit || node.parentElement.closest('[data-message-role="user"], .sr-only')) continue;
      const range = document.createRange();
      range.setStart(node, hit.index); range.setEnd(node, hit.index + hit[0].length);
      const box = range.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || box.bottom < 0 || box.top > innerHeight) continue;
      const masked = node.parentElement.closest(".streamed-reveal");
      if (masked && box.bottom - masked.getBoundingClientRect().top > (Number.parseFloat(masked.style.getPropertyValue("--reveal-front")) || 0) + 1) continue;
      if (box.right<=0 || box.left>=innerWidth || getComputedStyle(node.parentElement).visibility!=="visible") continue;
      let alpha = opaque(node.parentElement);
      if (masked) {
        // Sample the mask at the word's center, in addition to requiring its whole height.
        const line = parseFloat(masked.style.getPropertyValue("--reveal-line"));
        const front = parseFloat(masked.style.getPropertyValue("--reveal-front"));
        const distance = (front - (box.top + box.height/2 - masked.getBoundingClientRect().top))/line;
        alpha *= distance < .6 ? .65*distance/.6 : .65 + .35*Math.min(1,(distance-1>0?distance-1:0)/.6);
      }
      if (alpha < 0.5) continue;
      return true;
    }
    }
    return false;
  };
  let last = "";
  const tick = (ts) => {
    if (state.click) {
      if (!state.route && location.pathname !== startPath) state.route = now(ts);
      const rows = [...document.querySelectorAll("[data-timeline-row-kind]")];
      if (!state.user && rows.some((row) => row.dataset.messageRole === "user" && row.textContent.includes(token))) state.user = now(ts);
      const shown = rows.filter((row) => row.dataset.messageRole !== "user" && row.getBoundingClientRect().height > 4)
        .map((row) => `${row.dataset.timelineRowKind}${row.dataset.messageRole ? ":assistant" : ""}|${row.textContent.replace(/\d+m?s/g, "#").slice(0, 70)}`);
      const signature = shown.join("\n");
      if (signature !== last && state.rows.length < 60) { last = signature; state.rows.push([now(ts), shown]); }
      if (!state.thought && drawn(/pondering/i)) state.thought = now(ts);
      if (!state.tool && drawn(/toolmark|Running npm|Ran npm/i)) state.tool = now(ts);
      if (!state.text && drawn(/answermark/i)) state.text = now(ts);
      if (!state.textInPage && document.querySelector('[data-message-role="assistant"]')?.textContent.includes("nswermark")) state.textInPage = now(ts);
      if(state.text){
        while(state.progress.length<100 && drawn(new RegExp("p"+String(state.progress.length).padStart(3,"0")))){
          state.progress.push(now(ts));
        }
      }
      if (state.text && drawn(/ENDMARK/)) { state.complete = now(ts); state.done = true; return; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function newConversation(page) {
  // The app's own route to a blank draft: no reload, so the app stays warm.
  const button = page.getByRole("button", { name: /^New thread/ }).first();
  await button.click({ timeout: 10_000 });
  await page.waitForTimeout(600);
  const picker = page.locator('[role="dialog"] [role="option"]').first();
  if (await picker.isVisible().catch(() => false)) await picker.click();
  await page.waitForFunction(() => !document.querySelector('[data-message-role]'), undefined, { timeout: 10_000 });
  await page.locator(COMPOSER).first().waitFor({ timeout: 10_000 });
}

async function runOnce(target, round) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "first-activity-"));

  const agent = path.join(home, "agent.mjs");
  const agentLog = path.join(home, "agent.ndjson");
  fs.copyFileSync(path.join(here, "activity-agent.mjs"), agent);
  fs.writeFileSync(agentLog, "");
  const base = prepareHome({ home, agent, node: process.execPath });
  const settings = path.join(base, "userdata/settings.json");
  const parsed = JSON.parse(fs.readFileSync(settings, "utf8"));
  parsed.providerInstances.devReplay.config.commandArgs = [agent, agentLog];
  fs.writeFileSync(settings, JSON.stringify(parsed));
  const project = path.join(home, "project");
  await makeProject({ dir: project, files: 60 });
  const server = await startServer({ target, home, base });
  const result = { label: target.label, round, started: machine(), serverReadyMs: server.readyMs, samples: [] };
  let browser;
  try {
    await server.cli(["project", "add", project]);
    browser = await playwrightFrom(values.harness).chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pairing = /https?:\/\/\S+\/pair#token=\S+/.exec(await server.cli(["pair", "--label", "first-answer"]))?.[0];
    await page.goto(pairing);
    await page.waitForFunction(() => !location.pathname.startsWith("/pair"), undefined, { timeout: 30_000 });
    await page.waitForTimeout(2_000);
    if (values.reduced) await page.emulateMedia({ reducedMotion: "reduce" });
    if (values.css) await page.addInitScript((css) => addEventListener("DOMContentLoaded", () => { const el = document.createElement("style"); el.textContent = css; document.head.append(el); }), fs.readFileSync(values.css, "utf8"));
    await page.addInitScript(label=>{window.__paced=label==="paced";window.__fastFirst=window.__paced||label==="partial"},target.label);
    result.chromium = browser.version();
    await page.goto(`${server.origin}/`);
    await page.locator(COMPOSER).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_500);
    for (const [index, kind] of planOf(round).entries()) {
      const token = `probe-${kind}-${++counter}`;
      if (index > 0) { await newConversation(page); await page.waitForTimeout(1_500); }
      await page.locator(COMPOSER).first().click();
      await page.keyboard.type(`Question ${token}`, { delay: 15 });
      await page.waitForTimeout(500);
      await page.evaluate(watch, token);
      const send = page.locator('form button[type="submit"]:enabled:visible').last();
      const box = await send.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      if (values.shots) for (const mark of ["thought", "tool", "text"]) {
        if (mark === "thought" ? !["think", "headed"].includes(kind) : mark === "tool" ? kind !== "tool" : false) continue;
        await page.waitForFunction((name) => window.__first[name] || window.__first.text, mark, { timeout: 30_000, polling: "raf" });
        fs.mkdirSync(values.shots, { recursive: true });
        await page.screenshot({ path: path.join(values.shots, `${target.label}-${kind}-${mark}.png`) });
      }
      await page.waitForFunction(() => window.__first.done, undefined, { timeout: 60_000, polling: 100 });
      const seen = await page.evaluate(() => window.__first);
      const marks = fs.readFileSync(agentLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      const prompt = marks.find((entry) => entry.step === "prompt" && entry.token === token);
      if (!prompt) throw new Error(`the agent never got ${token}`);
      const mine = marks.filter((entry) => entry.token === token);
      const at = (step) => mine.find((entry) => entry.step === step)?.at;
      const since = (value) => (value === undefined ? null : Math.round(value - seen.click));
      const first = { long:"text",burst:"text",text: "text", think: "thought", headed: "thought", tool: "tool", silent: "silent" }[kind];
      const stages = Array.from(fs.readFileSync(path.join(home,"server-stderr.log"),"utf8").matchAll(/SENDSTAGE ([a-z]+) (\d+)/g), m=>[m[1],since(+m[2])]).filter(([,ms])=>ms>=-2 && ms<=since(prompt.at)+2);
      const agentStages = marks.filter(m=>m.pid===prompt.pid && m.at<=prompt.at && ["spawned","initialize","new","prompt"].includes(m.step)).map(m=>[m.step,since(m.at)]);
      result.samples.push({ stages, agentStages,
        kind, progress:seen.progress.map(since),cold: index === 0, token, clickAt: seen.click, prompt: since(prompt.at), user: since(seen.user), route: since(seen.route), downToClick: Math.round(seen.click - seen.down),
        sent: Object.fromEntries(mine.filter((entry) => entry.step !== "prompt").map((entry) => [entry.step, since(entry.at)])),
        firstSent: since(at(`first-${first}`)), thought: since(seen.thought), tool: since(seen.tool), text: since(seen.text), textInPage: since(seen.textInPage), complete: since(seen.complete),
        firstVisible: Math.min(...[seen.text,seen.thought,seen.tool].filter(v=>v!=null).map(since)),
      });
      const s = result.samples.at(-1);
      if(!stages.some(([name])=>name==="opened")) throw Error("Missing dispatch timeline");
      if (s[first]!==s.firstVisible || !s.sent["last-text"] || !s.textInPage) throw Error("Missing activity: "+kind);
      const chunks=Object.keys(s.sent).filter(k=>k.startsWith('chunk-')).length;
      log('visible chunk markers',s.progress.length,'of',chunks);
      if(s.progress.length!==chunks) throw Error('Missing text markers '+kind+' '+s.progress.length+' of '+chunks);
      log(target.label, kind, index === 0 ? "cold" : "warm", `prompt ${s.prompt} sent ${s.firstSent} thought ${s.thought} tool ${s.tool} text ${s.text} complete ${s.complete}`);
      await page.waitForTimeout(1_200);
    }
    if (values.shots) { fs.mkdirSync(values.shots, { recursive: true }); await page.screenshot({ path: path.join(values.shots, `${target.label}-${round}.png`) }); }
  } catch (error) {
    result.failed = error.message.split("\n").slice(0, 4).join(" ");
    log(target.label, "FAILED", result.failed);

    if (browser) await browser.contexts()[0].pages()[0].screenshot({ path: path.join(here, `../results/failed-${target.label}.png`) }).catch(() => undefined);
  } finally {
    await browser?.close().catch(() => undefined);
    await server.stop();
  }
  fs.rmSync(home, { recursive: true, force: true });
  result.ended = machine();
  return result;
}
const report = { options: values, answer: "see activity-agent.mjs", runs: [] };
for (let round = 0; round < Number(values.rounds); round++)
  for (const target of round % 2 === 0 ? targets : [...targets].reverse()) {
    report.runs.push(await runOnce(target, round));
    fs.writeFileSync(values.out, `${JSON.stringify(report, null, 1)}\n`);
  }
process.exit(report.runs.some((run) => run.failed) ? 1 : 0);
