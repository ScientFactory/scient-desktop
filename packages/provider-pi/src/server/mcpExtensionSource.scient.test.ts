// @effect-diagnostics nodeBuiltinImport:off -- Executes the shipped Pi extension at its native JavaScript boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
import type { RegisteredTool } from "./mcpBridge.testkit.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface CustomConnectorSpec {
  readonly serverName: string;
  readonly url: string;
  readonly handle: (method: string, signal?: AbortSignal) => Promise<Response>;
}

async function runPiExtension(input: {
  readonly connectors: ReadonlyArray<CustomConnectorSpec>;
  readonly startupWaitMs?: number;
  readonly scientTools?: ReadonlyArray<{ readonly name: string; readonly description: string }>;
  readonly onRegister?: (name: string) => void;
  readonly onActiveTools?: (names: ReadonlyArray<string>) => void;
  readonly settingsServers?: ReadonlyArray<unknown>;
  readonly endpoints?: ReadonlyArray<Pick<CustomConnectorSpec, "url" | "handle">>;
  readonly onRequest?: (url: string, headers: Record<string, string>) => void;
  readonly childProcess?: typeof NodeChildProcess;
}) {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const tools: RegisteredTool[] = [];
  let activeTools: string[] = ["read"];
  const notifications: Array<readonly [string, string]> = [];
  const scientCatalog = (
    input.scientTools ?? [
      { name: "orchestrator_capabilities", description: "Discover providers." },
      { name: "preview_snapshot", description: "Snapshot preview." },
    ]
  ).map((tool) => ({
    ...tool,
    inputSchema: { type: "object", properties: {} },
  }));

  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  const exitHooks: Array<() => void> = [];
  const env: Record<string, string> = {
    T3_MCP_URL: "http://fixture.invalid/mcp",
    T3_MCP_BEARER_TOKEN: "fixture-token",
    T3_MCP_CONNECTORS: JSON.stringify(
      input.connectors.map(({ serverName, url }) => ({ serverName, url })),
    ),
    T3_PI_CONNECTOR_STARTUP_WAIT_MS: String(input.startupWaitMs ?? 30),
    T3_PI_MCP_EXTENSION_PATH: "/fixture/pi-t3-extension.ts",
    ...(input.settingsServers === undefined
      ? {}
      : { T3_MCP_SETTINGS_SERVERS: JSON.stringify(input.settingsServers) }),
  };
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { argv: [], env, once: (_event: string, hook: () => void) => exitHooks.push(hook) },
    NodeChildProcess: input.childProcess ?? NodeChildProcess,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    TextDecoder,
    NodeCrypto,
    NodePath,
    Type: { Unsafe: (schema: unknown) => schema },
    fetch: async (
      url: string,
      transport: { body: string; headers: Record<string, string>; signal?: AbortSignal },
    ) => {
      transport.signal?.throwIfAborted();
      input.onRequest?.(url, transport.headers);
      const request = JSON.parse(transport.body) as { id: number; method: string };
      const connector = [...input.connectors, ...(input.endpoints ?? [])].find(
        (entry) => entry.url === url,
      );
      if (connector !== undefined) {
        return connector.handle(request.method, transport.signal);
      }
      const result = request.method === "tools/list" ? { tools: scientCatalog } : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
      });
    },
    pi: {
      registerCommand: () => undefined,
      sendMessage: () => undefined,
      registerMcpServer: () => undefined,
      unregisterMcpServer: () => undefined,
      on: (name: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      },
      registerTool: (tool: RegisteredTool) => {
        input.onRegister?.(tool.name);
        const index = tools.findIndex((existing) => existing.name === tool.name);
        if (index === -1) tools.push(tool);
        else tools[index] = tool;
      },
      getActiveTools: () => activeTools,
      setActiveTools: (names: string[]) => {
        activeTools = [...names];
        input.onActiveTools?.(activeTools);
      },
      getAllTools: () => [
        ...tools.map((tool) => ({
          name: tool.name,
          sourceInfo: { path: "/fixture/pi-t3-extension.ts" },
        })),
        { name: "tool_search", sourceInfo: { path: "builtin:tool-search" } },
      ],
    },
  });

  const emit = async (name: string, event: unknown = {}, ctx?: unknown) => {
    for (const handler of handlers.get(name) ?? []) {
      await handler(event, ctx);
    }
  };
  return {
    env,
    exit: () => exitHooks.forEach((hook) => hook()),
    tools,
    notifications,
    getActiveTools: () => activeTools,
    emit,
  };
}

const jsonRpcTools = (
  tools: ReadonlyArray<{ readonly name: string; readonly description?: string }>,
) =>
  new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      result: {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? tool.name,
          inputSchema: { type: "object", properties: {} },
        })),
      },
    }),
    { headers: { "content-type": "application/json" } },
  );

