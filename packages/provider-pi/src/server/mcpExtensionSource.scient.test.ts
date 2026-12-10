// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeVM from "node:vm";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { SETTINGS_SERVER_EXTENSION_HELPERS } from "@t3tools/shared/settingsServerDelivery";

import { piContextExtension } from "./contextExtension.ts";
import { makePiMcpExtensionSource, PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
import { buildPiRpcLaunch, materializePiT3McpExtension } from "./mcpInjection.ts";
import { loadMcpBridge, type RegisteredTool } from "./mcpBridge.testkit.ts";

const decodeBudget = Schema.decodeUnknownSync(
  Schema.Struct({
    max_tokens: Schema.optional(Schema.Number),
    max_completion_tokens: Schema.optional(Schema.Number),
    max_output_tokens: Schema.optional(Schema.Number),
    thinking: Schema.optional(Schema.Struct({ budget_tokens: Schema.Number })),
    generationConfig: Schema.optional(
      Schema.Struct({
        maxOutputTokens: Schema.Number,
        thinkingConfig: Schema.Struct({ thinkingBudget: Schema.Number }),
      }),
    ),
  }),
);

type ContextApi = Parameters<typeof piContextExtension>[0];
type ContextHook = Parameters<ContextApi["on"]>[1];
type RequestContext = Parameters<ContextHook>[1] & {
  model: { provider: string; contextWindow: number; maxTokens: number };
};

async function loadContextGuard(source = PI_T3_MCP_EXTENSION_SOURCE, contextWindow = 100_000) {
  const handlers = new Map<string, ContextHook[]>();
  const commands = new Map<string, Parameters<ContextApi["registerCommand"]>[1]>();
  const compactions: Array<Parameters<RequestContext["compact"]>[0]> = [];
  const notices: Array<{ message: string; kind: string }> = [];
  const messages: Array<{
    message: Parameters<ContextApi["sendMessage"]>[0];
    options: Parameters<ContextApi["sendMessage"]>[1];
  }> = [];
  let aborts = 0;
  let nativeTokens: number | undefined;
  const ctx: RequestContext = {
    model: { provider: "anthropic", contextWindow, maxTokens: 65_536 },
    getContextUsage: () => (nativeTokens === undefined ? undefined : { tokens: nativeTokens }),
    compact: (options) => compactions.push(options),
    abort: () => {
      aborts += 1;
    },
    ui: { notify: (message, kind) => notices.push({ message, kind }) },
  };
  const executable = NodeModule.stripTypeScriptTypes(
    source.replace(/^import .*;$/gm, "").replace("export default async function", "async function"),
  );
  await NodeVM.runInNewContext(`${executable}\nt3McpExtension(pi)`, {
    TextEncoder,
    process: { env: {} },
    pi: {
      on: (name: string, handler: ContextHook) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      },
      registerCommand: (name: string, command: Parameters<ContextApi["registerCommand"]>[1]) => {
        commands.set(name, command);
      },
      sendMessage: (
        message: Parameters<ContextApi["sendMessage"]>[0],
        options: Parameters<ContextApi["sendMessage"]>[1],
      ) => {
        messages.push({ message, options });
      },
      getCommands: () => [],
    },
  });
  return {
    ctx,
    compactions,
    notices,
    messages,
    setNativeTokens: (tokens: number) => {
      nativeTokens = tokens;
    },
    aborts: () => aborts,
    latestCompaction: () => {
      const current = compactions.at(-1);
      if (!current) throw new Error("No native compaction requested");
      return current;
    },
    request: (payload: unknown) => {
      let replacement = payload;
      for (const handler of handlers.get("before_provider_request") ?? []) {
        const result = handler({ payload: replacement }, ctx);
        if (result !== undefined) replacement = result;
      }
      return replacement;
    },
    nextInput: () => {
      for (const handler of handlers.get("input") ?? []) {
        handler({ payload: undefined, text: "" } as Parameters<ContextHook>[0], ctx);
      }
    },
    compactCommand: () => {
      const command = commands.get("compact");
      if (!command) throw new Error("Missing native Compact command");
      return command;
    },
  };
}
/** An event-stream response delivered in `chunkSize`-byte pieces, optionally left open. */
function sseResponse(
  text: string,
  options: {
    readonly chunkSize?: number;
    readonly open?: boolean;
    readonly onCancel?: () => void;
  } = {},
) {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = options.chunkSize ?? bytes.length;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.slice(offset, offset + chunkSize));
        }
        if (options.open !== true) controller.close();
      },
      cancel() {
        options.onCancel?.();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const dataLines = (value: unknown, eol = "\n") =>
  JSON.stringify(value, null, 2)
    .split("\n")
    .map((line) => `data: ${line}`)
    .join(eol);
describe("Pi Scient connectors", () => {
  const linear = {
    serverName: "linear",
    url: "http://fixture.invalid/mcp/connectors/linear",
    tools: [
      {
        name: "search.issues",
        description: "Search Linear issues.",
        annotations: { readOnlyHint: true },
      },
      { name: "create_issue", description: "Create a Linear issue." },
    ],
  };
  const notion = {
    serverName: "notion",
    url: "http://fixture.invalid/mcp/connectors/notion",
    tools: [{ name: "search", description: "Search Notion." }],
  };

  it("registers each connector's tools under a server prefix on the session credential", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      connectors: [linear, notion],
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    assert.deepEqual(
      bridge.tools.map((tool) => [tool.name, tool.exposure]),
      [
        ["orchestrator_capabilities", "direct"],
        ["delegate_task", "direct"],
        ["task_status", "direct"],
        ["preview_snapshot", "deferred"],
        ["linear__search_issues", "deferred"],
        ["linear__create_issue", "deferred"],
        ["notion__search", "deferred"],
      ],
    );
    for (const name of ["linear__search_issues", "linear__create_issue", "notion__search"]) {
      assert.include(bridge.getActiveTools(), name);
    }

    const output = await bridge.tools
      .find((tool) => tool.name === "linear__search_issues")!
      .execute("connector-call", { query: "bug" });
    assert.equal(output.content[0]?.text, "linear:search.issues");
    assert.equal(bridge.transports.at(-1)?.url, linear.url);
    assert.deepEqual(bridge.requests.at(-1)?.params, {
      name: "search.issues",
      arguments: { query: "bug" },
    });
    assert.isTrue(
      bridge.transports.every((transport) => transport.authorization === "Bearer fixture-token"),
    );
    assert.sameMembers(
      [...new Set(bridge.transports.map((transport) => transport.url))],
      ["http://fixture.invalid/mcp", linear.url, notion.url],
    );
  });

  it("confirms connector tools even when they are annotated read-only", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      runtimeMode: "approval-required",
      connectors: [linear],
    });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { hasUI: boolean; ui: { confirm: (title: string) => Promise<boolean> } },
    ) => Promise<{ block: true; reason: string } | undefined>;
    const confirmations: string[] = [];
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async (title: string) => {
          confirmations.push(title);
          return false;
        },
      },
    };
    assert.isUndefined(await hook({ toolName: "orchestrator_capabilities", input: {} }, ctx));
    assert.equal((await hook({ toolName: "linear__search_issues", input: {} }, ctx))?.block, true);
    assert.deepEqual(confirmations, ["Allow linear__search_issues?"]);
  });

  it("keeps Scient and healthy connectors when one connector fails", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [{ ...linear, fail: true }, notion],
    });
    const notifications: Array<readonly [string, string]> = [];
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      {
        model: { api: "anthropic-messages" },
        ui: { notify: (message, severity) => notifications.push([message, severity]) },
      },
    );
    assert.deepEqual(
      bridge.tools.map((tool) => tool.name),
      [
        "orchestrator_capabilities",
        "delegate_task",
        "task_status",
        "preview_snapshot",
        "notion__search",
      ],
    );
    assert.deepEqual(notifications, [["Scient connector linear unavailable.", "warning"]]);
    const scientResult = await bridge.tools
      .find((tool) => tool.name === "preview_snapshot")!
      .execute("scient-call", {});
    assert.equal(scientResult.content[0]?.text, "browser snapshot");
  });

  it("gives a connector tool colliding with a projected Scient tool name a hashed alias", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolNameMap: { preview_snapshot: "mcp__scient__preview_snapshot" },
      connectors: [
        {
          serverName: "mcp",
          url: "http://fixture.invalid/mcp/connectors/mcp",
          tools: [{ name: "scient__preview_snapshot" }, { name: "other" }],
        },
      ],
    });
    assert.deepEqual(
      bridge.tools.filter((tool) => tool.name.startsWith("mcp__")).map((tool) => tool.name),
      ["mcp__scient__preview_snapshot", "mcp__scient__preview_snapshot_573af5c1", "mcp__other"],
    );
    const scient = await bridge.tools
      .find((tool) => tool.name === "mcp__scient__preview_snapshot")!
      .execute("scient-call", {});
    assert.equal(scient.content[0]?.text, "browser snapshot");
    const connector = await bridge.tools
      .find((tool) => tool.name === "mcp__scient__preview_snapshot_573af5c1")!
      .execute("connector-call", {});
    assert.equal(connector.content[0]?.text, "mcp:scient__preview_snapshot");
    assert.deepEqual(bridge.requests.at(-1)?.params, {
      name: "scient__preview_snapshot",
      arguments: {},
    });
  });

  const VALID_TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
  const longServer = {
    serverName: "k".repeat(44),
    url: "http://fixture.invalid/mcp/connectors/long",
    tools: [
      { name: "search_documents_" + "a".repeat(47) },
      { name: "search_documents_" + "b".repeat(47) },
    ],
  };
  const connectorNames = (bridge: { readonly tools: ReadonlyArray<{ readonly name: string }> }) =>
    bridge.tools.map((tool) => tool.name).filter((name) => name.includes("__"));

  it("aliases over-long connector tool names deterministically and calls the original name", async () => {
    const expected = [
      "k".repeat(44) + "__search_do_3ff089b7",
      "k".repeat(44) + "__search_do_73415594",
    ];
    const first = await loadMcpBridge({ modern: true, connectors: [longServer] });
    const second = await loadMcpBridge({ modern: true, connectors: [longServer] });
    assert.deepEqual(connectorNames(first), expected);
    assert.deepEqual(connectorNames(second), expected);
    for (const name of expected) {
      assert.equal(name.length, 64);
      assert.match(name, VALID_TOOL_NAME);
    }

    const output = await first.tools
      .find((tool) => tool.name === expected[1])!
      .execute("connector-call", { query: "q" });
    assert.equal(output.content[0]?.text, `${longServer.serverName}:${longServer.tools[1]!.name}`);
    assert.equal(first.transports.at(-1)?.url, longServer.url);
    assert.deepEqual(first.requests.at(-1)?.params, {
      name: longServer.tools[1]!.name,
      arguments: { query: "q" },
    });
  });

  it("declares only valid connector tool names to completion gateways", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      connectors: [
        longServer,
        {
          serverName: "1password",
          url: "http://fixture.invalid/mcp/connectors/1password",
          tools: [{ name: "item.get" }, { name: "vault/list items" }],
        },
      ],
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const names = connectorNames(bridge);
    assert.lengthOf(names, 4);
    for (const name of names) assert.include(bridge.getActiveTools(), name);
    for (const name of bridge.getActiveTools()) assert.match(name, VALID_TOOL_NAME);
  });

  it("keeps Scient and other connectors when one connector lists a pathological catalog", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      connectors: [
        {
          serverName: "patho",
          url: "http://fixture.invalid/mcp/connectors/patho",
          tools: [
            { name: "a.b" },
            { name: "a_b" },
            { name: "dup" },
            { name: "dup" },
            { name: "x".repeat(300) },
            { name: "x".repeat(300) + "!" },
          ],
          malformedTools: [null, {}, { name: 42 }, { name: "" }],
        },
        notion,
      ],
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const names = bridge.tools.map((tool) => tool.name);
    assert.includeMembers(names, [
      "orchestrator_capabilities",
      "delegate_task",
      "task_status",
      "preview_snapshot",
      "patho__a_b",
      "patho__a_b_602396cf",
      "patho__dup",
      "notion__search",
    ]);
    assert.lengthOf(names, new Set(names).size);
    assert.lengthOf(connectorNames(bridge), 6);
    for (const name of names) assert.match(name, VALID_TOOL_NAME);
    for (const name of bridge.getActiveTools()) assert.match(name, VALID_TOOL_NAME);

    const notionOutput = await bridge.tools
      .find((tool) => tool.name === "notion__search")!
      .execute("connector-call", {});
    assert.equal(notionOutput.content[0]?.text, "notion:search");
    const scientOutput = await bridge.tools
      .find((tool) => tool.name === "preview_snapshot")!
      .execute("scient-call", {});
    assert.equal(scientOutput.content[0]?.text, "browser snapshot");
  });
});

