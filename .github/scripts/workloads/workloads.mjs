#!/usr/bin/env node
// Nine of the ten requested workloads, in the production web client against a real server.
// Electron launch is electron-launch.mjs. See ../README.md for commands and limits.
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  descendants, exec, log, machine, makeProject, median, openBrowser, playwrightFrom, pool,
  prepareAgent, prepareHome, quantile, rendererCpu, rendererMemory, resolveTarget, round, sleep, startServer,
  startThread, threadStatus, timed,
} from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: "string", multiple: true }, // label=kind:path
    harness: { type: "string" }, // candidate checkout: replay agent and playwright-core
    home: { type: "string" }, // parent directory for the seeded homes
    out: { type: "string" },
    only: { type: "string", default: "send,panels,document,source,stream-scroll,agents,large-project,idle" },
    rounds: { type: "string", default: "2" },
    threads: { type: "string", default: "0" },
    "large-files": { type: "string", default: "20000" },
    "long-turns": { type: "string", default: "12" },
    levels: { type: "string", default: "0,5,10" },
    "idle-seconds": { type: "string", default: "60" },
    "soak-minutes": { type: "string", default: "10" },
    "soak-pause": { type: "string", default: "0" }, // seconds of rest after each round of actions
    shots: { type: "string" },
  },
});
const [command] = positionals;
const targets = (values.target ?? []).map((entry) => {
  const at = entry.indexOf("=");
  return { label: entry.slice(0, at), ...resolveTarget(entry.slice(at + 1), process.execPath), spec: entry.slice(at + 1) };
});
const harness = path.resolve(values.harness);
const COMPOSER = '.ProseMirror[contenteditable="true"]';
const ROW = "[data-timeline-row-id]";
const SCROLLER = ".messages-timeline-scroll";
const homeOf = (label) => path.join(path.resolve(values.home), label);
const seedOf = (label) => `${homeOf(label)}.seed`;
// Seeding writes it; the seeded settings name its path, so later runs find the same agent.
const agentDir = path.join(path.resolve(values.home), "agent");
const assert = (condition, message) => {
  if (!condition) throw new Error(`not valid: ${message}`);
};

// ---------------------------------------------------------------- seeding

async function seed(target, { agent, fast }) {
  fs.writeFileSync(fast, "");
  const home = homeOf(target.label);
  for (const dir of [home, seedOf(target.label)]) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const base = prepareHome({ home, agent, node: process.execPath });
  const project = path.join(home, "project");
  const large = path.join(home, "large");
  await makeProject({ dir: project, files: 300 });
  await makeProject({ dir: large, files: Number(values["large-files"]) });
  const ids = {};
  let server = await startServer({ target, home, base });
  try {
    await server.cli(["project", "add", project]);
    await server.cli(["project", "add", large]);
    ids.hub = await startThread(server, project, { title: "Bench hub", model: "multi-turn" });
    for (const name of ["doc", "source", "rendered"])
      ids[name] = await startThread(server, project, { title: `Bench ${name}`, model: "bench-heavy" });
    ids.large = await startThread(server, large, { title: "Bench large", model: "bench-heavy", turns: 2 });
    ids.long = await startThread(server, project, { title: "Bench long", model: "bench-heavy", turns: Number(values["long-turns"]) });
    ids.stream = await startThread(server, project, { title: "Bench stream", model: "bench-heavy", turns: Number(values["long-turns"]) });
    await server.cli(["thread", "configure", ids.stream, "--provider", "devReplay", "--model", "answer", "--json"]);
    // The same conversation with its answer finished: the control for scrolling during one.
    ids.answered = await startThread(server, project, { title: "Bench answered", model: "bench-heavy", turns: Number(values["long-turns"]) });
    await server.cli(["thread", "configure", ids.answered, "--provider", "devReplay", "--model", "answer", "--json"]);
    await server.cli(["thread", "send", ids.answered, "Write a long answer", "--wait", "--json"]);
    const extra = Number(values.threads);
    // Each replayed thread keeps an agent process until its server stops, so restart per batch.
    for (let done = 0; done < extra; ) {
      const batch = Math.min(40, extra - done);
      await pool(batch, 5, (index) =>
        startThread(server, project, { title: `Archive topic ${done + index + 1}`, model: index % 4 === 0 ? "bench-heavy" : "multi-turn" }));
      done += batch;
      log(target.label, `seeded ${done}/${extra} conversations`);
      await server.stop();
      server = await startServer({ target, home, base });
    }
  } finally {
    await server.stop();
    fs.rmSync(fast, { force: true });
  }
  fs.writeFileSync(path.join(home, "ids.json"), JSON.stringify(ids));
  await clone(home, seedOf(target.label));
}

const clone = async (from, to) => {
  fs.rmSync(to, { recursive: true, force: true });
  // Clones share blocks on APFS; elsewhere this is an ordinary copy.
  await exec("cp", process.platform === "darwin" ? ["-Rpc", from, to] : ["-a", "--reflink=auto", from, to]);
};

// ---------------------------------------------------------------- actions