describe("Pi bounded connector startup and late registration", () => {
  it("starts within the cap beside a hanging connector, registers late, and reconciles active tools", async () => {
    const slowGate = deferred<void>();
    const slowActive = deferred<void>();
    const registrationOrder: string[] = [];

    const runtime = await runPiExtension({
      startupWaitMs: 35,
      onRegister: (name) => registrationOrder.push(name),
      onActiveTools: (names) => {
        if (names.includes("slow__late_lookup")) slowActive.resolve();
      },
      connectors: [
        {
          serverName: "slow",
          url: "http://fixture.invalid/mcp/connectors/slow",
          handle: async (method) => {
            if (method === "initialize") {
              await slowGate.promise;
              return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                headers: { "content-type": "application/json" },
              });
            }
            return jsonRpcTools([{ name: "late_lookup" }]);
          },
        },
        {
          serverName: "fast",
          url: "http://fixture.invalid/mcp/connectors/fast",
          handle: async (method) =>
            method === "tools/list"
              ? jsonRpcTools([{ name: "search" }])
              : new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                  headers: { "content-type": "application/json" },
                }),
        },
      ],
    });

    // Scient tools registered before any connector tool, and healthy fast connector is ready immediately.
    const firstConnectorIndex = registrationOrder.findIndex((name) => name.startsWith("fast__"));
    const lastScientIndex = registrationOrder.indexOf("preview_snapshot");
    assert.isAbove(firstConnectorIndex, lastScientIndex);
    assert.deepEqual(
      runtime.tools.map((tool) => tool.name),
      ["orchestrator_capabilities", "preview_snapshot", "fast__search"],
    );

    // session_start does not block on the hanging connector and records context for late reconciliation.
    await runtime.emit(
      "session_start",
      {},
      {
        model: { api: "openai-completions" },
        ui: { notify: (msg: string, sev: string) => runtime.notifications.push([msg, sev]) },
      },
    );
    assert.include(runtime.getActiveTools(), "fast__search");
    assert.notInclude(runtime.getActiveTools(), "slow__late_lookup");

    // When the slow connector arrives late, it registers and reconciles active tools automatically.
    slowGate.resolve();
    await slowActive.promise;
    assert.include(
      runtime.tools.map((tool) => tool.name),
      "slow__late_lookup",
    );
    assert.include(runtime.getActiveTools(), "slow__late_lookup");
  });

  it("keeps tool names deterministic under reversed completion order", async () => {
    const runOrder = async (firstToFinish: "a" | "a__b") => {
      const gateA = deferred<void>();
      const gateAB = deferred<void>();
      const secondRegistered = deferred<void>();
      const registeredConnectorTools = new Set<string>();
      if (firstToFinish === "a") {
        gateA.resolve();
      } else {
        gateAB.resolve();
      }
      const runtime = await runPiExtension({
        startupWaitMs: 25,
        onRegister: (name) => {
          if (name !== "orchestrator_capabilities" && name !== "preview_snapshot") {
            registeredConnectorTools.add(name);
            if (registeredConnectorTools.size === 2) secondRegistered.resolve();
          }
        },
        connectors: [
          {
            serverName: "a",
            url: "http://fixture.invalid/mcp/connectors/a",
            handle: async (method) => {
              if (method === "initialize") await gateA.promise;
              return method === "tools/list"
                ? jsonRpcTools([{ name: "b__c" }])
                : new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                    headers: { "content-type": "application/json" },
                  });
            },
          },
          {
            serverName: "a__b",
            url: "http://fixture.invalid/mcp/connectors/ab",
            handle: async (method) => {
              if (method === "initialize") await gateAB.promise;
              return method === "tools/list"
                ? jsonRpcTools([{ name: "c" }])
                : new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                    headers: { "content-type": "application/json" },
                  });
            },
          },
        ],
      });
      if (firstToFinish === "a") {
        gateAB.resolve();
      } else {
        gateA.resolve();
      }
      await secondRegistered.promise;
      return runtime.tools
        .filter(
          (tool) => tool.name !== "orchestrator_capabilities" && tool.name !== "preview_snapshot",
        )
        .map((tool) => tool.name)
        .toSorted();
    };

    const forward = await runOrder("a");
    const reversed = await runOrder("a__b");
    assert.equal(forward.length, 2);
    assert.deepEqual(reversed, forward);
  });

  it("keeps tool-to-name mappings identical across immediate success and first-failure session_start retry", async () => {
    const runScenario = async (failFirstAttemptForA: boolean) => {
      let attemptsForA = 0;
      const bothRegistered = deferred<void>();
      const registeredConnectorTools = new Set<string>();
      const runtime = await runPiExtension({
        startupWaitMs: 50,
        onRegister: (name) => {
          if (name !== "orchestrator_capabilities" && name !== "preview_snapshot") {
            registeredConnectorTools.add(name);
            if (registeredConnectorTools.size === 2) bothRegistered.resolve();
          }
        },
        connectors: [
          {
            serverName: "a",
            url: "http://fixture.invalid/mcp/connectors/a",
            handle: async (method) => {
              if (method === "initialize") {
                attemptsForA += 1;
                if (failFirstAttemptForA && attemptsForA === 1) {
                  return new Response("upstream unavailable", { status: 503 });
                }
                return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                  headers: { "content-type": "application/json" },
                });
              }
              if (method === "tools/call") {
                return new Response(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    result: { content: [{ type: "text", text: "from-a" }] },
                  }),
                  { headers: { "content-type": "application/json" } },
                );
              }
              return jsonRpcTools([{ name: "b__c" }]);
            },
          },
          {
            serverName: "a__b",
            url: "http://fixture.invalid/mcp/connectors/ab",
            handle: async (method) => {
              if (method === "initialize") {
                return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                  headers: { "content-type": "application/json" },
                });
              }
              if (method === "tools/call") {
                return new Response(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    result: { content: [{ type: "text", text: "from-ab" }] },
                  }),
                  { headers: { "content-type": "application/json" } },
                );
              }
              return jsonRpcTools([{ name: "c" }]);
            },
          },
        ],
      });

      if (failFirstAttemptForA) {
        await runtime.emit(
          "session_start",
          {},
          {
            model: { api: "openai-completions" },
            ui: { notify: (msg: string, sev: string) => runtime.notifications.push([msg, sev]) },
          },
        );
      }
      await bothRegistered.promise;

      // Map each registered model tool name to the actual remote (server, tool) it executes.
      const mapping: Record<string, string> = {};
      for (const tool of runtime.tools) {
        if (tool.name === "orchestrator_capabilities" || tool.name === "preview_snapshot") continue;
        const result = (await tool.execute("call-1", {})) as {
          details?: { server?: string; tool?: string };
        };
        mapping[tool.name] = `${result.details?.server}/${result.details?.tool}`;
      }
      return mapping;
    };

    const immediate = await runScenario(false);
    const retried = await runScenario(true);
    assert.equal(Object.keys(immediate).length, 2);
    assert.equal(immediate.a__b__c, "a__b/c");
    assert.deepEqual(retried, immediate);
  });

  it("ignores late connector answers after session_shutdown", async () => {
    const slowGate = deferred<void>();
    const initReturned = deferred<void>();
    const runtime = await runPiExtension({
      startupWaitMs: 20,
      connectors: [
        {
          serverName: "slow",
          url: "http://fixture.invalid/mcp/connectors/slow",
          handle: async (method) => {
            if (method === "initialize") {
              await slowGate.promise;
              initReturned.resolve();
              return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                headers: { "content-type": "application/json" },
              });
            }
            return jsonRpcTools([{ name: "after_close" }]);
          },
        },
      ],
    });

    await runtime.emit("session_shutdown");
    slowGate.resolve();
    await initReturned.promise;
    await Promise.resolve();
    await Promise.resolve();
    assert.notInclude(
      runtime.tools.map((tool) => tool.name),
      "slow__after_close",
    );
  });
});

