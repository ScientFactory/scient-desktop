// Shared parts of the Scient/T3 workload probes: an isolated server on synthetic state, the free
// replay agent instead of a model, and headless Chromium. No dependency on either product's source
// beyond its CLI, its DOM contract and the candidate's replay agent and playwright-core.
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const exec = promisify(execFile);
export const log = (...args) => console.error(new Date().toISOString().slice(11, 19), ...args);
export const median = (values) => quantile(values, 0.5);
export const quantile = (values, q) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
};
export const round = (value, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Number(value.toFixed(digits));

/**
 * `source:<checkout>` runs apps/server/src/bin.ts with the checkout's built apps/web/dist.
 * `bundle:<dir>` runs <dir>/dist/bin.mjs (the packed npm server). `exe:<file>` runs T3's binary.
 */
export function resolveTarget(spec, node) {
  const [kind, ...rest] = spec.split(":");
  const at = path.resolve(rest.join(":"));
  if (kind === "source")
    return { kind, command: node, prefix: ["src/bin.ts"], cwd: path.join(at, "apps/server"), at };
  if (kind === "bundle")
    return { kind, command: node, prefix: [path.join(at, "dist/bin.mjs")], cwd: at, at };
  if (kind === "exe") return { kind, command: at, prefix: [], cwd: path.dirname(at), at };
  throw new Error(`Unknown target ${spec}`);
}

const REAL_PROVIDERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "githubCopilot",
  "muse",
  "pi",
  "opencode",
  "antigravity",
];

/**
 * The candidate's replay agent with two scenarios of our own, in a directory of its own:
 * `answer` streams one long Markdown answer at about 100 words a second, and `agent-work`
 * alternates written text with shell commands for several minutes. A file named `fast` beside the
 * agent drops every delay, which only seeding uses.
 */
export function prepareAgent({ dir, harness }) {
  const server = path.join(harness, "apps/server");
  const scripts = path.join(dir, "scripts");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(scripts, "dev-replay"), { recursive: true });
  fs.symlinkSync(path.join(server, "testkit"), path.join(dir, "testkit"));
  for (const name of fs.readdirSync(path.join(server, "scripts/dev-replay")))
    fs.copyFileSync(
      path.join(server, "scripts/dev-replay", name),
      path.join(scripts, "dev-replay", name),
    );
  const source = fs.readFileSync(path.join(server, "scripts/dev-replay-agent.ts"), "utf8");
  const patched = source
    .replace(
      "export const SCENARIOS = [",
      `export const SCENARIOS = [
  { id: "answer", name: "Long answer", file: "./dev-replay/answer.ndjson" },
  { id: "agent-work", name: "Agent work", file: "./dev-replay/agent-work.ndjson" },`,
    )
    .replace(
      "Number(process.env.T3_DEV_REPLAY_MAX_DELAY_MS)",
      '(NodeFS.existsSync(new URL("./fast", import.meta.url)) ? 0 : NaN)',
    );
  if (patched.split("answer.ndjson").length !== 2 || !patched.includes("./fast"))
    throw new Error("the replay agent changed shape");
  const agent = path.join(scripts, "dev-replay-agent.ts");
  fs.writeFileSync(agent, patched);
  const update = (value, afterMs) => ({
    type: "emit_inbound",
    frame: {
      kind: "notification",
      method: "session/update",
      params: { sessionId: "probe", update: value },
    },
    ...(afterMs === undefined ? {} : { afterMs }),
  });
  const text = (body) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: body } });
  const transcript = (name, frames) =>
    fs.writeFileSync(
      path.join(scripts, "dev-replay", name),
      [
        {
          type: "transcript_start",
          provider: "acpRegistry",
          protocol: "acp.ndjson-jsonrpc",
          version: "1",
          scenario: name,
        },
        {
          type: "expect_outbound",
          frame: { kind: "request", method: "session/prompt", params: "<any>" },
        },
        ...frames,
        {
          type: "emit_inbound",
          frame: { kind: "response", method: "session/prompt", result: { stopReason: "end_turn" } },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  transcript("answer.ndjson", [
    text(Array.from({ length: 62 }, (_, index) => markdownSection(index)).join("\n\n")),
  ]);
  transcript(
    "agent-work.ndjson",
    Array.from({ length: 110 }, (_, index) => [
      text(`${markdownSection(index)}\n\n`),
      update(
        {
          sessionUpdate: "tool_call",
          toolCallId: `run-${index}`,
          kind: "execute",
          title: `npm test -- module${index}`,
          status: "in_progress",
          rawInput: { command: `npm test -- module${index}` },
        },
        200,
      ),
      update(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: `run-${index}`,
          status: "completed",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: Array.from(
                  { length: 40 },
                  (_, line) => `ok ${line} module${index} case ${line} passed in ${line + 3} ms`,
                ).join("\n"),
              },
            },
          ],
        },
        900,
      ),
    ]).flat(),
  );
  return { agent, fast: path.join(scripts, "fast") };
}