const open = async (h, id) => {
  await h.page.goto(`${h.server.origin}/${h.server.environmentId}/${id}`);
  await h.page.waitForSelector(ROW, { timeout: 60_000 });
  await h.page.waitForTimeout(2_000);
};
const shot = async (h, name) => {
  if (!values.shots) return;
  fs.mkdirSync(values.shots, { recursive: true });
  await h.page.screenshot({ path: path.join(values.shots, `${h.target.label}-${name}.png`) });
};
const isOn = (h, id) => decodeURIComponent(new URL(h.page.url()).pathname).endsWith(`/${id}`);
const rowOf = (h, id) => h.page.locator(`[data-sidebar-row="${h.server.environmentId}:${id}"]`).first();

/** Click a sidebar row; content is the first frame on the new route with rows and no spinner. */
async function switchTo(h, id, settleMs = 1_400) {
  let row = rowOf(h, id);
  if (!(await row.isVisible().catch(() => false))) {
    for (const shelf of ["shelf:working", "shelf:settled"]) {
      const header = h.page.locator(`[data-sidebar-row="${shelf}"]`).first();
      if ((await row.count()) === 0 && (await header.count()) > 0) {
        await header.click();
        await h.page.waitForTimeout(700);
      }
    }
  }
  await row.scrollIntoViewIfNeeded({ timeout: 10_000 });
  const box = await row.boundingBox();
  await h.page.mouse.move(box.x + box.width / 2 - 30, box.y + 12);
  await h.page.mouse.move(box.x + box.width / 2, box.y + 12, { steps: 3 });
  await h.page.waitForTimeout(300);
  // A turn ending elsewhere can reorder the list under the pointer.
  const now = await row.boundingBox();
  if (Math.abs(now.y - box.y) > 4) {
    await h.page.mouse.move(now.x + now.width / 2, now.y + 12);
    await h.page.waitForTimeout(150);
  }
  await h.page.evaluate(() => {
    const from = location.pathname;
    const state = (window.__switch = { click: null, content: null });
    addEventListener("click", (event) => (state.click ??= event.timeStamp), { capture: true, once: true });
    const tick = () => {
      if (location.pathname !== from && document.querySelector("[data-timeline-row-id]") && !document.querySelector("[data-timeline-loading]")) {
        // The next frame's start: what this frame rendered has been handed to the compositor.
        requestAnimationFrame((next) => (state.content = next));
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const reading = await timed(h.page, async () => {
    await h.page.mouse.down();
    await h.page.waitForTimeout(60);
    await h.page.mouse.up();
  }, settleMs);
  assert(isOn(h, id), `switch landed on ${h.page.url()}`);
  const { click, content } = await h.page.evaluate(() => window.__switch);
  assert(content !== null, "switch showed no rows");
  return { ...reading, contentMs: Math.round(content - click) };
}

async function typeKeys(h, text) {
  const composer = h.page.locator(COMPOSER).first();
  await composer.click();
  const keys = [];
  for (const key of text) {
    const reading = await timed(h.page, () => h.page.keyboard.press(key), 90);
    // Event Timing reports nothing under its 16 ms threshold.
    keys.push({ paintMs: reading.paintMs ?? 16, longestFrameMs: reading.longestFrameMs });
  }
  assert((await composer.innerText()).includes(text), "the composer lost typed text");
  await h.page.keyboard.press("ControlOrMeta+a");
  await h.page.keyboard.press("Backspace");
  await h.page.waitForTimeout(250);
  return {
    paintP50: median(keys.map((key) => key.paintMs)),
    paintP95: round(quantile(keys.map((key) => key.paintMs), 0.95)),
    paintMax: Math.max(...keys.map((key) => key.paintMs)),
    frameMax: Math.max(...keys.map((key) => key.longestFrameMs)),
    keys: keys.length,
  };
}

let sent = 0;
/** Enter to the frame after the user's own message is in the timeline, then to the first reply. */
async function sendMessage(h, id) {
  const token = `probe-${process.pid}-${++sent}`;
  await h.page.locator(COMPOSER).first().click();
  await h.page.keyboard.type(`Please check this ${token}`, { delay: 15 });
  await h.page.waitForTimeout(400);
  await h.page.evaluate((needle) => {
    const state = (window.__send = { enter: null, visible: null, cleared: null, reply: null });
    addEventListener("keydown", (event) => { if (event.key === "Enter") state.enter ??= event.timeStamp; }, true);
    const users = () => [...document.querySelectorAll('[data-message-role="user"]')];
    const replies = () => document.querySelectorAll('[data-message-role="assistant"]');
    const before = new Set([...replies()].map((row) => row.getAttribute("data-message-id")));
    const began = performance.now();
    const tick = () => {
      if (state.visible === null && users().some((row) => row.textContent.includes(needle)))
        requestAnimationFrame((next) => (state.visible ??= next));
      if (state.enter !== null && state.cleared === null && !document.querySelector('.ProseMirror[contenteditable="true"]')?.textContent.includes(needle))
        requestAnimationFrame((next) => (state.cleared ??= next));
      if (state.visible !== null && state.reply === null && [...replies()].some((row) => !before.has(row.getAttribute("data-message-id")) && row.textContent.trim()))
        requestAnimationFrame((next) => (state.reply ??= next));
      if ((state.visible === null || state.reply === null || state.cleared === null) && performance.now() - began < 15000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, token);
  const reading = await timed(h.page, () => h.page.keyboard.press("Enter"), 1_500);
  await h.page.waitForFunction(() => window.__send.reply !== null, undefined, { timeout: 15_000 }).catch(() => undefined);
  const { enter, visible, cleared, reply } = await h.page.evaluate(() => window.__send);
  assert(visible !== null, "the sent message never appeared");
  const shown = await h.server.cli(["thread", "show", id, "--messages", "4", "--json"]);
  assert(shown.includes(token), "the server has no such message");
  return {
    visibleMs: Math.round(visible - enter),
    clearedMs: cleared === null ? null : Math.round(cleared - enter),
    firstReplyMs: reply === null ? null : Math.round(reply - enter),
    paintMs: reading.paintMs, loafMs: reading.loafMs, longestFrameMs: reading.longestFrameMs,
  };
}

async function settleTurn(h, id) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await threadStatus(h.server, id)) !== "running") return;
    await sleep(500);
  }
  throw new Error("turn never settled");
}

const WHEEL = { ticks: 50, px: 120 };
/** Loads enough history first, then wheels up from the bottom and checks the distance travelled. */
async function wheelUp(h, { preload = true } = {}) {
  const scroller = h.page.locator(SCROLLER).first();
  const measure = () => scroller.evaluate((el) => ({ max: el.scrollHeight - el.clientHeight, top: el.scrollTop }));
  const distance = WHEEL.ticks * WHEEL.px;
  for (let attempt = 0; preload && attempt < 30 && (await measure()).max < distance + 3_000; attempt++) {
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await h.page.waitForTimeout(300);
    const more = scroller.getByText(/^Load(ing)? earlier turns/);
    if ((await more.count()) === 0) break;
    await more.click({ timeout: 1_000 }).catch(() => undefined);
    await h.page.waitForTimeout(700);
  }
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await h.page.waitForTimeout(700);
  const box = await scroller.boundingBox();
  await h.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const start = await measure();
  const reading = await timed(h.page, async () => {
    for (let tick = 0; tick < WHEEL.ticks; tick++) {
      await h.page.mouse.wheel(0, -WHEEL.px);
      await h.page.waitForTimeout(16);
    }
  }, 300, SCROLLER);
  const end = await measure();
  // Where the reader is after scrolling must stay put while text keeps arriving below.
  const anchor = () => h.page.evaluate((selector) => {
    const top = document.querySelector(selector).getBoundingClientRect().top;
    const row = [...document.querySelectorAll("[data-timeline-row-id]")].find((el) => el.getBoundingClientRect().bottom > top + 60);
    return row ? [row.getAttribute("data-timeline-row-id"), row.getBoundingClientRect().top] : null;
  }, SCROLLER);
  const held = await anchor();
  await h.page.waitForTimeout(2_000);
  const drift = await h.page.evaluate(([id, top]) => {
    const row = document.querySelector(`[data-timeline-row-id="${CSS.escape(id)}"]`);
    return row ? Math.round(row.getBoundingClientRect().top - top) : null;
  }, held);
  const travelled = Math.round(start.top - end.top);
  assert(travelled > distance * 0.6, `the wheel moved ${travelled} px of ${distance}`);
  return { ...reading, travelledPx: travelled, historyPx: Math.round(start.max), driftPx: drift };
}

const press = (h, keys) => () => h.page.keyboard.press(keys);

// ---------------------------------------------------------------- cases

const documentCase = (h, ...rest) => CASES.documentBody(h, ...rest);

const CASES = {
  async send(h) {
    await open(h, h.ids.hub);
    const samples = [];
    for (let index = 0; index < 6; index++) {
      samples.push(await sendMessage(h, h.ids.hub));
      await settleTurn(h, h.ids.hub);
      await sleep(300);
    }
    await shot(h, "send");
    return { samples };
  },

  async panels(h) {
    await open(h, h.ids.long);
    const out = {};
    const panelWidth = () => h.page.evaluate(() => {
      const el = document.querySelector("[data-right-panel-surface-content]") ?? document.querySelector('[data-scient-launcher], [aria-label="Open a surface"]');
      return el ? Math.round(el.getBoundingClientRect().width) : 0;
    });
    const sidebarWidth = () => h.page.evaluate(() => {
      const row = document.querySelector("[data-sidebar-row]");
      const box = row?.getBoundingClientRect();
      return box && box.right > 0 && row.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ? Math.round(box.width) : 0;
    });
    // First use loads code; it is reported apart from later toggles.
    for (const [name, toggle, width] of [
      ["sidebar", press(h, "ControlOrMeta+b"), sidebarWidth],
      ["right", () => h.page.getByRole("button", { name: /^Toggle right panel/ }).first().click(), panelWidth],
    ]) {
      const initial = (await width()) > 0;
      const steps = [];
      for (let index = 0; index < 12; index++) {
        const expected = index % 2 === 0 ? !initial : initial;
        const reading = await timed(h.page, toggle, 700);
        assert((await width()) > 0 === expected, `${name} toggle ${index} left width ${await width()}`);
        steps.push({ ...reading, to: expected ? "open" : "closed", first: index < 2 });
      }
      out[name] = steps;
    }
    return out;
  },

  /** Each product's own view of a Markdown file: Scient's rich editor, T3's source view. */
  document: (h) => documentCase(h, "doc", "notes.md", "Section 2"),
  /** The same source viewer in both products. */
  source: (h) => documentCase(h, "source", "sample.ts", "task0_2"),
  /** T3's rendered Markdown, the closer match for what Scient shows. Scient opens it already. */
  rendered: (h) => documentCase(h, "rendered", "notes.md", "Section 2", async () => {
    const surface = h.page.locator("[data-right-panel-surface-content]:visible").first();
    const button = surface.getByRole("button", { name: "Show rendered markdown" });
    if (await button.count()) await button.click();
    await surface.locator("h2", { hasText: "Section 2" }).first().waitFor({ timeout: 10_000 });
    await h.page.waitForTimeout(1_500);
  }),

  async documentBody(h, thread, fileName, marker, prepare) {
    await open(h, h.ids[thread]);
    await h.page.getByRole("button", { name: /^Toggle right panel/ }).first().click();
    const launcher = h.page.locator('[data-scient-launcher], [aria-label="Open a surface"]').first();
    await launcher.getByRole("button", { name: /^Files\b/ }).first().click();
    const out = {};
    const surface = h.page.locator("[data-right-panel-surface-content]:visible").first();
    // What a click in the conversation's own area would hit.
    const maximized = () => h.page.evaluate((selector) => !document.elementFromPoint(640, 400)?.closest(selector), SCROLLER);
    assert(!(await maximized()), "the conversation is not where the check looks");
    const file = h.page.locator(`[data-item-path="${fileName}"]`).first();
    await file.waitFor({ timeout: 20_000 });
    out.open = await timed(h.page, async () => {
      const began = performance.now();
      await file.click();
      await surface.getByText(marker, { exact: false }).first().waitFor({ timeout: 20_000 });
      out.openMs = Math.round(performance.now() - began);
    }, 800);
    await h.page.waitForTimeout(1_500);
    await prepare?.();
    await shot(h, prepare ? "rendered" : fileName);
    // Document fills the window, then back to the conversation beside it.
    out.maximize = [];
    for (let index = 0; index < 10; index++) {
      const toDocument = index % 2 === 0;
      const reading = await timed(h.page, () => h.page.getByRole("button", { name: toDocument ? /^Maximize panel/ : /^Restore panel size/ }).first().click(), 800);
      assert((await maximized()) === toDocument, `maximize step ${index} did not ${toDocument ? "hide" : "show"} the conversation`);
      out.maximize.push({ ...reading, to: toDocument ? "document" : "conversation", first: index < 2 });
    }
    // Hide and show the open document beside the conversation.
    out.toggle = [];
    for (let index = 0; index < 8; index++) {
      const toDocument = index % 2 === 1;
      const reading = await timed(h.page, () => h.page.getByRole("button", { name: /^Toggle right panel/ }).first().click(), 800);
      assert((await surface.isVisible()) === toDocument, `document toggle ${index} did not ${toDocument ? "show" : "hide"} it`);
      out.toggle.push({ ...reading, to: toDocument ? "document" : "conversation", first: index < 2 });
    }
    // Between a conversation with the document open beside it and a plain one.
    out.threads = [];
    for (let index = 0; index < 8; index++) {
      const toDocument = index % 2 === 1;
      const reading = await switchTo(h, toDocument ? h.ids[thread] : h.ids.hub);
      if (toDocument) await surface.getByText(marker, { exact: false }).first().waitFor({ timeout: 5_000 });
      out.threads.push({ ...reading, to: toDocument ? "document" : "conversation", first: index < 2 });
    }
    return out;
  },

  async "stream-scroll"(h) {
    const height = () => h.page.locator(SCROLLER).first().evaluate((el) => el.scrollHeight);
    /** Back and forth inside the newest text, so the rows being written stay on screen. */
    const within = async () => {
      const scroller = h.page.locator(SCROLLER).first();
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await h.page.waitForTimeout(500);
      const box = await scroller.boundingBox();
      await h.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      let least = Infinity;
      const at = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      const reading = await timed(h.page, async () => {
        for (let sweep = 0; sweep < 4; sweep++) {
          for (let tick = 0; tick < 12; tick++) {
            await h.page.mouse.wheel(0, sweep % 2 === 0 ? -60 : 60);
            await h.page.waitForTimeout(16);
          }
          if (sweep === 0) least = await at();
        }
      }, 300, SCROLLER);
      assert(least > 300, `the sweep only reached ${Math.round(least)} px above the end`);
      return reading;
    };
    /** No input: the view follows the text by itself. */
    const follow = async () => {
      await h.page.locator(SCROLLER).first().evaluate((el) => (el.scrollTop = el.scrollHeight));
      await h.page.waitForTimeout(500);
      const cpu = rendererCpu(h.cdp, 4);
      const reading = await timed(h.page, async () => undefined, 4_000, SCROLLER);
      return { ...reading, rendererTaskPct: (await cpu).taskPct };
    };
    const gestures = async (times, check) => {
      const out = { follow: [], within: [], away: [] };
      for (let index = 0; index < times; index++)
        for (const [name, run] of [["follow", follow], ["within", within], ["away", () => wheelUp(h, { preload: false })]]) {
          const before = await height();
          const reading = await run();
          out[name].push({ ...reading, grewPx: (await height()) - before });
          await check?.(name, out[name].at(-1));
        }
      return out;
    };
    await open(h, h.ids.answered);
    await wheelUp(h);
    const finished = await gestures(2);
    await open(h, h.ids.stream);
    await wheelUp(h);
    await h.server.cli(["thread", "send", h.ids.stream, "Write a long answer", "--json"]);
    await sleep(15_000);
    const streaming = await gestures(3, async (name, reading) => {
      assert(reading.mutations > 0 || name === "away", `nothing was written during ${name}`);
    });
    assert((await threadStatus(h.server, h.ids.stream)) === "running", "the answer ended during the gestures");
    assert(streaming.follow.every((entry) => entry.grewPx > 100), "the answer did not grow while followed");
    await shot(h, "stream-scroll");
    return { finished, streaming };
  },

  async agents(h) {
    const levels = values.levels.split(",").map(Number);
    const running = [];
    const out = [];
    for (const level of levels) {
      while (running.length < level)
        running.push(await startThread(h.server, h.project, { title: `Agent ${running.length + 1}`, model: "agent-work", wait: false }));
      await open(h, h.ids.hub);
      if (level > 0) await sleep(4_000);
      const statuses = () => pool(running.length, 4, (index) => threadStatus(h.server, running[index]));
      assert((await statuses()).every((status) => status === "running"), `not all ${level} agents were running`);
      const used = await usage(h);
      const renderer = await rendererCpu(h.cdp, 10);
      const after = await usage(h);
      const ping = pinger(h.server.origin);
      const typing = await typeKeys(h, "check the helpers and tests");
      const switches = [];
      for (const id of [h.ids.long, h.ids.hub, h.ids.long, h.ids.hub, h.ids.long, h.ids.hub]) switches.push(await switchTo(h, id));
      const sends = [];
      for (let index = 0; index < 3; index++) {
        sends.push(await sendMessage(h, h.ids.hub));
        await settleTurn(h, h.ids.hub);
      }
      // Typing beside text that is being written.
      let working = null;
      if (level > 0) {
        await switchTo(h, running.at(-1));
        working = { renderer: await rendererCpu(h.cdp, 6), typing: await typeKeys(h, "check the helpers") };
        await switchTo(h, h.ids.hub);
      }
      const latency = ping();
      const io = await idleWindow(h, 15, true);
      const still = (await statuses()).filter((status) => status === "running").length;
      assert(still === level, `${level - still} of ${level} agents finished during the window`);
      if (level === Math.max(...levels)) await shot(h, "agents");
      out.push({ level, renderer, serverCpuPct: diffUsage(used, after).server.cpuPct, typing, working, switches, sends, http: latency, io, memory: await rendererMemory(h.page, h.cdp) });
      log(h.target.label, `agents ${level}: typing p95 ${typing.paintP95} ms, send ${median(sends.map((s) => s.visibleMs))} ms, ping p99 ${latency.p99} ms`);
    }
    return out;
  },

  /** An existing 20,000-file project: its conversation, its file tree and finding a file in it. */
  async "large-project"(h) {
    await open(h, h.ids.hub);
    const files = Number((await exec("git", ["ls-files", "-z"], { cwd: path.join(h.home, "large"), maxBuffer: 1 << 28 })).stdout.split("\0").length - 1);
    const switched = await switchTo(h, h.ids.large, 2_500);
    const began = performance.now();
    await h.page.getByRole("button", { name: /^Toggle right panel/ }).first().click();
    const launcher = h.page.locator('[data-scient-launcher], [aria-label="Open a surface"]').first();
    await launcher.getByRole("button", { name: /^Files\b/ }).first().click();
    await h.page.locator('[data-item-path="notes.md"]').first().waitFor({ timeout: 60_000 });
    const treeMs = Math.round(performance.now() - began);
    await h.page.waitForTimeout(1_000);
    const last = files - 4;
    const picker = [];
    for (const number of [last, 12, Math.floor(last / 2), 777, last - 1_000]) {
      await h.page.keyboard.press("ControlOrMeta+p");
      const input = h.page.locator('[role="dialog"] input').first();
      await input.waitFor({ timeout: 10_000 });
      await h.page.waitForTimeout(400);
      const at = performance.now();
      await input.fill(`module${number}.ts`);
      await h.page.waitForFunction((name) => [...document.querySelectorAll('[role="dialog"] [role="option"]')].some((el) => el.textContent.includes(name)), `/module${number}.ts`, { timeout: 30_000, polling: "raf" })
        .catch(() => h.page.locator('[role="dialog"]').getByText(`module${number}`, { exact: false }).first().waitFor({ timeout: 2_000 }));
      picker.push(Math.round(performance.now() - at));
      if (number === last) await shot(h, "large-project");
      await h.page.keyboard.press("Escape");
      await h.page.waitForTimeout(400);
    }
    const load = await pageLoad(h, h.ids.large, 3);
    return { files, switched, treeMs, pickerMs: picker, load };
  },

  async conversations(h) {
    const load = await pageLoad(h, h.ids.hub, 4);
    await open(h, h.ids.hub);
    const listed = await h.page.locator("[data-sidebar-row]").count();
    const memory = await rendererMemory(h.page, h.cdp);
    const middle = await h.page.evaluate(() => {
      const row = [...document.querySelectorAll("[data-sidebar-row]")].find((el) => el.getBoundingClientRect().top > 200);
      const box = (row ?? document.querySelector("[data-sidebar-row]")).getBoundingClientRect();
      return [box.x + 60, box.y + 10];
    });
    await h.page.mouse.move(...middle);
    const top = () => h.page.evaluate(() => {
      let el = document.querySelector("[data-sidebar-row]");
      while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      return el ? [el.scrollTop, el.scrollHeight] : [0, 0];
    });
    // Opening a conversation reveals its row, which can leave the list at either end.
    const [from, height] = await top();
    const direction = from > height / 2 ? -1 : 1;
    const scroll = await timed(h.page, async () => {
      for (let tick = 0; tick < 50; tick++) {
        await h.page.mouse.wheel(0, 120 * direction);
        await h.page.waitForTimeout(16);
      }
    }, 300);
    const travelled = Math.abs((await top())[0] - from);
    await h.page.evaluate(() => {
      let el = document.querySelector("[data-sidebar-row]");
      while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      if (el) el.scrollTop = 0;
    });
    await h.page.waitForTimeout(500);
    // Reading a conversation can move its row, and only rows near the view exist, so pick each
    // next one from those on screen.
    const switches = [];
    for (let index = 0; index < 6; index++) {
      const next = await h.page.evaluate((environment) => {
        const at = decodeURIComponent(location.pathname);
        const shown = [...document.querySelectorAll(`[data-sidebar-row^="${environment}:mcp:"]`)].filter((row) => {
          const box = row.getBoundingClientRect();
          return box.top > 120 && box.bottom < innerHeight - 80;
        }).map((row) => row.getAttribute("data-sidebar-row").slice(environment.length + 1));
        return shown.filter((id) => !at.endsWith(`/${id}`))[1];
      }, h.server.environmentId);
      switches.push(await switchTo(h, next));
    }
    await open(h, h.ids.hub);
    const typing = await typeKeys(h, "check the helpers");
    const send = [];
    for (let index = 0; index < 3; index++) {
      send.push(await sendMessage(h, h.ids.hub));
      await settleTurn(h, h.ids.hub);
    }
    await h.page.keyboard.press("ControlOrMeta+k");
    const input = h.page.locator('[role="dialog"] input').first();
    await input.waitFor({ timeout: 10_000 });
    let search = null;
    if (Number(values.threads) > 7) {
      const at = performance.now();
      await input.fill("Archive topic 7");
      await h.page.locator('[role="dialog"]').getByText("Archive topic 7", { exact: true }).first().waitFor({ timeout: 20_000 });
      search = Math.round(performance.now() - at);
      await shot(h, "conversations");
    }
    await h.page.keyboard.press("Escape");
    if (Number(values.threads) >= 100) assert(travelled > 3_000, `the sidebar scrolled ${travelled} px`);
    return { load, rowsInDom: listed, sidebarHeightPx: height, memory, scroll: { ...scroll, travelledPx: travelled }, switches, typing, send, searchMs: search };
  },

  async idle(h) {
    const seconds = Number(values["idle-seconds"]);
    await open(h, h.ids.hub);
    // The server compacts its database once, about a minute after it starts. That is not idling.
    await sleep(90_000);
    const withClient = await idleWindow(h, seconds, true);
    assert((withClient.children?.cpuPct ?? 0) < 1, "an agent was still working, so the app was not idle");
    await h.page.goto("about:blank");
    await sleep(5_000);
    return { withClient, serverOnly: await idleWindow(h, seconds, false) };
  },

  async soak(h) {
    const minutes = Number(values["soak-minutes"]);
    await open(h, h.ids.hub);
    const until = Date.now() + minutes * 60_000;
    const every = Math.max(30_000, (minutes * 60_000) / 20);
    const samples = [];
    const counts = { sends: 0, switches: 0, toggles: 0, documents: 0, missedClicks: 0 };
    // Rows reorder just after a turn ends, and a click can land between them. Click again, and say so.
    const visit = async (id) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await switchTo(h, id, 500);
        } catch (error) {
          if (attempt === 3) throw error;
          counts.missedClicks++;
          await h.page.waitForTimeout(1_000);
        }
      }
    };
    let nextSample = 0;
    const began = Date.now();
    // The timeline page holding the document keeps its panel open, as a person's would.
    while (Date.now() < until || samples.length < 3) {
      if (Date.now() >= nextSample) {
        const server = (await usage(h)).server;
        samples.push({ minute: round((Date.now() - began) / 60_000, 2), ...(await rendererMemory(h.page, h.cdp)), serverMB: round(server.footprintMB ?? server.residentMB), ...counts });
        nextSample = Date.now() + every;
        // Preserve intermediate readings if a later gesture fails.
        fs.appendFileSync(values.out + ".ndjson", JSON.stringify(samples.at(-1)) + "\n");
        log(h.target.label, "soak", JSON.stringify(samples.at(-1)));
      }
      await sendMessage(h, h.ids.hub);
      await settleTurn(h, h.ids.hub);
      counts.sends++;
      await visit(h.ids.long);
      await wheelUp(h);
      for (let index = 0; index < 2; index++) {
        await h.page.keyboard.press("ControlOrMeta+b");
        await h.page.waitForTimeout(350);
        counts.toggles++;
      }
      await visit(h.ids.doc);
      counts.documents++;
      await visit(h.ids.hub);
      counts.switches += 3;
      await sleep(Number(values["soak-pause"]) * 1_000);
    }
    return { minutes, samples };
  },
};

