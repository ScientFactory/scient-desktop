#!/usr/bin/env node
// Time from starting the desktop process until its composer accepts a key, and the whole app's
// memory once settled. Runs any Electron build that honors --remote-debugging-port. Meant for
// Linux CI under xvfb: on macOS a fake HOME has no login keychain and the app would block on a
// dialog, and a real HOME is someone's profile.
//
// electron-launch.mjs --target label=<app spec> ... --harness <candidate checkout> --homes <dir>
//   app spec: unpackaged:<checkout>   electron + apps/desktop/dist-electron (after build:desktop)
//             packaged:<executable>   an extracted AppImage's or unpacked build's executable
//             plain:<executable>@<url> a bare Chromium, only to test this script
//   --homes: the directory `workloads.mjs seed` filled, with one <label>.seed per target
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { descendants, exec, isolatedEnv, log, machine, playwrightFrom, round, sleep } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    target: { type: "string", multiple: true },
    harness: { type: "string" },
    homes: { type: "string" },
    out: { type: "string" },
    rounds: { type: "string", default: "3" },
    launches: { type: "string", default: "4" },
    settle: { type: "string", default: "20" },
    // After the last launch of a round: keep using the app and sample its whole memory.
    "soak-minutes": { type: "string", default: "0" },
    "soak-pause": { type: "string", default: "45" },
    shots: { type: "string" },
    // Linux with passwordless sudo: empties the page cache before each round's first launch.
    "drop-caches": { type: "boolean", default: false },
  },
});
const COMPOSER = '.ProseMirror[contenteditable="true"]';
const { chromium } = playwrightFrom(path.resolve(values.harness));
const targets = values.target.map((entry) => {
  const at = entry.indexOf("=");
  const [kind, ...rest] = entry.slice(at + 1).split(":");
  return { label: entry.slice(0, at), kind, at: rest.join(":") };
});

function commandOf({ kind, at }) {
  if (kind === "unpackaged") {
    const desktop = path.join(path.resolve(at), "apps/desktop");
    return { command: createRequire(path.join(desktop, "package.json"))("electron"), args: [desktop], cwd: desktop };
  }
  if (kind === "packaged") return { command: path.resolve(at), args: [], cwd: path.dirname(path.resolve(at)) };
  const [command, url] = at.split("@");
  return { command, args: ["--headless", url], cwd: path.dirname(command) };
}