const WORDS =
  "the parser keeps one cursor per file so a second reader never sees a half written row and the cache drops its entry when the owner closes which means a retry starts from a clean state".split(
    " ",
  );
/** About 130 words: prose, and by turns a list, a code block or a table. */
function markdownSection(index) {
  const prose = (from, count) =>
    Array.from({ length: count }, (_, at) => WORDS[(from + at * 7) % WORDS.length]).join(" ");
  const extra = [
    `1. **Readers** ${prose(index, 9)}.\n2. **Writers** ${prose(index + 3, 9)}.\n3. ${prose(index + 5, 12)}.`,
    `\`\`\`ts\n${Array.from({ length: 9 }, (_, line) => `export const step${index}_${line} = (value: number) => value * ${line + 1} + ${index};`).join("\n")}\n\`\`\``,
    `| module | reads | result |\n| --- | ---: | --- |\n${Array.from({ length: 5 }, (_, row) => `| module${row} | ${row * 13 + index} | passed |`).join("\n")}`,
  ][index % 3];
  return `### Step ${index + 1}: ${prose(index, 4)}\n\n${prose(index + 2, 55)} with \`cursor${index}\`. ${prose(index + 9, 25)}.\n\n${extra}`;
}

/** A fresh base dir: every real provider off, the replay agent as the only model. */
export function prepareHome({ home, agent, node }) {
  const base = path.join(home, "base");
  fs.mkdirSync(path.join(base, "userdata"), { recursive: true });
  const bin = path.join(base, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const noModel = path.join(bin, "no-model");
  fs.writeFileSync(noModel, "#!/bin/sh\necho 'probes run no model' >&2\nexit 1\n", { mode: 0o755 });
  for (const name of ["codex", "claude", "gh", "cursor-agent", "opencode"]) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }
  fs.writeFileSync(
    path.join(base, "userdata/settings.json"),
    JSON.stringify({
      defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
      providerInstances: {
        ...Object.fromEntries(
          REAL_PROVIDERS.map((driver) => [
            driver,
            {
              driver,
              enabled: false,
              ...(driver === "codex" ? { config: { binaryPath: noModel } } : {}),
            },
          ]),
        ),
        devReplay: {
          displayName: "Replay (dev)",
          driver: "acpRegistry",
          config: { source: "local", commandPath: node, commandArgs: [agent] },
        },
      },
    }),
  );
  return base;
}

