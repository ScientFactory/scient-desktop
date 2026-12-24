// oxlint-disable effecttsgo/node-builtin-import -- Executes the shipped Pi extension at its native JavaScript boundary.
// SCIENT-FORK:START — Scient Extensions: settings servers run as commands.
import * as NodeChildProcess from "node:child_process";
// SCIENT-FORK:END
import * as NodeCrypto from "node:crypto";
// SCIENT-FORK
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
// SCIENT-FORK
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";

// Only stub modules supplied by Pi and Node. A leftover T3 import must fail here.
const source = NodeModule.stripTypeScriptTypes(PI_T3_MCP_EXTENSION_SOURCE)
  .replace(/^import [^;]+ from "(?:node:[^"]+|@earendil-works\/pi-coding-agent|typebox)";/gm, "")
  .replace("export default async function", "async function");
export const mcpExtensionScript = new NodeVM.Script(`${source}\nt3McpExtension(pi)`);

// SCIENT-FORK:START — Scient Extensions connectors: tests type connector tool registrations.
export interface RegisteredTool {
  // SCIENT-FORK:END
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly outputSchema?: unknown;
  readonly exposure?: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: ReadonlyArray<string>;
  readonly prepareLoadout?: (loadout: {
    readonly declared: ReadonlyArray<RegisteredTool>;
    readonly callable: ReadonlyArray<RegisteredTool>;
    readonly registered: ReadonlyArray<RegisteredTool>;
    readonly getExposure: (name: string) => string;
  }) => { readonly hiddenDeclarations?: ReadonlyArray<string> } | undefined;
  readonly execute: (
    id: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{
    readonly content: ReadonlyArray<{
      readonly type: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
    readonly isError?: boolean;
  }>;
}

type AgentStartHook = (
  event: {
    systemPrompt: string;
    systemPromptOptions?: { sections?: Record<string, string> | null; forceSystemPrompt?: string };
  },
  ctx: {
    model?: { api: string };
    ui: { notify: (message: string, severity: string) => void };
  },
) => Promise<{ systemPrompt: string } | undefined>;

// SCIENT-FORK:START — Scient Extensions connectors: proxied MCP server fixtures.
export interface FixtureConnector {
  readonly serverName: string;
  readonly url: string;
  readonly tools: ReadonlyArray<{
    readonly name: string;
    readonly description?: string;
    readonly annotations?: { readonly readOnlyHint?: boolean };
  }>;
  /** Listed verbatim after `tools`, as a misbehaving server might send them. */
  readonly malformedTools?: ReadonlyArray<unknown>;
  /** Fail every request, as an unreachable or misconfigured connector would. */
  readonly fail?: boolean;
}
// SCIENT-FORK:END

function activatesOnRegistration(tool: RegisteredTool) {
  return (
    tool.exposure === undefined || tool.exposure === "direct" || tool.exposure === "model-only"
  );
}

export async function loadMcpBridge(
  options: {
    readonly modern?: boolean;
    readonly browserToolsAvailable?: boolean;
    readonly result?: unknown;
    readonly toolSearchAvailable?: boolean;
    readonly toolSearchDisabled?: boolean;
    // Pi activates direct and model-only tools when they are registered.
    readonly activatesOnRegistration?: boolean;
    readonly allowsTool?: (name: string) => boolean;
    readonly toolNameMap?: Readonly<Record<string, string>>;
    readonly runtimeMode?: string;
    readonly inputSchema?: Record<string, unknown>;
    // SCIENT-FORK:START — Scient Extensions connectors: fixture servers and response encoding.
    readonly connectors?: ReadonlyArray<FixtureConnector>;
    /** Pi's process arguments, read by the project trust notice. */
    readonly argv?: ReadonlyArray<string>;
    /** The settings servers passed to Pi in its bootstrap file, and fixture servers answering at their URLs. */
    readonly settingsServers?: ReadonlyArray<unknown>;
    readonly servers?: ReadonlyArray<FixtureConnector>;
    readonly childProcess?: typeof NodeChildProcess;
    /** Sends a request over the network instead of to the fixtures; undefined keeps the fixtures. */
    readonly network?: (url: string, init: RequestInit) => Promise<Response> | undefined;
    /** Encodes a JSON-RPC response; undefined keeps the plain `application/json` reply. */
    readonly respond?: (
      message: { readonly jsonrpc: "2.0"; readonly id: number; readonly result: unknown },
      request: { readonly url: string; readonly method: string },
    ) => Response | undefined;
    // SCIENT-FORK:END
  } = {},
) {
  const handlers = new Map<string, AgentStartHook>();
  let agentStartHookCount = 0;
  const tools: RegisteredTool[] = [];
  const requests: Array<{ readonly method: string; readonly params?: unknown }> = [];
  let activeTools = ["read"];
  let bridgeSourcePath = "/fixture/pi-t3-extension.ts";
  const transports: Array<{
    readonly url: string;
    readonly authorization: string;
    readonly signal: AbortSignal | undefined;
    // SCIENT-FORK
    readonly headers: Record<string, string>;
  }> = [];
  // SCIENT-FORK:START — Scient Extensions: Pi's environment and exit hooks, as the extension sees them.
  let piEnv: Record<string, string | undefined> = {};
  const exitHooks: Array<() => void> = [];
  // SCIENT-FORK:END
  const servers: Array<{ readonly name: string; readonly config: Record<string, unknown> }> = [];
  const catalog = [
    {
      name: "orchestrator_capabilities",
      description: "Discover available providers and models.",
      annotations: { readOnlyHint: true },
    },
    { name: "delegate_task", description: "Delegate work to another agent." },
    {
      name: "task_status",
      description: "Check delegated work.",
      annotations: { readOnlyHint: false },
    },
    { name: "preview_snapshot", description: "Inspect the collaborative browser." },
  ].map((tool) => ({
    ...tool,
    inputSchema: options.inputSchema ?? { type: "object", properties: {} },
    outputSchema: { type: "object", properties: { count: { type: "number" } } },
  }));
  // SCIENT-FORK:START — Scient Extensions: settings servers arrive in a private file, as Scient writes it.
  const settingsServersPath =
    options.settingsServers === undefined
      ? undefined
      : NodePath.join(
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pi-settings-bootstrap-")),
          "settings-servers.json",
        );
  if (settingsServersPath !== undefined)
    NodeFS.writeFileSync(settingsServersPath, JSON.stringify(options.settingsServers), {
      mode: 0o600,
    });
  // SCIENT-FORK:END
  await mcpExtensionScript.runInNewContext({
    process: {
      // SCIENT-FORK:START — the project trust notice reads Pi's arguments.
      argv: options.argv ?? [],
      once: (_event: string, hook: () => void) => exitHooks.push(hook),
      // SCIENT-FORK:END
      // SCIENT-FORK: read back after the extension runs.
      env: (piEnv = {
        T3_MCP_BROWSER_TOOLS: options.browserToolsAvailable ? "1" : "0",
        T3_MCP_URL: "http://fixture.invalid/mcp",
        T3_MCP_BEARER_TOKEN: "fixture-token",
        ...(options.toolNameMap === undefined
          ? {}
          : { PI_TOOL_NAME_MAP: JSON.stringify(options.toolNameMap) }),
        // SCIENT-FORK:START — Scient Extensions connectors delivered with the session credential.
        ...(options.connectors === undefined
          ? {}
          : {
              T3_MCP_CONNECTORS: JSON.stringify(
                options.connectors.map(({ serverName, url }) => ({ serverName, url })),
              ),
            }),
        ...(settingsServersPath === undefined
          ? {}
          : { T3_MCP_SETTINGS_SERVERS_FILE: settingsServersPath }),
        // SCIENT-FORK:END
        T3_PI_MCP_EXTENSION_PATH: "/fixture/pi-t3-extension.ts",
        T3_PI_RUNTIME_MODE: options.runtimeMode,
        // SCIENT-FORK
      }),
    },
    // SCIENT-FORK
    NodeChildProcess: options.childProcess ?? NodeChildProcess,
    NodeFS,
    AbortSignal,
    // SCIENT-FORK: Scient Extensions connectors: streamed responses.
    TextDecoder,
    NodeCrypto,
    NodePath,
    Type: { Unsafe: (schema: unknown) => schema },
    fetch: async (
      url: string,
      transport: { body: string; headers: Record<string, string>; signal?: AbortSignal },
    ) => {
      transport.signal?.throwIfAborted();
      // SCIENT-FORK
      const sent = options.network?.(url, transport as RequestInit);
      if (sent !== undefined) return sent;
      transports.push({
        url,
        authorization: transport.headers.authorization!,
        signal: transport.signal,
        // SCIENT-FORK
        headers: transport.headers,
      });
      const request = JSON.parse(transport.body) as {
        id: number;
        method: string;
        params?: unknown;
      };
      requests.push(request);
      // SCIENT-FORK:START — Scient Extensions connectors: fixture servers answer their own requests.
      const connector = [...(options.connectors ?? []), ...(options.servers ?? [])].find(
        (candidate) => candidate.url === url,
      );
      if (connector?.fail === true) {
        return new Response("connector unavailable", { status: 502 });
      }
      const calledTool =
        typeof request.params === "object" && request.params !== null && "name" in request.params
          ? String(request.params.name)
          : "";
      const result =
        request.method === "tools/list"
          ? {
              tools:
                connector === undefined
                  ? catalog
                  : [
                      ...connector.tools.map((tool) => ({
                        ...tool,
                        inputSchema: { type: "object", properties: {} },
                      })),
                      ...(connector.malformedTools ?? []),
                    ],
            }
          : request.method === "tools/call"
            ? connector === undefined
              ? (options.result ?? { content: [{ type: "text", text: "browser snapshot" }] })
              : { content: [{ type: "text", text: `${connector.serverName}:${calledTool}` }] }
            : {};
      const message = { jsonrpc: "2.0" as const, id: request.id, result };
      return (
        options.respond?.(message, { url, method: request.method }) ??
        new Response(JSON.stringify(message), {
          headers: { "content-type": "application/json" },
        })
      );
      // SCIENT-FORK:END
    },
    pi: {
      registerCommand: () => undefined,
      sendMessage: () => undefined,
      on: (name: string, handler: AgentStartHook) => {
        if (name === "before_agent_start" && ++agentStartHookCount > 1)
          throw new Error("Pi MCP bridge registered duplicate native system-prompt hooks.");
        handlers.set(name, handler);
      },
      registerTool: (tool: RegisteredTool) => {
        if (options.allowsTool && !options.allowsTool(tool.name)) return;
        const index = tools.findIndex((current) => current.name === tool.name);
        const previous = index === -1 ? undefined : tools[index];
        if (index === -1) tools.push(tool);
        else tools[index] = tool;
        if (
          options.activatesOnRegistration &&
          activatesOnRegistration(tool) &&
          (previous === undefined || !activatesOnRegistration(previous)) &&
          !activeTools.includes(tool.name)
        ) {
          activeTools = [...activeTools, tool.name];
        }
      },
      getActiveTools: () => activeTools,
      setActiveTools: (names: string[]) => {
        activeTools = names.filter((name) => options.allowsTool?.(name) ?? true);
      },
      getAllTools: () => [
        ...tools.map((tool) => ({ name: tool.name, sourceInfo: { path: bridgeSourcePath } })),
        ...(options.toolSearchAvailable &&
        !options.toolSearchDisabled &&
        (options.allowsTool?.("tool_search") ?? true)
          ? [{ name: "tool_search", sourceInfo: { path: "builtin:tool-search" } }]
          : []),
      ],
      ...(options.modern
        ? {
            registerMcpServer: (name: string, config: Record<string, unknown>) =>
              servers.push({ name, config }),
            unregisterMcpServer: () => servers.splice(0),
          }
        : {}),
    },
  });
  const exposureOf = (name: string) =>
    tools.find((tool) => tool.name === name)?.exposure ?? "direct";
  // Pi resolves model tool calls against the active, non-hidden tools only.
  const modelTools = () =>
    tools.filter((tool) => activeTools.includes(tool.name) && exposureOf(tool.name) !== "hidden");
  // Pi's ctx.executeTool() catalog, which codemode scripts search and list.
  const callableTools = () =>
    tools.filter(
      (tool) =>
        ["codemode", "deferred"].includes(exposureOf(tool.name)) ||
        (exposureOf(tool.name) === "direct" && activeTools.includes(tool.name)),
    );
  const projectDeclarations = (names: readonly string[]) => {
    const active = modelTools();
    const loadout = {
      declared: active,
      callable: callableTools(),
      registered: tools,
      getExposure: exposureOf,
    };
    const hidden = new Set(
      active.flatMap((tool) => tool.prepareLoadout?.(loadout)?.hiddenDeclarations ?? []),
    );
    return names.filter((name) => !hidden.has(name));
  };
  return {
    handlers,
    tools,
    declaredTools: () => projectDeclarations(modelTools().map((tool) => tool.name)),
    projectDeclarations,
    callableTools: () => callableTools().map((tool) => tool.name),
    callModelTool: async (requestedName: string, args: Record<string, unknown>) => {
      // Pi executes the tool calls of the message its message_end handlers return.
      const message = { role: "assistant", content: [{ type: "toolCall", name: requestedName }] };
      const messageEnd = handlers.get("message_end") as unknown as
        | ((event: { message: typeof message }) => { message?: typeof message } | undefined)
        | undefined;
      const name = messageEnd?.({ message })?.message?.content[0]?.name ?? message.content[0]!.name;
      const tool = modelTools().find((candidate) => candidate.name === name);
      if (tool === undefined) {
        return { content: [{ type: "text", text: `Tool ${name} not found` }], isError: true };
      }
      return tool.execute("model-call", args);
    },
    setBridgeSourcePath: (path: string) => {
      bridgeSourcePath = path;
    },
    requests,
    servers,
    transports,
    // SCIENT-FORK:START — Scient Extensions: Pi's environment, and Pi exiting.
    env: () => piEnv,
    settingsServersPath,
    exit: () => exitHooks.forEach((hook) => hook()),
    // SCIENT-FORK:END
    getActiveTools: () => activeTools,
    restoreActiveTools: (names: string[]) => {
      activeTools = names;
    },
  };
}
