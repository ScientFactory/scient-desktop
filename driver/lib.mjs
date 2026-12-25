// Shared by driver.mjs: relays tool calls to the test agent, watches the page through the app's
// own debugging port, and writes every call with its full reply to calls-<label>.jsonl.
import fs from "node:fs";
import path from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A model's turn: 5 to 8 seconds between the snapshot and the action. */
export const think = () => sleep(5_000 + Math.random() * 3_000);

export function makeRun({ label, agentPort, debugPort, out }) {
  const shots = path.join(out, "shots");
  fs.mkdirSync(shots, { recursive: true });
  const file = path.join(out, `calls-${label}.jsonl`);
  let step = "";
  let shotNo = 0;
  const write = (entry) => {
    const line = { at: new Date().toISOString(), commit: label, step, ...entry };
    fs.appendFileSync(file, JSON.stringify(line) + "\n");
    return line;
  };

  const call = async (name, args = {}) => {
    const started = Date.now();
    const response = await fetch(`http://127.0.0.1:${agentPort}/call`, {
      method: "POST",
      body: JSON.stringify({ name, arguments: args }),
    });
    const raw = await response.json();
    const value = raw.structuredContent ?? raw.content?.find((c) => c.type === "text")?.text ?? raw;
    const ms = Date.now() - started;
    // Every tool call, so a slow snapshot or status shows as well as a slow press.
    write({ kind: "call", name, ms, error: raw.isError === true || !!raw.transportError || undefined });
    return { raw, value, isError: raw.isError === true || !!raw.transportError, ms };
  };
  const textOf = (tree) => (typeof tree === "string" ? tree : JSON.stringify(tree, null, 1));

  let tabId;
  const open = async (url, extra = {}) => {
    const r = await call("preview_open", { url, ...extra });
    if (r.isError) throw new Error(`open failed: ${JSON.stringify(r.value).slice(0, 400)}`);
    tabId = r.value.tabId ?? tabId;
    write({ kind: "open", url, tabId });
    return r.value;
  };
  const navigate = async (url) => {
    const r = await call("preview_navigate", { url, tabId });
    write({ kind: "navigate", url, error: r.isError ? r.value : undefined });
    return r;
  };
  const snapshot = async (query) => {
    const r = await call("preview_snapshot", { tabId, ...(query ? { query } : {}) });
    if (r.isError) write({ kind: "snapshot-error", reply: r.value });
    return { tree: textOf(r.value.accessibilityTree ?? ""), url: r.value.url, title: r.value.title };
  };
  /** The ref on the first line of the tree with this role and name. */
  const ref = (tree, role, name) => {
    for (const line of tree.split("\n")) {
      if (!line.includes(role)) continue;
      const found = new RegExp(`\\b${role}\\b(?: "((?:[^"\\\\]|\\\\.)*)")?.*?\\[ref=([\\w-]+)\\]`).exec(line);
      if (found && (name === undefined || (name instanceof RegExp ? name.test(found[1] ?? "") : (found[1] ?? "") === name)))
        return `aria-ref=${found[2]}`;
    }
    return undefined;
  };

  const act = async (what, args) => {
    const r = await call("preview_act", { tabId, ...args });
    const refused = r.value?.interrupted === true;
    const guidance = refused ? r.value.guidance : undefined;
    const kind = refused
      ? /was not sent/.test(guidance) ? "refused-not-sent"
        : /was stopped as it arrived/.test(guidance) ? "refused-stopped"
          : /the rest was stopped/.test(guidance) ? "refused-part" : "interrupted-other"
      : r.isError ? "error" : "ok";
    const { observation, snapshot: inner, ...brief } = typeof r.value === "object" && r.value ? r.value : { text: r.value };
    write({ kind: "act", what, args, outcome: kind, guidance, reply: brief, ms: r.ms });
    console.log(`  [${kind}] ${what}${guidance ? ` -> ${guidance}` : r.isError ? ` -> ${JSON.stringify(brief).slice(0, 300)}` : ""} (${r.ms} ms)`);
    return { kind, guidance, reply: r.value, ms: r.ms,
      tree: refused ? textOf(inner?.accessibilityTree ?? "") : observation ? textOf(observation.accessibilityTree) : undefined };
  };

  // --- apart from the agent: the app's debugging port ---
  const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const attach = async (match) => {
    for (let i = 0; i < 240; i++) {
      const found = (await targets()).find(match);
      if (found) {
        const ws = new WebSocket(found.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
        let id = 0;
        const waiting = new Map();
        ws.onmessage = ({ data }) => {
          const m = JSON.parse(data);
          if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
        };
        const send = (method, params = {}) =>
          new Promise((resolve, reject) => {
            const mine = ++id;
            const timer = setTimeout(() => reject(new Error(`${method} got no answer`)), 15_000);
            waiting.set(mine, (m) => { clearTimeout(timer); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
            ws.send(JSON.stringify({ id: mine, method, params }));
          });
        const evaluate = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "page error");
          return r.result.value;
        };
        return { target: found, send, evaluate, close: () => ws.close() };
      }
      await sleep(250);
    }
    throw new Error("no such page on the debugging port");
  };
  let watched;
  /** The browser tab's page, found by the address it shows. */
  const page = async (part) => {
    watched?.close();
    return (watched = await attach((t) => t.type !== "page" ? t.url.includes(part) && t.type !== "iframe" : t.url.includes(part)));
  };
  const shot = async (name) => {
    const file = `${label}-${String(++shotNo).padStart(2, "0")}-${step.replace(/\W+/g, "")}-${name}.jpg`;
    try {
      const { data } = await watched.send("Page.captureScreenshot", { format: "jpeg", quality: 55, optimizeForSpeed: true });
      fs.writeFileSync(path.join(shots, file), Buffer.from(data, "base64"));
      write({ kind: "shot", file });
    } catch (error) {
      write({ kind: "shot-failed", file, error: String(error.message) });
    }
    return file;
  };
  const result = (task, facts) => {
    write({ kind: "result", task, ...facts });
    console.log(`  == ${task}: ${JSON.stringify(facts)}`);
  };
  return {
    call, open, navigate, snapshot, ref, act, attach, targets, page, shot, result, write,
    begin: (name) => { step = name; console.log(`\n# ${label} ${name}`); },
    get tabId() { return tabId; },
    set tabId(id) { tabId = id; },
    get watched() { return watched; },
  };
}