/** Keeps nothing of the caller's accounts, tokens or running Scient/T3 environment. */
export function isolatedEnv({ home, base }) {
  const keep = [
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TERM",
    "SHELL",
    "USER",
    "LOGNAME",
    "CI",
    "DISPLAY",
    "XAUTHORITY",
  ];
  return {
    ...Object.fromEntries(
      keep.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
    ),
    HOME: home,
    USERPROFILE: home,
    PATH: [path.join(base, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    OTEL_SDK_DISABLED: "true",
    T3CODE_DEV_SEED: "0",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    T3CODE_ENVIRONMENT_LABEL: "Workload",
    T3CODE_ENVIRONMENT_MACHINE_KIND: "laptop",
    T3CODE_LINEAR_API_URL: "http://127.0.0.1:13997/graphql",
    SCIENT_NEXT_DEVELOPMENT_STATE: "false",
    SCIENT_DEV_IDENTITY: "off",
  };
}

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** A Git project with `files` source files in nested folders and `commits` commits. */
export async function makeProject({ dir, files, commits = 3 }) {
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of Object.keys(env))
    if (/^GIT_(DIR|WORK_TREE|INDEX)/.test(name)) delete env[name];
  const git = (args) => exec("git", args, { cwd: dir, env, maxBuffer: 1 << 28 });
  await git(["-c", "init.defaultRefFormat=files", "init", "-q", "-b", "main"]);
  const body = (index) =>
    `// module ${index}\nexport interface Options${index} { readonly name: string; readonly limit: number }\n` +
    Array.from(
      { length: 12 },
      (_, line) =>
        `export function task${index}_${line}(input: Options${index}) {\n  return input.limit > ${line} ? input.name.slice(${line}) : "${index}-${line}";\n}\n`,
    ).join("\n");
  for (let index = 0; index < files; index++) {
    const folder = path.join(
      dir,
      `packages/pkg${Math.floor(index / 250)}/src/area${Math.floor(index / 25) % 10}`,
    );
    if (index % 25 === 0) fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `module${index}.ts`), body(index));
  }
  fs.writeFileSync(
    path.join(dir, "notes.md"),
    `# Working notes\n\n${Array.from({ length: 60 }, (_, index) => `## Section ${index + 1}\n\nA paragraph about module ${index} with \`code\`, **bold** text and a [link](./packages/pkg0/src/area0/module${index}.ts).\n\n- first item\n- second item\n\n\`\`\`ts\nexport const value${index} = ${index};\n\`\`\`\n`).join("\n")}`,
  );
  fs.writeFileSync(
    path.join(dir, "sample.ts"),
    Array.from({ length: 12 }, (_, index) => body(index)).join("\n"),
  );
  fs.writeFileSync(path.join(dir, "README.md"), "# Workload project\n");
  const author = [
    "-c",
    "user.email=probe@example.invalid",
    "-c",
    "user.name=probe",
    "-c",
    "commit.gpgsign=false",
  ];
  await git(["add", "."]);
  await git([...author, "commit", "-qm", "initial"]);
  for (let index = 1; index < commits; index++) {
    fs.appendFileSync(path.join(dir, "README.md"), `change ${index}\n`);
    await git([...author, "commit", "-qam", `change ${index}`]);
  }
}