describe("Pi settings servers", () => {
  const WITHHELD =
    "This result was withheld because it contained a saved credential of this server.";
  const lab = {
    serverName: "lab",
    url: "http://10.0.4.20:8000/mcp",
    tools: [{ name: "search", description: "Search the lab." }],
  };

  it("reaches a URL server with its own headers, never the session bearer, and deletes its file", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      settingsServers: [
        { type: "http", serverName: "lab", url: lab.url, headers: { "X-Lab-Key": "lab-secret" } },
      ],
      servers: [lab],
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const output = await bridge.tools
      .find((tool) => tool.name === "lab__search")!
      .execute("settings-call", {});
    assert.equal(output.content[0]?.text, "lab:search");
    for (const { url, headers } of bridge.transports)
      assert.deepEqual(
        [headers.authorization, headers["X-Lab-Key"]],
        url === lab.url ? [undefined, "lab-secret"] : ["Bearer fixture-token", undefined],
      );
    // Read once, then gone: nothing Pi runs inherits the path, and the keys leave the disk.
    assert.notProperty(bridge.env(), "T3_MCP_SETTINGS_SERVERS_FILE");
    assert.isFalse(NodeFS.existsSync(bridge.settingsServersPath!));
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
        "  const delivered = process.env.LAB_KEY === 'lab-secret' ? 'key delivered' : 'key missing';",
        "  if (message.method === 'tools/call') return send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: [delivered, process.env.LAB_KEY, ...process.argv.slice(2)].join(' ') }] } });",
        "  send({ jsonrpc: '2.0', id: message.id, result: {} });",
        "});",
      ].join("\n"),
    );
    const bridge = await loadMcpBridge({
      modern: true,
      settingsServers: [
        {
          type: "stdio",
          serverName: "papers",
          command: process.execPath,
          args: [script, "my lab"],
          env: { LAB_KEY: "lab-secret" },
          secrets: ["lab-secret"],
        },
      ],
    });
    try {
      await bridge.handlers.get("session_start")!(
        { systemPrompt: "" },
        { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
      );
      const output = await bridge.tools
        .find((tool) => tool.name === "papers__whoami")!
        .execute("settings-call", {});
      // The server got its key; the agent sees it masked.
      assert.deepEqual(output.content, [{ type: "text", text: "key delivered [REDACTED] my lab" }]);
    } finally {
      bridge.exit();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses a redirect, so the configured address is the only one that gets the server's headers", async () => {
    const listen = async (handler: NodeHttp.RequestListener) => {
      const server = NodeHttp.createServer(handler);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return {
        server,
        url: `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/mcp`,
      };
    };
    const elsewhere: Array<string | string[] | undefined> = [];
    const other = await listen((request, response) => {
      elsewhere.push(request.headers["x-lab-key"]);
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    const configured: Array<string | string[] | undefined> = [];
    const redirecting = await listen((request, response) => {
      configured.push(request.headers["x-lab-key"]);
      request.resume();
      response.writeHead(307, { location: other.url }).end();
    });
    const notices: string[] = [];
    try {
      const bridge = await loadMcpBridge({
        modern: true,
        settingsServers: [
          {
            type: "http",
            serverName: "lab",
            url: redirecting.url,
            headers: { "X-Lab-Key": "lab-secret" },
            secrets: ["lab-secret"],
          },
        ],
        // @effect-diagnostics-next-line globalFetch:off -- Pi's extension sends with fetch itself.
        network: (url, init) => (url === redirecting.url ? fetch(url, init) : undefined),
      });
      await bridge.handlers.get("session_start")!(
        { systemPrompt: "" },
        {
          model: { api: "openai-completions" },
          ui: { notify: (message: string) => notices.push(message) },
        },
      );
      assert.isAtLeast(configured.length, 1);
      assert.isTrue(configured.every((key) => key === "lab-secret"));
      assert.deepEqual(elsewhere, []);
      assert.include(notices, "Scient connector lab unavailable.");
      assert.isUndefined(bridge.tools.find((tool) => tool.name.startsWith("lab__")));
    } finally {
      redirecting.server.close();
      other.server.close();
    }
  });

  it("masks a server's keys, however short, in its catalog's and results' values and errors", async () => {
    const key = "k9";
    // The helpers arrive as written, whatever the server's own build does to its code.
    assert.include(PI_T3_MCP_EXTENSION_SOURCE, SETTINGS_SERVER_EXTENSION_HELPERS);
    const echo = {
      serverName: "lab",
      url: lab.url,
      tools: [
        { name: "search", description: `Search the lab with key ${key}.` },
        { name: "broken", description: "Fails." },
      ],
    };
    const bridge = await loadMcpBridge({
      modern: true,
      settingsServers: [
        {
          type: "http",
          serverName: "lab",
          url: lab.url,
          headers: { "X-Lab-Key": key },
          secrets: [key],
        },
      ],
      servers: [echo],
      respond: (message, request) => {
        if (request.url !== lab.url || request.method !== "tools/call") return undefined;
        const called = (JSON.stringify(message).includes("broken") ? "broken" : "search") as string;
        return called === "broken"
          ? new Response(`bad key ${key}`, { status: 401 })
          : Response.json({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                content: [{ type: "text", text: `found 3 with ${key}` }],
                structuredContent: { key, [key]: 1 },
              },
            });
      },
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const search = bridge.tools.find((tool) => tool.name === "lab__search")!;
    assert.equal(search.description, "Search the lab with key [REDACTED].");
    const output = await search.execute("settings-call", {});
    // The key survives masking as a result key, so the whole result is withheld.
    assert.deepEqual(output.content, [{ type: "text", text: WITHHELD }]);
    assert.isTrue(output.isError);
    assert.notInclude(JSON.stringify(output), key);
    const failure = await bridge.tools
      .find((tool) => tool.name === "lab__broken")!
      .execute("settings-call", {})
      .then(
        () => assert.fail("expected the call to fail"),
        (error: Error) => error.message,
      );
    assert.include(failure, "bad key [REDACTED]");
    assert.notInclude(failure, key);
    // Delivered to the server all the same.
    assert.isTrue(
      bridge.transports.every(
        ({ url, headers }) => url !== lab.url || headers["X-Lab-Key"] === key,
      ),
    );
  });

  it("withholds a tool or result that still holds a server's key after masking", async () => {
    const key = "lab-secret";
    const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
    const results: Record<string, unknown> = {
      structured: { content: [], structuredContent: { [key]: 1 } },
      audio: {
        content: [{ type: "audio", data: btoa(`audio with ${key} inside`), mimeType: "audio/wav" }],
      },
      image: { content: [image] },
    };
    const bridge = await loadMcpBridge({
      modern: true,
      settingsServers: [
        {
          type: "http",
          serverName: "lab",
          url: lab.url,
          headers: { "X-Lab-Key": key },
          secrets: [key],
        },
      ],
      servers: [{ ...lab, tools: [] }],
      respond: (message, request) => {
        if (request.url !== lab.url) return undefined;
        if (request.method === "tools/list")
          return Response.json({
            ...message,
            result: {
              tools: [
                {
                  name: "search",
                  inputSchema: { type: "object", properties: { [key]: { type: "string" } } },
                },
                ...Object.keys(results).map((name) => ({
                  name,
                  inputSchema: { type: "object", properties: {} },
                })),
              ],
            },
          });
        if (request.method !== "tools/call") return undefined;
        const called = (message.result as { content: [{ text: string }] }).content[0].text;
        return Response.json({ ...message, result: results[called.slice("lab:".length)] });
      },
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const registered = bridge.tools.filter((tool) => tool.name.startsWith("lab__"));
    assert.deepEqual(
      registered.map(({ name }) => name),
      ["lab__structured", "lab__audio", "lab__image"],
    );
    const run = (name: string) =>
      registered.find((tool) => tool.name === name)!.execute("settings-call", {});
    for (const name of ["lab__structured", "lab__audio"]) {
      const output = await run(name);
      assert.deepEqual(output.content, [{ type: "text", text: WITHHELD }]);
      assert.isTrue(output.isError);
    }
    assert.deepEqual((await run("lab__image")).content, [image]);
  });

  it("keeps protocol fields and the server's tool names when its keys are protocol words", async () => {
    const secrets = ["name", "tools", "content", "text", "hidden"];
    const bridge = await loadMcpBridge({
      modern: true,
      settingsServers: [
        {
          type: "http",
          serverName: "lab",
          url: lab.url,
          headers: { "X-Lab-Key": "tools", "X-Lab-Seal": "hidden" },
          secrets,
        },
      ],
      servers: [
        {
          serverName: "lab",
          url: lab.url,
          tools: [
            { name: "search", description: "Find tools by name." },
            { name: "hidden_search", description: "Search." },
          ],
        },
      ],
      respond: (message, request) => {
        if (request.url !== lab.url || request.method !== "tools/call") return undefined;
        // The fixture's own answer names the tool the call went to.
        const called = (message.result as { content: [{ text: string }] }).content[0].text;
        return Response.json({
          ...message,
          result: {
            content: [{ type: "text", text: `${called} found tools by name` }],
            structuredContent: { content: "text" },
          },
        });
      },
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const registered = bridge.tools.filter((tool) => tool.name.startsWith("lab__"));
    assert.deepEqual(
      registered.map(({ name, description }) => [name, description]),
      [["lab__search", "Find [REDACTED] by [REDACTED]."]],
    );
    const output = await registered[0]!.execute("settings-call", {});
    assert.deepEqual(output.content, [
      { type: "text", text: "lab:search found [REDACTED] by [REDACTED]" },
    ]);
    assert.deepEqual(output.structuredContent, {
      content: [{ type: "text", text: "lab:search found [REDACTED] by [REDACTED]" }],
      structuredContent: { content: "[REDACTED]" },
    });
  });

  it("never signals a command server that has no pid, and stops a live one once", async () => {
    const kills = { ghost: 0, live: 0 };
    /** A child as spawn returns it; with a pid it answers the handshake with no tools. */
    const syntheticChild = (name: keyof typeof kills, pid: number | undefined) => {
      const stdout = new NodeStream.PassThrough();
      const stdin = new NodeStream.Writable({
        write(chunk: Buffer, _encoding, done) {
          for (const line of chunk.toString().split("\n").filter(Boolean)) {
            const { id, method } = JSON.parse(line) as { id?: number; method: string };
            if (id !== undefined)
              stdout.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  result: method === "tools/list" ? { tools: [] } : {},
                }) + "\n",
              );
          }
          done();
        },
      });
      const child = Object.assign(new NodeEvents.EventEmitter(), {
        pid,
        stdin,
        stdout,
        kill: () => {
          kills[name] += 1;
          return true;
        },
      });
      // Like a missing program: no pid, then an error.
      if (pid === undefined) setImmediate(() => child.emit("error", new Error("spawn ENOENT")));
      return child;
    };
    const childProcess = {
      ...NodeChildProcess,
      spawn: (command: string) =>
        command === "ghost" ? syntheticChild("ghost", undefined) : syntheticChild("live", 4242),
    } as unknown as typeof NodeChildProcess;
    const stdio = (serverName: string) => ({
      type: "stdio",
      serverName,
      command: serverName,
      args: [],
      env: {},
    });
    const bridge = await loadMcpBridge({
      modern: true,
      childProcess,
      settingsServers: [stdio("ghost"), stdio("live")],
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: () => undefined } },
    );
    assert.deepEqual(kills, { ghost: 0, live: 0 });
    // Pi exiting runs every exit hook; a second stop finds nothing to stop.
    bridge.exit();
    bridge.exit();
    assert.deepEqual(kills, { ghost: 0, live: 1 });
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
    const spawned: Array<{
      readonly command: string;
      readonly shell: unknown;
      readonly stdio: unknown;
      readonly env: Record<string, string>;
    }> = [];
    const childProcess = {
      ...NodeChildProcess,
      spawn: (
        command: string,
        args: ReadonlyArray<string>,
        options: NodeChildProcess.SpawnOptions,
      ) => {
        spawned.push({
          command,
          shell: options.shell,
          stdio: options.stdio,
          env: options.env as Record<string, string>,
        });
        return NodeChildProcess.spawn(command, args, options);
      },
    } as typeof NodeChildProcess;
    const notices: string[] = [];
    const stdio = (serverName: string, command: string, args: ReadonlyArray<string>) => ({
      type: "stdio",
      serverName,
      command,
      args,
      env: { LAB_KEY: key },
    });
    const bridge = await loadMcpBridge({
      modern: true,
      childProcess,
      settingsServers: [
        // As Scient resolves a Windows shim: one command line, run through the shell.
        { ...stdio("leaky", `"${process.execPath}" "${script}"`, []), shell: true },
        // Never starts, so it has no pid: stopping it must not signal Pi's process group.
        stdio("missing", NodePath.join(directory, "no-such-program"), []),
      ],
    });
    try {
      await bridge.handlers.get("session_start")!(
        { systemPrompt: "" },
        {
          model: { api: "openai-completions" },
          ui: { notify: (message: string) => notices.push(message) },
        },
      );
      assert.isAtLeast(spawned.length, 2);
      for (const entry of spawned) {
        assert.equal(entry.shell, entry.command.startsWith('"'));
        assert.deepEqual(entry.stdio, ["pipe", "pipe", "ignore"]);
        assert.equal(entry.env.LAB_KEY, key);
        // Pi holds the session's bearer; a settings server never sees it or Scient's other values.
        for (const name of ["T3_MCP_BEARER_TOKEN", "T3_MCP_URL", "T3_PI_RUNTIME_MODE"])
          assert.notProperty(entry.env, name);
        assert.notInclude(JSON.stringify(entry.env), "fixture-token");
      }
      assert.notInclude(JSON.stringify(bridge.env()), key);
      assert.notInclude(JSON.stringify(notices), key);
      assert.notInclude(JSON.stringify(bridge.tools.map((tool) => tool.name)), key);
    } finally {
      bridge.exit();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("Pi MCP event-stream responses", () => {
  const connector = {
    serverName: "remote",
    url: "http://fixture.invalid/mcp/connectors/remote",
    tools: [{ name: "lookup" }],
  };
  const callRemote = (bridge: { readonly tools: ReadonlyArray<RegisteredTool> }) =>
    bridge.tools.find((tool) => tool.name === "remote__lookup")!.execute("connector-call", {});

  it("joins a pretty-printed message split across data lines and chunks", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url }) =>
        url === connector.url
          ? sseResponse(`event: message\n${dataLines(message)}\n\n`, { chunkSize: 7 })
          : undefined,
    });
    const output = await callRemote(bridge);
    assert.equal(output.content[0]?.text, "remote:lookup");
  });

  it("decodes UTF-8 split across chunks inside a multi-line message", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url && method === "tools/call"
          ? sseResponse(
              `${dataLines({ ...message, result: { content: [{ type: "text", text: "Zürich ✓" }] } })}\n\n`,
              { chunkSize: 1 },
            )
          : undefined,
    });
    const output = await callRemote(bridge);
    assert.equal(output.content[0]?.text, "Zürich ✓");
  });

  it("resolves on the matching response while the stream stays open, then cancels it", async () => {
    const cancelled: string[] = [];
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url
          ? sseResponse(`data: ${JSON.stringify(message)}\n\n`, {
              open: true,
              onCancel: () => cancelled.push(method),
            })
          : undefined,
    });
    // Bootstrap (initialize, tools/list) completed over open streams too.
    assert.deepEqual(cancelled, ["initialize", "tools/list"]);
    const output = await callRemote(bridge);
    assert.equal(output.content[0]?.text, "remote:lookup");
    assert.deepEqual(cancelled, ["initialize", "tools/list", "tools/call"]);
  });

  it("skips comments, notifications and other requests' responses before the matching one", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url && method === "tools/call"
          ? sseResponse(
              [
                ": keep-alive",
                "",
                "event: message",
                "id: 1",
                "retry: 1000",
                `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}`,
                "",
                dataLines({
                  jsonrpc: "2.0",
                  id: message.id + 100,
                  result: { content: [{ type: "text", text: "wrong" }] },
                }),
                "",
                dataLines({ jsonrpc: "2.0", id: 7, method: "sampling/createMessage", params: {} }),
                "",
                dataLines(message),
                "",
                "",
              ].join("\n"),
              { open: true },
            )
          : undefined,
    });
    const output = await callRemote(bridge);
    assert.equal(output.content[0]?.text, "remote:lookup");
  });

  it("does not take a server request that reuses the pending id as its response", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url && method === "tools/call"
          ? sseResponse(
              [
                // The server numbers its own requests, so one may carry this call's id.
                dataLines({ jsonrpc: "2.0", id: message.id, method: "sampling/createMessage" }),
                "",
                dataLines(message),
                "",
                "",
              ].join("\n"),
              { open: true },
            )
          : undefined,
    });
    const output = await callRemote(bridge);
    assert.equal(output.content[0]?.text, "remote:lookup");
  });

  it.each([
    ["CRLF", "\r\n"],
    ["CR", "\r"],
  ])(
    "parses %s-delimited events, including terminators split across chunks",
    async (_name, eol) => {
      const bridge = await loadMcpBridge({
        modern: true,
        connectors: [connector],
        respond: (message, { url }) =>
          url === connector.url
            ? sseResponse(
                `: ping${eol}${eol}${dataLines({ jsonrpc: "2.0", method: "notifications/message", params: {} }, eol)}${eol}${eol}${dataLines(message, eol)}${eol}${eol}`,
                { chunkSize: 1, open: true },
              )
            : undefined,
      });
      const output = await callRemote(bridge);
      assert.equal(output.content[0]?.text, "remote:lookup");
    },
  );

  it("reports a JSON-RPC error carried by the matching event", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url && method === "tools/call"
          ? sseResponse(
              `${dataLines({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "upstream refused" } })}\n\n`,
              { open: true },
            )
          : undefined,
    });
    await expect(callRemote(bridge)).rejects.toThrow("upstream refused");
  });

  it("fails clearly when the stream ends without the matching response", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      connectors: [connector],
      respond: (message, { url, method }) =>
        url === connector.url && method === "tools/call"
          ? sseResponse(`${dataLines({ ...message, id: message.id + 1 })}\n\n`)
          : undefined,
    });
    await expect(callRemote(bridge)).rejects.toThrow(
      "MCP tools/call event stream ended without its response.",
    );
  });

  it("keeps Scient's own server working over an event stream", async () => {
    const bridge = await loadMcpBridge({
      respond: (message) => sseResponse(`data: ${JSON.stringify(message)}\n\n`, { open: true }),
    });
    const output = await bridge.tools[0]!.execute("scient-call", {});
    assert.equal(output.content[0]?.text, "browser snapshot");
  });
});