describe("Pi settings servers", () => {
  const sessionStart = (runtime: Awaited<ReturnType<typeof runPiExtension>>) =>
    runtime.emit(
      "session_start",
      {},
      { model: { api: "openai-completions" }, ui: { notify: () => undefined } },
    );

  it("reaches a URL server with its own headers, never the session's bearer, and clears the list", async () => {
    const requests: Array<readonly [string, Record<string, string>]> = [];
    const runtime = await runPiExtension({
      connectors: [],
      onRequest: (url, headers) => requests.push([url, headers]),
      settingsServers: [
        {
          type: "http",
          serverName: "lab",
          url: "http://10.0.4.20:8000/mcp",
          headers: { "X-Lab-Key": "lab-secret" },
        },
      ],
      endpoints: [
        {
          url: "http://10.0.4.20:8000/mcp",
          handle: async (method) =>
            method === "tools/list"
              ? jsonRpcTools([{ name: "samples" }])
              : new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
                  headers: { "content-type": "application/json" },
                }),
        },
      ],
    });
    await sessionStart(runtime);

    assert.include(
      runtime.tools.map((tool) => tool.name),
      "lab__samples",
    );
    assert.notProperty(runtime.env, "T3_MCP_SETTINGS_SERVERS");
    const lab = requests.filter(([url]) => url === "http://10.0.4.20:8000/mcp");
    const scient = requests.filter(([url]) => url === "http://fixture.invalid/mcp");
    assert.isNotEmpty(lab);
    assert.isNotEmpty(scient);
    for (const [, headers] of lab) {
      assert.equal(headers["X-Lab-Key"], "lab-secret");
      assert.notProperty(headers, "authorization");
    }
    for (const [, headers] of scient) assert.notProperty(headers, "X-Lab-Key");
  });

  it("starts a command server with its arguments and variables, and calls its tools", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pi-settings-server-"));
    const script = NodePath.join(directory, "server.mjs");
    NodeFS.writeFileSync(
      script,
      [
        'import * as readline from "node:readline";',
        "const lines = readline.createInterface({ input: process.stdin });",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "lines.on('line', (line) => {",
        "  const message = JSON.parse(line);",
        "  if (message.id === undefined) return;",
        "  if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'whoami', inputSchema: { type: 'object', properties: {} } }] } });",
        "  if (message.method === 'tools/call') return send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: [process.env.LAB_KEY, ...process.argv.slice(2)].join(' ') }] } });",
        "  send({ jsonrpc: '2.0', id: message.id, result: {} });",
        "});",
      ].join("\n"),
    );
    // A started program can answer after the startup wait; it then registers late.
    const registered = deferred<void>();
    const runtime = await runPiExtension({
      connectors: [],
      onRegister: (name) => {
        if (name === "papers__whoami") registered.resolve();
      },
      settingsServers: [
        {
          type: "stdio",
          serverName: "papers",
          command: process.execPath,
          args: [script, "my lab"],
          env: { LAB_KEY: "lab-secret" },
        },
      ],
    });
    try {
      await sessionStart(runtime);
      await registered.promise;
      const tool = runtime.tools.find((entry) => entry.name === "papers__whoami");
      assert.isDefined(tool);
      const result = (await tool!.execute("call-1", {}, undefined)) as {
        content: ReadonlyArray<{ type: string; text?: string }>;
      };
      assert.deepEqual(result.content, [{ type: "text", text: "lab-secret my lab" }]);
    } finally {
      runtime.exit();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps a server's keys out of Pi's environment, notices and log streams, even when it fails", async () => {
    const key = "lab-secret-" + NodeCrypto.randomUUID();
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pi-settings-keys-"));
    const script = NodePath.join(directory, "leaky.mjs");
    // A server that prints its key to stderr and exits before answering.
    NodeFS.writeFileSync(
      script,
      "process.stderr.write(process.env.LAB_KEY + '\\n'); process.exit(1);",
    );
    const spawned: Array<{ readonly stdio: unknown; readonly env: Record<string, string> }> = [];
    const childProcess = {
      ...NodeChildProcess,
      spawn: (
        command: string,
        args: ReadonlyArray<string>,
        options: NodeChildProcess.SpawnOptions,
      ) => {
        spawned.push({ stdio: options.stdio, env: options.env as Record<string, string> });
        return NodeChildProcess.spawn(command, args, options);
      },
    } as typeof NodeChildProcess;
    const notices: string[] = [];
    const runtime = await runPiExtension({
      connectors: [],
      childProcess,
      settingsServers: [
        {
          type: "stdio",
          serverName: "leaky",
          command: process.execPath,
          args: [script],
          env: { LAB_KEY: key },
        },
        {
          type: "stdio",
          serverName: "missing",
          command: NodePath.join(directory, "no-such-program"),
          args: [],
          env: { LAB_KEY: key },
        },
        {
          type: "http",
          serverName: "down",
          url: "http://10.0.4.21:8000/mcp",
          headers: { "X-Lab-Key": key },
        },
      ],
      endpoints: [
        {
          url: "http://10.0.4.21:8000/mcp",
          handle: async () => new Response(`refused ${key}`, { status: 500 }),
        },
      ],
    });
    try {
      await runtime.emit(
        "session_start",
        {},
        {
          model: { api: "openai-completions" },
          ui: { notify: (message: string) => notices.push(message) },
        },
      );
      // Read once, then gone: nothing Pi runs inherits the list or the keys in it.
      assert.notProperty(runtime.env, "T3_MCP_SETTINGS_SERVERS");
      assert.notInclude(JSON.stringify(runtime.env), key);
      // Only the server's own process gets its key, and its stderr never reaches Pi's.
      assert.isAtLeast(spawned.length, 2);
      for (const entry of spawned) {
        assert.deepEqual(entry.stdio, ["pipe", "pipe", "ignore"]);
        assert.equal(entry.env.LAB_KEY, key);
        assert.notProperty(entry.env, "T3_MCP_SETTINGS_SERVERS");
      }
      assert.notInclude(JSON.stringify(notices), key);
      assert.notInclude(JSON.stringify(runtime.tools), key);
    } finally {
      runtime.exit();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});
