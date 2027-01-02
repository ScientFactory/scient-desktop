#!/usr/bin/env node
// Synthetic streaming comparison. Only run with freshly allocated runner homes.
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import {
  exec,
  log,
  machine,
  makeProject,
  openBrowser,
  playwrightFrom,
  prepareAgent,
  prepareHome,
  rendererCpu,
  resolveTarget,
  sleep,
  startServer,
  startThread,
  threadStatus,
  timed,
} from "./lib.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: "string", multiple: true }, // label=kind:path
    harness: { type: "string" }, // candidate checkout: replay agent and playwright-core
    home: { type: "string" }, // parent directory for the seeded homes
    out: { type: "string" },
    only: { type: "string", default: "stream-scroll" },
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
  return {
    label: entry.slice(0, at),
    ...resolveTarget(entry.slice(at + 1), process.execPath),
    spec: entry.slice(at + 1),
  };
});
const harness = path.resolve(values.harness);
assertHome();
function assertHome() {
  if (
    !process.env.RUNNER_TEMP ||
    path.resolve(values.home) !== path.resolve(process.env.RUNNER_TEMP, "live-fixtures")
  )
    throw Error("Dedicated runner temp directory required");
  if (
    targets.some(
      (t) => !["reference", "normal", "direct", "local"].includes(t.label),
    )
  )
    throw Error("Unexpected trial");
}