/** One launch against `home`; the profile and server state stay for the next launch. */
async function launch(target, home, shotName, soakMinutes = 0) {
  const { command, args, cwd } = commandOf(target);
  const base = path.join(home, "base");
  const env = {
    ...isolatedEnv({ home, base }),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    T3CODE_HOME: base,
    SCIENT_NEXT_HOME: base,
    SCIENT_DEV_IDENTITY: "off",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_DISABLE_AUTO_UPDATE: "true",
    OTEL_SDK_DISABLED: "true",
    PATH: [path.join(base, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  };
  for (const name of ["VITE_DEV_SERVER_URL", "VITE_HTTP_URL", "VITE_WS_URL", "ELECTRON_RUN_AS_NODE"]) delete env[name];
  const extra = [
    "--remote-debugging-port=0",
    ...(process.platform === "linux" ? ["--no-sandbox", "--password-store=basic"] : []),
    ...(target.kind === "plain" ? [`--user-data-dir=${path.join(home, ".config/plain")}`] : []),
  ];
  const spawnedAt = Date.now();
  const since = () => Date.now() - spawnedAt;
  const child = spawn(command, [...args, ...extra], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output = (output + chunk).slice(-20_000)));
  const until = async (what, check, timeoutMs = 120_000, everyMs = 15) => {
    for (;;) {
      const value = await check();
      if (value) return value;
      if (child.exitCode !== null || child.signalCode) throw new Error(`the app exited ${child.exitCode ?? child.signalCode} before ${what}`);
      if (since() > timeoutMs) throw new Error(`no ${what} within ${timeoutMs} ms`);
      await sleep(everyMs);
    }
  };
  let browser;
  const times = {};
  try {
    const endpoint = await until("DevTools", () => /DevTools listening on (ws:\/\/\S+)/.exec(output)?.[1]);
    times.devtoolsMs = since();
    browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap((context) => context.pages());
    await until("window", () => pages().length > 0);
    times.windowMs = since();
    const look = async (selector) => {
      for (const page of pages()) if (await page.evaluate((s) => document.querySelector(s)?.checkVisibility() === true, selector).catch(() => false)) return page;
      return undefined;
    };
    if (target.kind !== "plain") {
      await until("sidebar", () => look("[data-sidebar-row]"));
      times.sidebarMs = since();
    }
    let page;
    let clicked = false;
    page = await until("composer", async () => {
      const found = await look(COMPOSER);
      if (found || clicked || since() - (times.sidebarMs ?? 0) < 10_000) return found;
      // A first launch can rest on a setup page; opening a conversation is the user's next step.
      clicked = true;
      const host = await look("[data-sidebar-row]");
      await host?.locator('[data-sidebar-row*="mcp:"]').first().click();
      return undefined;
    });
    times.composerMs = since();
    times.openedConversation = clicked;
    await page.locator(COMPOSER).first().click();
    await page.keyboard.press("x");
    await page.waitForFunction((selector) => document.querySelector(selector).textContent.includes("x"), COMPOSER);
    times.usableMs = since();
    const paint = await page.evaluate(() => {
      const first = performance.getEntriesByName("first-contentful-paint")[0];
      return { origin: performance.timeOrigin, first: first?.startTime ?? null, url: location.origin + location.pathname };
    });
    times.navigationMs = Math.round(paint.origin - spawnedAt);
    times.firstPaintMs = paint.first === null ? null : Math.round(paint.origin + paint.first - spawnedAt);
    await page.keyboard.press("Backspace");
    await sleep(Number(values.settle) * 1_000);
    times.memory = await memory(child.pid);
    times.stillEditable = Boolean(await look(COMPOSER));
    if (!times.stillEditable) throw Error("composer disappeared after launch");
    if (soakMinutes > 0) {
      try {
        times.soak = await soak(page, child.pid, soakMinutes);
      } catch (error) {
        times.soakFailed = error.message.split("\n")[0];
        failed++;
      }
    }
    if (values.shots) {
      fs.mkdirSync(values.shots, { recursive: true });
      await page.screenshot({ path: path.join(values.shots, `${shotName}.png`), timeout: 10_000 }).catch(() => undefined);
    }
    return times;
  } finally {
    await browser?.close().catch(() => undefined);
    const all = [child.pid, ...(await descendants(child.pid))];
    try { process.kill(child.pid, "SIGTERM"); } catch {}
    for (let waited = 0; waited < 100 && child.exitCode === null && child.signalCode === null; waited++) await sleep(100);
    for (const pid of all) try { process.kill(pid, "SIGKILL"); } catch {}
  }
}

/** Opens conversations in turn and sends one message a round, as light all-day use does. */
async function soak(page, pid, minutes) {
  const samples = [];
  const began = Date.now();
  const every = Math.max(20_000, (minutes * 60_000) / 30);
  const counts = { rounds: 0, sends: 0 };
  const rows = () => page.locator('[data-sidebar-row*="mcp:"]');
  for (let next = 0; ; ) {
    const elapsed = Date.now() - began;
    if (elapsed >= next) {
      samples.push({ minute: round(elapsed / 60_000, 2), ...(await memory(pid)), ...counts });
      log("soak", JSON.stringify(samples.at(-1)));
      next = elapsed + every;
    }
    if (elapsed >= minutes * 60_000) return samples;
    const total = await rows().count();
    for (let index = 0; index < Math.min(4, total); index++) {
      await rows().nth(index).click();
      await page.waitForSelector("[data-timeline-row-id]", { timeout: 20_000 });
      await sleep(1_000);
    }
    const text = `soak round ${counts.rounds}`;
    await page.locator(COMPOSER).first().click();
    await page.keyboard.type(text, { delay: 15 });
    await page.keyboard.press("Enter");
    await page.waitForFunction((needle) => [...document.querySelectorAll('[data-message-role="user"]')].some((row) => row.textContent.includes(needle)), text, { timeout: 15_000 });
    counts.sends++;
    counts.rounds++;
    await sleep(Number(values["soak-pause"]) * 1_000);
  }
}

/** PSS counts shared pages once across processes; elsewhere the macOS footprint does. */
async function memory(root) {
  const pids = [root, ...(await descendants(root))];
  if (process.platform === "linux") {
    let pssMB = 0;
    for (const pid of pids) {
      const text = await fs.promises.readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => "");
      pssMB += Number(/^Pss:\s+(\d+)/m.exec(text)?.[1] ?? 0) / 1_024;
    }
    return { processes: pids.length, pssMB: round(pssMB) };
  }
  const { stdout } = await exec("/usr/bin/python3", [path.join(here, "rusage.py"), ...pids.map(String)]);
  return { processes: pids.length, footprintMB: round(Object.values(JSON.parse(stdout)).reduce((sum, entry) => sum + (entry?.footprintMB ?? 0), 0)) };
}

const report = { machine: machine(), options: { ...values }, launches: [] };
let failed = 0;
for (let index = 0; index < Number(values.rounds); index++) {
  for (const target of index % 2 === 0 ? targets : [...targets].reverse()) {
    const home = path.join(path.resolve(values.homes), target.label);
    fs.rmSync(home, { recursive: true, force: true });
    await exec("cp", process.platform === "darwin" ? ["-Rpc", `${home}.seed`, home] : ["-a", "--reflink=auto", `${home}.seed`, home]);
    // An unpackaged Scient keeps its state apart from a packaged one, under its development name.
    const state = path.join(home, "base/userdata");
    for (const name of ["scient-next-dev"])
      if (target.kind === "unpackaged" && fs.existsSync(state)) fs.cpSync(state, path.join(home, "base", name), { recursive: true });
    if (values["drop-caches"]) await exec("sudo", ["-n", "sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]);
    for (let turn = 0; turn < Number(values.launches); turn++) {
      const kind = turn === 0 ? "first" : "repeat";
      try {
        const last = turn === Number(values.launches) - 1;
        const reading = await launch(target, home, `${target.label}-${index}-${kind}`, last ? Number(values["soak-minutes"]) : 0);
        report.launches.push({ label: target.label, round: index, kind, load: machine().load[0], ...reading });
        log(target.label, kind, JSON.stringify(reading));
      } catch (error) {
        failed++;
        report.launches.push({ label: target.label, round: index, kind, failed: error.message });
        log(target.label, kind, "FAILED", error.message);
      }
      fs.writeFileSync(values.out, `${JSON.stringify(report, null, 1)}\n`);
      await sleep(2_000);
    }
  }
}
process.exit(failed ? 1 : 0);
