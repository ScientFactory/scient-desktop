// A minimal ACP agent for the dev app's "local ACP agent" provider. The app starts it for a test
// thread and hands it the thread's own Scient MCP server, exactly as it does for a real agent.
// It has no model: each prompt holds the turn open while a local control port relays tool calls
// chosen by driver.mjs. The MCP address and its authorization stay in this process's memory.
import fs from "node:fs";
import { spawn } from "node:child_process";
import http from "node:http";
import readline from "node:readline";
import { randomUUID } from "node:crypto";

const PORT = Number(process.argv[2]);
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let mcp;
let rpcId = 0;
let control;
let endTurn;
let sent = 0;

/** Speaks MCP over the bridge the app names for the `scient` server. */
const waiting = new Map();
let bridge;
const startBridge = () => {
  bridge?.kill();
  bridge = spawn(mcp.command, mcp.args, {
    env: { ...process.env, ...Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])) },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  readline.createInterface({ input: bridge.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  bridge.on("exit", () => {
    for (const answer of waiting.values()) answer({ error: { code: 0, message: "bridge ended" } });
    waiting.clear();
  });
};
const rpc = async (method, params, notify = false) => {
  const id = notify ? undefined : ++rpcId;
  const answered = notify ? undefined : new Promise((resolve) => waiting.set(id, resolve));
  bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id }), method, params }) + "\n");
  const answer = await answered;
  if (answer?.error) throw new Error(`${answer.error.code}: ${answer.error.message}`);
  return answer?.result;
};
const connect = async () => {
  startBridge();
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "browser-click-test-agent", version: "1" },
  });
  await rpc("notifications/initialized", {}, true);
};
const listen = () =>
  new Promise((resolve, reject) => {
    control = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const reply = (value) => res.end(JSON.stringify(value));
      try {
        if (req.url === "/end") { reply({ ok: true }); endTurn?.(); return; }
        if (req.url === "/tools") return reply(await rpc("tools/list", {}));
        const { name, arguments: args } = JSON.parse(body);
        reply(await rpc("tools/call", { name, arguments: args }));
      } catch (error) { reply({ transportError: String(error?.message ?? error) }); }
    });
    control.requestTimeout = 0;
    control.once("error", reject);
    control.listen(PORT, "127.0.0.1", resolve);
  });

const models = { currentModelId: "test", availableModels: [{ modelId: "test", name: "Test agent" }] };
const handle = async ({ method, params = {} }) => {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
        agentInfo: { name: "browser-click-test-agent", version: "1" },
      };
    case "session/new":
    case "session/load":
    case "session/resume": {
      // Names and transports only, for setup trouble. Never addresses or headers.
      if (process.env.TEST_AGENT_DEBUG ?? fs.existsSync("C:/bct/run/agent-debug"))
        fs.appendFileSync("C:/bct/run/agent-shape.log", method + " " + JSON.stringify((params.mcpServers ?? []).map((s) => [s.type ?? "stdio", s.name, (s.env ?? []).map((e) => e.name), (s.args ?? []).length])) + "\n");
      // Only the app's own server: any other listed here belongs to this PC and is left alone.
      mcp = (params.mcpServers ?? []).find((s) => s.name === "scient" && s.command);
      return { ...(method === "session/new" ? { sessionId: randomUUID() } : {}), models };
    }
    case "session/prompt": {
      out({ method: "session/update", params: { sessionId: params.sessionId, update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Test agent turn ${++sent}: running scripted browser actions.` } } } });
      if (!mcp) return { stopReason: "end_turn" };
      await connect();
      const ended = new Promise((resolve) => (endTurn = resolve));
      await listen();
      await ended;
      control.close();
      bridge.kill();
      return { stopReason: "end_turn" };
    }
    default:
      return {};
  }
};
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "session/cancel") return endTurn?.();
  if (message.id === undefined || !message.method) return;
  try { out({ id: message.id, result: await handle(message) }); }
  catch (error) { out({ id: message.id, error: { code: -32603, message: String(error?.message ?? error) } }); }
}).on("close", () => { bridge?.kill(); process.exit(0); });