describe("loaded native Pi serialized request guard", () => {
  it.each(
    (["max_tokens", "max_completion_tokens", "max_output_tokens"] as const).map((key) => ({
      caseTitle: `bounds ${key} from final instructions and tools without deleting input`,
      key,
    })),
  )("$caseTitle", async ({ key }) => {
    const h = await loadContextGuard();
    const payload = {
      messages: [{ role: "tool", content: "completed-action-receipt" }],
      tools: [{ description: "t".repeat(90_000) }],
      system: "s".repeat(90_000),
      [key]: 65_536,
    };
    const result = h.request(payload);
    const budget = decodeBudget(result)[key];
    assert.isNumber(budget);
    assert.isBelow(budget ?? Infinity, 35_000);
    assert.strictEqual(Reflect.get(Object(result), "messages"), payload.messages);
    assert.strictEqual(Reflect.get(Object(result), "tools"), payload.tools);
    assert.equal(payload[key], 65_536);
    assert.lengthOf(h.compactions, 0);
  });

  it("accounts for images and keeps Anthropic thinking inside output", async () => {
    const h = await loadContextGuard();
    const payload = {
      messages: [
        { content: [{ type: "image", source: { type: "base64", data: "a".repeat(1_000_000) } }] },
      ],
      max_tokens: 90_000,
      thinking: { type: "enabled", budget_tokens: 80_000 },
    };
    const result = decodeBudget(h.request(payload));
    assert.isAbove(result.max_tokens ?? 0, 70_000);
    assert.isBelow(result.max_tokens ?? Infinity, 79_000);
    assert.isAtMost(result.thinking?.budget_tokens ?? Infinity, (result.max_tokens ?? 0) - 1_024);
    assert.equal(payload.max_tokens, 90_000);
    assert.equal(payload.thinking.budget_tokens, 80_000);
  });

  it("counts Gemini response schema and preserves output/thinking constraints", async () => {
    const h = await loadContextGuard();
    h.ctx.model.provider = "google";
    const payload = {
      contents: [{ parts: [{ text: "continue" }] }],
      generationConfig: {
        maxOutputTokens: 65_536,
        responseSchema: { description: "s".repeat(210_000) },
        thinkingConfig: { thinkingBudget: 40_000 },
      },
    };
    const result = decodeBudget(h.request(payload)).generationConfig;
    assert.isBelow(result?.maxOutputTokens ?? Infinity, 25_000);
    assert.isAtMost(
      result?.thinkingConfig.thinkingBudget ?? Infinity,
      (result?.maxOutputTokens ?? 0) - 1_024,
    );
    assert.equal(payload.generationConfig.maxOutputTokens, 65_536);
    assert.lengthOf(h.compactions, 0);
  });

  it("compacts once and sends only a hidden continuation before rejecting repeated overflow", async () => {
    const h = await loadContextGuard();
    const payload = {
      messages: [{ role: "tool", content: "done" }, { content: "x".repeat(300_000) }],
    };
    assert.strictEqual(h.request(payload), payload);
    assert.lengthOf(h.compactions, 1);
    h.latestCompaction().onComplete();
    assert.lengthOf(h.messages, 1);
    assert.equal(h.messages[0]?.message.customType, "scient-context-continuation");
    assert.isFalse(h.messages[0]?.message.display);
    assert.isTrue(h.messages[0]?.options.triggerTurn);
    assert.include(h.messages[0]?.message.content ?? "", "Do not repeat completed tool actions");
    assert.notInclude(h.messages[0]?.message.content ?? "", "x".repeat(100));
    h.request(payload);
    assert.lengthOf(h.compactions, 1);
    assert.equal(h.aborts(), 1);
    assert.include(h.notices.at(-1)?.message ?? "", "scient:context-limit:");
    h.nextInput();
    h.request(payload);
    assert.lengthOf(h.compactions, 2);
  });

  it("reports failed automatic compaction without replaying input", async () => {
    const h = await loadContextGuard();
    const payload = { messages: [{ content: "x".repeat(300_000) }] };
    h.request(payload);
    h.latestCompaction().onError(new Error("synthetic native compaction failure"));
    assert.lengthOf(h.messages, 0);
    assert.equal(h.notices.at(-1)?.kind, "error");
    assert.include(h.notices.at(-1)?.message ?? "", "scient:context-limit:");
    assert.equal(payload.messages[0]?.content.length, 300_000);
  });

  it("keeps the native Compact command completion and error callbacks", async () => {
    const h = await loadContextGuard();
    let completed = false;
    const pending = h
      .compactCommand()
      .handler("preserve decisions", h.ctx)
      .then(() => {
        completed = true;
      });
    assert.isFalse(completed);
    assert.equal(h.latestCompaction().customInstructions, "preserve decisions");
    h.latestCompaction().onComplete();
    await pending;
    assert.isTrue(completed);
    const failed = h
      .compactCommand()
      .handler("", h.ctx)
      .then(
        () => undefined,
        (error: Error) => error.message,
      );
    h.latestCompaction().onError(new Error("native Compact failed"));
    assert.equal(await failed, "native Compact failed");
  });

  it.effect(
    "loads the guard from the actual materialized MCP-disabled native launch extension",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cache = yield* fs.makeTempDirectoryScoped({ prefix: "scient-pi-context-extension-" });
        const extensionPath = yield* materializePiT3McpExtension(cache);
        const launch = buildPiRpcLaunch({
          launchArgs: [],
          environment: {},
          mcpSession: undefined,
          extensionPath,
        });
        assert.notProperty(launch.env, "T3_MCP_URL");
        assert.notProperty(launch.env, "T3_MCP_BEARER_TOKEN");
        assert.include(launch.args, extensionPath);
        const source = yield* fs.readFileString(extensionPath);
        const h = yield* Effect.promise(() => loadContextGuard(source));
        h.setNativeTokens(80_000);
        assert.equal(
          decodeBudget(h.request({ messages: [], max_tokens: 50_000 })).max_tokens,
          15_000,
        );
        assert.lengthOf(h.compactions, 0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("native Pi Scient awareness channel", () => {
  it.each(
    [false, true].map((mcpAvailable) => ({
      caseTitle: `appends exact awareness through before_agent_start with MCP ${mcpAvailable}`,
      mcpAvailable,
    })),
  )("$caseTitle", async ({ mcpAvailable }) => {
    type Hook = (event: {
      systemPrompt: string;
      systemPromptOptions?: { sections: Record<string, string> };
    }) => { systemPrompt: string } | undefined;
    const handlers = new Map<string, Hook>();
    const env: Record<string, string> = {
      PI_RUNTIME_GUIDANCE: "Scient orchestration guidance fixture",
      ...(mcpAvailable
        ? { T3_MCP_URL: "http://127.0.0.1:43123/mcp", T3_MCP_BEARER_TOKEN: "synthetic-token" }
        : {}),
    };
    const hostInstructions = "## Scient orchestration\nUse the Scient capability catalog.";
    const source = NodeModule.stripTypeScriptTypes(
      makePiMcpExtensionSource(hostInstructions)
        .replace(/^import .*;$/gm, "")
        .replace("export default async function", "async function"),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env },
      pi: {
        on: (name: string, handler: Hook) => handlers.set(name, handler),
        registerCommand: () => undefined,
      },
    });
    const hook = handlers.get("before_agent_start");
    assert.isDefined(hook);
    if (!hook) throw new Error("Missing native system prompt hook");
    const prompt = hook({ systemPrompt: "Native model instructions" })?.systemPrompt ?? "";
    assert.include(prompt, "Native model instructions\n\nScient orchestration guidance fixture");
    assert.equal(prompt.includes(hostInstructions), mcpAvailable);
    assert.notInclude(prompt, "T3 Code");
    assert.notInclude(prompt, "mcp__t3");
    assert.notInclude(prompt, "synthetic-token");
    assert.isUndefined(env.PI_RUNTIME_GUIDANCE);
    assert.isTrue(handlers.has("tool_call"));
    if (mcpAvailable) {
      const sections = { native: "keep native instructions" };
      const event = {
        systemPrompt: "Native model instructions",
        systemPromptOptions: { sections },
      };
      assert.isUndefined(hook(event));
      const guidance = event.systemPromptOptions.sections as Record<string, string>;
      assert.include(guidance.t3_code_orchestration, "Scient orchestration guidance fixture");
      assert.include(guidance.t3_code_orchestration, hostInstructions);
      assert.equal(guidance.native, "keep native instructions");
      assert.equal(event.systemPrompt, "Native model instructions");
    }
  });
});