export async function startServer({ target, home, base }) {
  const env = isolatedEnv({ home, base });
  const port = await freePort();
  const errors = path.join(home, "server-stderr.log");
  const spawnedAt = performance.now();
  const child = spawn(
    target.command,
    [...target.prefix, "serve", "--base-dir", base, "--port", String(port), "--host", "127.0.0.1"],
    { cwd: target.cwd, env, stdio: ["ignore", "ignore", fs.openSync(errors, "w")], detached: true },
  );
  const origin = `http://127.0.0.1:${port}`;
  let readyMs;
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}; see ${errors}`);
    const ok = await fetch(`${origin}/.well-known/t3/environment`).then(
      (response) => response.ok,
      () => false,
    );
    if (ok && fs.existsSync(path.join(base, "userdata/server-runtime.json"))) {
      readyMs = performance.now() - spawnedAt;
      break;
    }
    if (attempt > 3_000) throw new Error(`server never became ready; see ${errors}`);
    await sleep(50);
  }
  const { environmentId } = await (await fetch(`${origin}/.well-known/t3/environment`)).json();
  const cli = async (args, { allow = [0], timeout = 180_000 } = {}) => {
    try {
      const { stdout } = await exec(
        target.command,
        [...target.prefix, ...args, "--base-dir", base],
        {
          cwd: target.cwd,
          env,
          timeout,
          maxBuffer: 1 << 26,
        },
      );
      return stdout;
    } catch (error) {
      if (allow.includes(error.code)) return error.stdout;
      // Output can carry a pairing token, so only name the command.
      throw new Error(
        `${args.slice(0, 2).join(" ")} exited ${error.code}: ${String(error.stderr).slice(0, 400)}`,
      );
    }
  };
  return {
    pid: child.pid,
    origin,
    environmentId,
    readyMs: Math.round(readyMs),
    cli,
    base,
    async stop() {
      const below = await descendants(child.pid);
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {}
      for (
        let waited = 0;
        waited < 100 && child.exitCode === null && child.signalCode === null;
        waited++
      )
        await sleep(100);
      for (const pid of [child.pid, ...below]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    },
  };
}

export async function descendants(root) {
  const { stdout } = await exec("ps", ["-axo", "pid=,ppid="]);
  const children = new Map();
  for (const line of stdout.trim().split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found = [];
  const queue = [root];
  while (queue.length > 0)
    for (const pid of children.get(queue.shift()) ?? []) {
      found.push(pid);
      queue.push(pid);
    }
  return found;
}

/** Starts a replayed thread; the provider's catalog can lag the first call, so that is retried. */
export async function startThread(server, project, { title, model, turns = 1, wait = true }) {
  const args = [
    "thread",
    "start",
    project,
    `Start ${title}`,
    "--title",
    title,
    "--provider",
    "devReplay",
    "--model",
    model,
    "--json",
  ];
  let out;
  for (let attempt = 0; ; attempt++) {
    try {
      out = await server.cli([...args, ...(wait ? ["--wait"] : [])], { allow: [0, 2] });
      break;
    } catch (error) {
      if (attempt > 40 || !/not advertised/.test(error.message)) throw error;
      await sleep(1_500);
    }
  }
  const { threadId } = JSON.parse(out);
  for (let turn = 1; turn < turns; turn++)
    await server.cli(["thread", "send", threadId, `Turn ${turn + 1}`, "--wait", "--json"], {
      allow: [0, 2],
    });
  return threadId;
}

export const threadStatus = async (server, threadId) =>
  JSON.parse(await server.cli(["thread", "show", threadId, "--messages", "0", "--json"])).thread
    .status;

export async function pool(count, limit, work) {
  const results = new Array(count);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, count) }, async () => {
      while (next < count) {
        const index = next++;
        results[index] = await work(index);
      }
    }),
  );
  return results;
}

export const playwrightFrom = (checkout) =>
  createRequire(path.join(checkout, "scripts/package.json"))("playwright-core");

export async function openBrowser({ chromium, server, flags = [] }) {
  const browser = await chromium.launch({
    headless: true,
    args: ["--enable-gpu-rasterization", "--enable-precise-memory-info", ...flags],
  });
  const context = await browser.newContext({
    viewport: { width: 1512, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const out = await server.cli(["pair", "--label", "workload-probe"]);
  const pairing = /https?:\/\/\S+\/pair#token=\S+/.exec(out)?.[0];
  if (!pairing) throw new Error("pair printed no URL");
  await page.addInitScript((mode) => {
    window.__trial = mode;
    window.__trialCounts = { apply: 0, limits: 0, bypass: 0, scoped: false };
    if (mode === "scoped" || mode === "brief") {
      for (const name of ["--reveal-front", "--reveal-ink"]) {
        CSS.registerProperty({ name, inherits: false, syntax: "<length>", initialValue: "0px" });
      }
      window.__trialCounts.scoped = true;
    }
  }, process.env.TRIAL);
  await page.addInitScript(PAGE_PROBES);
  await page.goto(pairing);
  await page.waitForSelector("[data-sidebar-row]", { timeout: 90_000 });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { browser, context, page, cdp };
}

/** Event Timing, long animation frames and a frame clock, recorded only between begin and end. */
const PAGE_PROBES = `(() => {
  if (window.__probe || window.top !== window) return;
  const probe = (window.__probe = { on: false, events: [], loaf: [], frames: [], mutations: 0 });
  new PerformanceObserver((list) => {
    if (probe.on) for (const e of list.getEntries()) probe.events.push([e.name, e.startTime, e.duration, e.interactionId ?? 0, e.processingEnd - e.startTime]);
  }).observe({ type: "event", durationThreshold: 16 });
  new PerformanceObserver((list) => {
    if (probe.on) for (const e of list.getEntries()) probe.loaf.push([e.startTime, e.duration, e.blockingDuration]);
  }).observe({ type: "long-animation-frame" });
  const watch = new MutationObserver((records) => { probe.mutations += records.length; });
  probe.begin = (selector) => {
    const run = (probe.run = (probe.run ?? 0) + 1);
    Object.assign(probe, { on: true, events: [], loaf: [], frames: [], mutations: 0, t0: performance.now() });
    const root = selector && document.querySelector(selector);
    if (root) watch.observe(root, { childList: true, characterData: true, subtree: true });
    const tick = (ts) => { if (!probe.on || probe.run !== run) return; probe.frames.push(ts); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  probe.end = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
    probe.on = false;
    watch.disconnect();
    const since = (e) => e[0] >= probe.t0 - 5;
    const gaps = probe.frames.slice(1).map((ts, i) => ts - probe.frames[i]);
    const missed = gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / (1000 / 60)) - 1), 0);
    const inputs = probe.events.filter((e) => e[1] >= probe.t0 - 5 && e[3] > 0);
    const loaf = probe.loaf.filter(since);
    resolve({
      paintMs: inputs.length ? Math.max(...inputs.map((e) => e[2])) : null,
      processingMs: inputs.length ? Math.round(Math.max(...inputs.map((e) => e[4]))) : null,
      loafMs: Math.round(loaf.reduce((sum, e) => sum + e[1], 0)),
      loafCount: loaf.length,
      blockingMs: Math.round(loaf.reduce((sum, e) => sum + e[2], 0)),
      longestFrameMs: Math.round(Math.max(0, ...gaps)),
      missedPct: Math.round((missed / Math.max(1, missed + gaps.length)) * 1000) / 10,
      frames: gaps.length,
      mutations: probe.mutations,
      wallMs: Math.round(performance.now() - probe.t0),
    });
  }, 30))));
})()`;

export async function timed(page, act, settleMs, selector) {
  await page.evaluate((root) => window.__probe.begin(root), selector);
  await act();
  await page.waitForTimeout(settleMs);
  return page.evaluate(() => window.__probe.end());
}

export async function rendererMemory(page, cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = await page.evaluate(() => performance.memory.usedJSHeapSize);
  const counters = await cdp.send("Memory.getDOMCounters");
  return { heapMB: round(heap / 1e6), nodes: counters.nodes, listeners: counters.jsEventListeners };
}

export async function rendererCpu(cdp, seconds) {
  const read = async () =>
    new Map(
      (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
    );
  const before = await read();
  await sleep(seconds * 1_000);
  const after = await read();
  const elapsed = after.get("Timestamp") - before.get("Timestamp");
  const pct = (name) => round(((after.get(name) - before.get(name)) / elapsed) * 100, 2);
  return {
    taskPct: pct("TaskDuration"),
    scriptPct: pct("ScriptDuration"),
    stylePct: pct("RecalcStyleDuration"),
    layoutPct: pct("LayoutDuration"),
  };
}

export const machine = () => ({
  platform: `${os.platform()} ${os.release()} ${os.arch()}`,
  cpus: os.cpus().length,
  cpu: os.cpus()[0]?.model,
  load: os.loadavg().map((value) => round(value)),
  at: new Date().toISOString(),
});