/** A fresh navigation with a warm HTTP cache, until the conversation and its composer are usable. */
async function pageLoad(h, id, times) {
  const loads = [];
  for (let index = 0; index < times; index++) {
    await h.page.goto("about:blank");
    const url = `${h.server.origin}/${h.server.environmentId}/${id}`;
    await h.page.goto(url, { waitUntil: "commit" });
    const reading = await h.page.evaluate(([row, composer]) => new Promise((resolve) => {
      const seen = {};
      const tick = (ts) => {
        if (!seen.sidebar && document.querySelector("[data-sidebar-row]")) seen.sidebar = ts;
        if (!seen.rows && document.querySelector(row) && !document.querySelector("[data-timeline-loading]")) seen.rows = ts;
        if (!seen.composer && document.querySelector(composer)) seen.composer = ts;
        if (seen.sidebar && seen.rows && seen.composer) resolve(seen);
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }), [ROW, COMPOSER]);
    // Usable means a key lands, not only that the editor exists.
    await h.page.locator(COMPOSER).first().click();
    await h.page.keyboard.press("x");
    await h.page.waitForFunction((composer) => document.querySelector(composer).textContent.includes("x"), COMPOSER);
    const typed = await h.page.evaluate(() => performance.now());
    await h.page.keyboard.press("Backspace");
    loads.push({ sidebarMs: Math.round(reading.sidebar), rowsMs: Math.round(reading.rows), composerMs: Math.round(reading.composer), typedMs: Math.round(typed) });
    await h.page.waitForTimeout(800);
  }
  return loads.slice(1);
}

const python = process.platform === "darwin" ? "/usr/bin/python3" : "python3";
async function rusage(pids) {
  const { stdout } = await exec(python, [path.join(here, "rusage.py"), ...pids.map(String)]);
  return Object.values(JSON.parse(stdout)).filter(Boolean);
}
const total = (readings) =>
  readings.reduce((sum, entry) => {
    for (const [key, value] of Object.entries(entry)) sum[key] = (sum[key] ?? 0) + value;
    return sum;
  }, {});
async function usage(h) {
  const under = await descendants(h.server.pid);
  const clients = await descendants(process.pid).then(async (all) => {
    const mine = new Set([h.server.pid, ...under]);
    const { stdout } = await exec("ps", ["-o", "pid=,command=", "-p", all.join(",")]).catch((error) => error);
    return stdout.trim().split("\n").filter((line) => /chrom|headless/i.test(line)).map((line) => Number(line.trim().split(/\s+/)[0])).filter((pid) => !mine.has(pid));
  });
  return {
    at: performance.now(),
    server: total(await rusage([h.server.pid])),
    children: total(await rusage(under.length ? under : [0])),
    browser: total(await rusage(clients.length ? clients : [0])),
    counts: { children: under.length, browser: clients.length },
  };
}
function diffUsage(before, after) {
  const seconds = (after.at - before.at) / 1_000;
  const side = (name) => {
    const [from, to] = [before[name], after[name]];
    if (to.cpuMs === undefined) return null;
    const rate = (key) => (to[key] === undefined ? undefined : round((to[key] - from[key]) / seconds, 2));
    return {
      cpuPct: round((to.cpuMs - from.cpuMs) / seconds / 10, 2),
      idleWakeupsPerS: rate("idleWakeups"), interruptWakeupsPerS: rate("interruptWakeups"), contextSwitchesPerS: rate("contextSwitches"),
      diskWriteBytesPerS: rate("diskWriteBytes"), logicalWriteBytesPerS: rate("logicalWriteBytes"),
      milliWatts: rate("energyMilliJ"), residentMB: round(to.residentMB), footprintMB: round(to.footprintMB),
    };
  };
  return { seconds: round(seconds), server: side("server"), children: side("children"), browser: side("browser"), counts: after.counts };
}

/** SQLite's data_version moves when another connection commits, so polling it counts commits. */
async function idleWindow(h, seconds, client) {
  const file = ["statev2.sqlite", "state.sqlite"].map((name) => path.join(h.server.base, "userdata", name)).find((name) => fs.existsSync(name));
  assert(file, "no server database found");
  const db = new DatabaseSync(file, { readOnly: true });
  const version = db.prepare("PRAGMA data_version");
  const wal = () => fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  const stamp = () => fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const before = await usage(h);
  const walBefore = wal();
  let last = version.get().data_version;
  let lastStamp = stamp();
  const commitsAt = [];
  let walTouches = 0;
  const cpu = client ? rendererCpu(h.cdp, seconds) : undefined;
  const began = performance.now();
  while (performance.now() - began < seconds * 1_000) {
    const now = version.get().data_version;
    if (now !== last) commitsAt.push(round((performance.now() - began) / 1_000, 2));
    last = now;
    const touched = stamp();
    if (touched !== lastStamp) walTouches++;
    lastStamp = touched;
    await sleep(25);
  }
  const renderer = await cpu;
  const after = await usage(h);
  db.close();
  return { ...diffUsage(before, after), renderer, commits: commitsAt.length, commitsPerMin: round((commitsAt.length / seconds) * 60), commitsAt: commitsAt.slice(0, 40), walTouches, walGrowthBytes: wal() - walBefore };
}

/** Requests every 25 ms: how long the server's event loop makes an unrelated request wait. */
function pinger(origin) {
  let on = true;
  const times = [];
  const loop = (async () => {
    while (on) {
      const at = performance.now();
      await fetch(`${origin}/.well-known/t3/environment`).then((response) => response.arrayBuffer(), () => undefined);
      times.push(performance.now() - at);
      await sleep(25);
    }
  })();
  return () => {
    on = false;
    void loop;
    return { p50: round(median(times), 2), p95: round(quantile(times, 0.95), 2), p99: round(quantile(times, 0.99), 2), max: round(Math.max(...times), 1), count: times.length };
  };
}

// ---------------------------------------------------------------- runs

async function runOnce(target, cases) {
  const home = homeOf(target.label);
  await clone(seedOf(target.label), home);
  const ids = JSON.parse(fs.readFileSync(path.join(home, "ids.json"), "utf8"));
  const started = machine();
  const server = await startServer({ target, home, base: path.join(home, "base") });
  const result = { label: target.label, started, serverReadyMs: server.readyMs, cases: {}, failed: {} };
  let browser;
  try {
    // A long soak would otherwise read growing machine code as a leak.
    const flags = cases.includes("soak") ? ["--js-flags=--no-opt --no-maglev --no-sparkplug"] : [];
    const opened = await openBrowser({ chromium: playwrightFrom(harness).chromium, server, flags });
    browser = opened.browser;
    result.chromium = browser.version();
    const h = { ...opened, server, target, home, ids, project: path.join(home, "project") };
    for (const name of cases) {
      const at = Date.now();
      try {
        result.cases[name] = await CASES[name](h);
        log(target.label, name, `done in ${Math.round((Date.now() - at) / 1_000)} s`);
      } catch (error) {
        result.failed[name] = error.message.split("\n").slice(0, 3).join(" ");
        log(target.label, name, "FAILED", result.failed[name]);
        await shot(h, `${name}-failed`).catch(() => undefined);
      }
    }
  } finally {
    await browser?.close().catch(() => undefined);
    await server.stop();
  }
  result.ended = machine();
  return result;
}

if (command === "seed") {
  const prepared = prepareAgent({ dir: agentDir, harness });
  for (const target of targets) {
    await seed(target, prepared);
    log(target.label, "seeded");
  }
} else if (command === "run") {
  const cases = values.only.split(",").filter(Boolean);
  for (const name of cases) if (!CASES[name]) throw new Error(`Unknown case ${name}`);
  const out = path.resolve(values.out);
  const report = { options: { ...values, home: undefined }, specs: targets.map(({ label, spec }) => ({ label, spec: path.basename(spec) })), runs: [] };
  for (let index = 0; index < Number(values.rounds); index++) {
    const order = index % 2 === 0 ? targets : [...targets].reverse();
    for (const target of order) {
      log(`round ${index + 1}/${values.rounds}`, target.label);
      report.runs.push({ round: index, ...(await runOnce(target, cases)) });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
    }
  }
  const failures = report.runs.flatMap((run) => Object.entries(run.failed).map(([name, why]) => `${run.label} ${name}: ${why}`));
  for (const line of failures) console.error("FAILED", line);
  process.exitCode = failures.length ? 1 : 0;
} else {
  throw new Error("Use: workloads.mjs seed|run --target label=kind:path --harness <candidate checkout> --home <dir>");
}
process.exit();