const ROW = "[data-timeline-row-id]";
const SCROLLER = ".messages-timeline-scroll";
const homeOf = (label) =>
  path.join(path.resolve(values.home), label === "reference" ? "reference" : "normal");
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
    ids.stream = await startThread(server, project, {
      title: "Bench stream",
      model: "bench-heavy",
      turns: Number(values["long-turns"]),
    });
    await server.cli([
      "thread",
      "configure",
      ids.stream,
      "--provider",
      "devReplay",
      "--model",
      "answer",
      "--json",
    ]);
    // The same conversation with its answer finished: the control for scrolling during one.
    ids.answered = await startThread(server, project, {
      title: "Bench answered",
      model: "bench-heavy",
      turns: Number(values["long-turns"]),
    });
    await server.cli([
      "thread",
      "configure",
      ids.answered,
      "--provider",
      "devReplay",
      "--model",
      "answer",
      "--json",
    ]);
    await server.cli(["thread", "send", ids.answered, "Write a long answer", "--wait", "--json"]);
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
  await exec(
    "cp",
    process.platform === "darwin" ? ["-Rpc", from, to] : ["-a", "--reflink=auto", from, to],
  );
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
const WHEEL = { ticks: 50, px: 120 };
/** Loads enough history first, then wheels up from the bottom and checks the distance travelled. */
async function wheelUp(h, { preload = true } = {}) {
  const scroller = h.page.locator(SCROLLER).first();
  const measure = () =>
    scroller.evaluate((el) => ({ max: el.scrollHeight - el.clientHeight, top: el.scrollTop }));
  const distance = WHEEL.ticks * WHEEL.px;
  for (
    let attempt = 0;
    preload && attempt < 30 && (await measure()).max < distance + 3_000;
    attempt++
  ) {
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
  const reading = await timed(
    h.page,
    async () => {
      for (let tick = 0; tick < WHEEL.ticks; tick++) {
        await h.page.mouse.wheel(0, -WHEEL.px);
        await h.page.waitForTimeout(16);
      }
    },
    300,
    SCROLLER,
  );
  const end = await measure();
  // Where the reader is after scrolling must stay put while text keeps arriving below.
  const anchor = () =>
    h.page.evaluate((selector) => {
      const top = document.querySelector(selector).getBoundingClientRect().top;
      const row = [...document.querySelectorAll("[data-timeline-row-id]")].find(
        (el) => el.getBoundingClientRect().bottom > top + 60,
      );
      return row
        ? [row.getAttribute("data-timeline-row-id"), row.getBoundingClientRect().top]
        : null;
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

const CASES = {
  async "stream-scroll"(h) {
    const height = () =>
      h.page
        .locator(SCROLLER)
        .first()
        .evaluate((el) => el.scrollHeight);
    /** Back and forth inside the newest text, so the rows being written stay on screen. */
    const within = async () => {
      const scroller = h.page.locator(SCROLLER).first();
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await h.page.waitForTimeout(500);
      const box = await scroller.boundingBox();
      await h.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      let least = Infinity;
      const at = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      const reading = await timed(
        h.page,
        async () => {
          for (let sweep = 0; sweep < 4; sweep++) {
            for (let tick = 0; tick < 12; tick++) {
              await h.page.mouse.wheel(0, sweep % 2 === 0 ? -60 : 60);
              await h.page.waitForTimeout(16);
            }
            if (sweep === 0) least = await at();
          }
        },
        300,
        SCROLLER,
      );
      assert(least > 300, `the sweep only reached ${Math.round(least)} px above the end`);
      return reading;
    };
    /** No input: the view follows the text by itself. */
    const follow = async () => {
      await h.page
        .locator(SCROLLER)
        .first()
        .evaluate((el) => (el.scrollTop = el.scrollHeight));
      await h.page.waitForTimeout(500);
      const cpu = rendererCpu(h.cdp, 4);
      const reading = await timed(h.page, async () => undefined, 4_000, SCROLLER);
      return { ...reading, cpu: await cpu };
    };
    const gestures = async (times, check) => {
      const out = { follow: [], within: [], away: [] };
      for (let index = 0; index < times; index++)
        for (const [name, run] of [
          ["follow", follow],
          ["within", within],
          ["away", () => wheelUp(h, { preload: false })],
        ]) {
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
    await h.page.evaluate(() => {
      // How long the reveal holds back a line already mounted. This does not measure physical display.
      const start = performance.now();
      const state = (window.__lineProbe = { mounted: null, unmasked: null });
      const sample = () => {
        const now = performance.now() - start;
        if (now > 14000) return;
        const answer = document.querySelector(
          '[data-message-role="assistant"] .chat-markdown[data-streaming]',
        );
        if (answer?.textContent?.trim()) {
          state.mounted ??= now;
          const front = parseFloat(answer.style.getPropertyValue("--reveal-front"));
          const line = parseFloat(answer.style.getPropertyValue("--reveal-line"));
          if (!answer.classList.contains("streamed-reveal") || front >= line) {
            state.unmasked = now;
            return;
          }
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await h.server.cli(["thread", "send", h.ids.stream, "Write a long answer", "--json"]);
    await sleep(15_000);
    const streaming = await gestures(3, async (name, reading) => {
      assert(reading.mutations > 0 || name === "away", `nothing was written during ${name}`);
    });
    assert(
      (await threadStatus(h.server, h.ids.stream)) === "running",
      "the answer ended during the gestures",
    );
    assert(
      streaming.follow.every((entry) => entry.grewPx > 100),
      "the answer did not grow while followed",
    );
    await shot(h, "stream-scroll");
    const checks = await h.page.evaluate(() => ({
      trial: window.__trial,
      counts: window.__trialCounts,
      line: window.__lineProbe,
    }));
    assert(checks.trial === h.target.label, "trial mismatch");
    if (checks.trial === "direct")
      assert(checks.counts.bypass > 0 && !checks.counts.apply, "direct failed");
    if (["normal", "local"].includes(checks.trial)) {
      assert(checks.counts.apply > 0 && !checks.counts.limits, "reveal timing path changed");
      checks.probe = await h.page.evaluate(() => {
        const box = document.createElement("div");
        box.className = "streamed-reveal";
        box.style.setProperty("--reveal-line", "25px");
        const child = box.appendChild(document.createElement("span"));
        document.body.appendChild(box);
        try {
          return [0, 8.25, 25, 127.5, 2048].map((front) => {
            box.style.setProperty("--reveal-front", front + "px");
            const view = getComputedStyle(box);
            const inner = getComputedStyle(child);
            return {
              height: view.maxHeight,
              mask: view.maskImage,
              child: ["--reveal-front", "--reveal-ink"].map((n) => inner.getPropertyValue(n)),
            };
          });
        } finally {
          box.remove();
        }
      });
      const sample = checks.probe[3];
      assert(sample.height === "127.5px" && sample.mask.includes("102.5px"), "mask changed");
      for (const value of sample.child)
        assert((value === "0px") === (checks.trial === "local"), "unexpected inheritance");
    }
    return { finished, streaming, checks };
  },
};
async function runOnce(target, cases) {
  process.env.TRIAL = target.label;
  // Each server starts after the previous one exits. Select the production assets before startup.
  if (target.label !== "reference") {
    const dist = path.join(harness, "apps/web/dist");
    const local = target.label === "local";
    const desired = dist + (local ? "-local" : "-control");
    if (fs.existsSync(desired)) {
      fs.renameSync(dist, dist + (local ? "-control" : "-local"));
      fs.renameSync(desired, dist);
    }
  }
  const home = homeOf(target.label);
  await clone(seedOf(target.label), home);
  const ids = JSON.parse(fs.readFileSync(path.join(home, "ids.json"), "utf8"));
  const started = machine();
  const server = await startServer({ target, home, base: path.join(home, "base") });
  const result = {
    label: target.label,
    started,
    serverReadyMs: server.readyMs,
    cases: {},
    failed: {},
  };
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
  const report = {
    options: { ...values, home: undefined },
    specs: targets.map(({ label, spec }) => ({ label, spec: path.basename(spec) })),
    runs: [],
  };
  for (let index = 0; index < Number(values.rounds); index++) {
    const order = index % 2 === 0 ? targets : [...targets].reverse();
    for (const target of order) {
      log(`round ${index + 1}/${values.rounds}`, target.label);
      report.runs.push({ round: index, ...(await runOnce(target, cases)) });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
    }
  }
  const failures = report.runs.flatMap((run) =>
    Object.entries(run.failed).map(([name, why]) => `${run.label} ${name}: ${why}`),
  );
  for (const line of failures) console.error("FAILED", line);
  process.exitCode = failures.length ? 1 : 0;
} else {
  throw new Error(
    "Use: workloads.mjs seed|run --target label=kind:path --harness <candidate checkout> --home <dir>",
  );
}
process.exit();
