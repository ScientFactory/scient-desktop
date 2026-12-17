// No T3 imports inside the string; resolve Pi and typebox from the user's Pi install.
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { piContextExtension } from "./contextExtension.ts";
// SCIENT-FORK:START — Scient Extensions: settings servers' helpers, shared with Scient Agent.
import { SETTINGS_SERVER_EXTENSION_HELPERS } from "@t3tools/shared/settingsServerDelivery";
// SCIENT-FORK:END
import { SKILL_TRAILING_PUNCTUATION } from "@t3tools/shared/composerInlineTokens";
import { SCRIPT_PUNCTUATION } from "@t3tools/shared/markdownLinks";

export const PI_T3_MCP_EXTENSION_FILENAME = "pi-t3-mcp-extension.ts";

export const T3_MCP_BROWSER_TOOLS_ENV = "T3_MCP_BROWSER_TOOLS";

export const T3_MCP_URL_ENV = "T3_MCP_URL";
export const T3_MCP_BEARER_ENV = "T3_MCP_BEARER_TOKEN";
export const T3_PI_RUNTIME_MODE_ENV = "T3_PI_RUNTIME_MODE";
export const T3_PI_MCP_EXTENSION_PATH_ENV = "T3_PI_MCP_EXTENSION_PATH";
// SCIENT-FORK:START — Scient Extensions: connectors delivered with the session credential.
/** JSON array of `{ serverName, url }`; set only when the session delivers connectors. */
export const T3_MCP_CONNECTORS_ENV = "T3_MCP_CONNECTORS";
/**
 * Path of a private file holding the session's settings servers, with their own headers or
 * command and variables; set only when the session gets some. The extension reads it once and
 * deletes it, so no key is ever in Pi's environment.
 */
export const T3_MCP_SETTINGS_SERVERS_FILE_ENV = "T3_MCP_SETTINGS_SERVERS_FILE";
// SCIENT-FORK:END
export const PI_T3_SERVICE_TIER_COMMAND = "t3-service-tier";
export const PI_T3_PREPARED_COMPACTION_COMMAND = "t3-prepared-compaction";
// Pi reports no compaction settings over RPC, so the extension reports its model's compaction
// point as this status whenever a turn starts or the model changes.
export const PI_T3_COMPACTION_POINT_STATUS = "t3-compaction-point";
// Turns that status on; T3 sends it before each turn while background compaction is on.
export const PI_T3_COMPACTION_POINT_COMMAND = "t3-compaction-point";
// Pi's built-in compaction.reserveTokens.
const PI_DEFAULT_COMPACTION_RESERVE_TOKENS = 16_384;
// Anthropic models with fast mode (the \`speed\` field, no beta header); Pi's catalog lists no tiers for them.
export const PI_ANTHROPIC_FAST_MODE_MODELS = [
  "claude-fable-5-2",
  "claude-mythos-5-2",
  "claude-opus-5-5",
] as const;

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

// Pi serializes the first 2,000 characters of a tool result. Keep that prefix intact
// and show a bounded continuation only to the summarizer on the copy.
export const T3_PI_CACHE_SESSION_ID_ENV = "T3_PI_CACHE_SESSION_ID";

/**
 * Loaded into a prompt-suggestion copy of a session: nothing the prediction asks for may run,
 * and requests carry the live session's id, which providers like OpenAI key their cache on.
 */
export const PI_T3_SUGGESTION_GUARD_EXTENSION_SOURCE = `\
const LIVE_SESSION_ID = process.env[${JSON.stringify("T3_PI_CACHE_SESSION_ID")}];

export default function t3SuggestionGuard(pi) {
  pi.on("tool_call", () => ({
    block: true,
    reason: "Tools are unavailable while predicting the next prompt.",
  }));
  if (!LIVE_SESSION_ID) return;
  const own = (ctx) => ctx.sessionManager.getSessionId();
  pi.on("before_provider_request", (event, ctx) =>
    event.payload?.prompt_cache_key === own(ctx)
      ? { ...event.payload, prompt_cache_key: LIVE_SESSION_ID }
      : undefined,
  );
  pi.on("before_provider_headers", (event, ctx) => {
    for (const [name, value] of Object.entries(event.headers)) {
      if (value === own(ctx)) event.headers[name] = LIVE_SESSION_ID;
    }
  });
}
`;

export const PI_T3_COMPACTION_EXTENSION_SOURCE = `\
import * as Pi from "@earendil-works/pi-coding-agent";

function preserveToolOutput(preparation) {
  const withTail = (message) => {
    if (message.role !== "toolResult" || !Array.isArray(message.content) ||
        !message.content.every((part) => part?.type === "text" && typeof part.text === "string")) return [message];
    const output = message.content.map((part) => part.text).join("");
    if (output.length <= 2000 || Pi.serializeConversation?.([message])?.includes(output)) return [message];
    const tail = output.slice(Math.max(2000, output.length - 750)).toWellFormed();
    const text = "[end of preceding tool result]\\n" + tail;
    return [message, { ...message, content: [{ type: "text", text }] }];
  };
  preparation.messagesToSummarize = preparation.messagesToSummarize.flatMap(withTail);
  preparation.turnPrefixMessages = preparation.turnPrefixMessages.flatMap(withTail);
}

export default function t3Compaction(pi: Pi.ExtensionAPI) {
  pi.on("session_before_compact", ({ preparation }) => {
    const { messagesToSummarize, turnPrefixMessages, settings, tokensBefore } = preparation;
    const messages = [...messagesToSummarize, ...turnPrefixMessages];
    // With a large new prompt Pi may only be summarizing a tiny preceding turn.
    // Wait until the cut advances past enough history to leave space for another step.
    const minimum = Math.min(settings?.keepRecentTokens ?? 0, tokensBefore / 10);
    if (Pi.estimateTokens && messages.reduce((sum, message) => sum + Pi.estimateTokens(message), 0) < minimum) {
      return { cancel: true };
    }
    preserveToolOutput(preparation);
  });
}
`;

// SCIENT-FORK:START — optional host copy keeps the package default generic.
export const makePiMcpExtensionSource = (
  orchestrationInstructions = T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  delegateOnlyInstructions = t3CodeOrchestrationSections(false).join("\n\n"),
): string => {
  return /* SCIENT-FORK:END */ `\
import { stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
// SCIENT-FORK:START: Scient Extensions: settings servers run as commands.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
// SCIENT-FORK:END
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(T3_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(T3_MCP_BEARER_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(T3_PI_RUNTIME_MODE_ENV)};
const EXTENSION_PATH_ENV = ${JSON.stringify(T3_PI_MCP_EXTENSION_PATH_ENV)};
// SCIENT-FORK:START: Scient Extensions: connector list; authenticated with TOKEN_ENV.
const CONNECTORS_ENV = ${JSON.stringify(T3_MCP_CONNECTORS_ENV)};
// Settings servers, each with its own credentials; never TOKEN_ENV.
const SETTINGS_SERVERS_FILE_ENV = ${JSON.stringify(T3_MCP_SETTINGS_SERVERS_FILE_ENV)};
// SCIENT-FORK:END
const RUNTIME_GUIDANCE_ENV = "PI_RUNTIME_GUIDANCE";
const TOOL_NAME_MAP_ENV = "PI_TOOL_NAME_MAP";
const BROWSER_TOOLS_ENV = ${JSON.stringify(T3_MCP_BROWSER_TOOLS_ENV)};
const BROWSER_INSTRUCTIONS = ${JSON.stringify(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim())};
const ORCHESTRATION_INSTRUCTIONS = ${
    // SCIENT-FORK:START — serialize the selected host copy into generated source.
    JSON.stringify(orchestrationInstructions.trim())
  };
const DELEGATE_ONLY_INSTRUCTIONS = ${
    JSON.stringify(delegateOnlyInstructions.trim())
    // SCIENT-FORK:END
  };
const PULL_REQUEST_LINKING_INSTRUCTIONS = ${JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS)};
const SERVICE_TIER_COMMAND = ${JSON.stringify(PI_T3_SERVICE_TIER_COMMAND)};
const PREPARED_COMPACTION_COMMAND = ${JSON.stringify(PI_T3_PREPARED_COMPACTION_COMMAND)};
const COMPACTION_POINT_STATUS = ${JSON.stringify(PI_T3_COMPACTION_POINT_STATUS)};
const COMPACTION_POINT_COMMAND = ${JSON.stringify(PI_T3_COMPACTION_POINT_COMMAND)};
const DEFAULT_COMPACTION_RESERVE_TOKENS = ${PI_DEFAULT_COMPACTION_RESERVE_TOKENS};
const ANTHROPIC_FAST_MODE_MODELS = new Set(${JSON.stringify(PI_ANTHROPIC_FAST_MODE_MODELS)});
const PI_SKILL_MENTION_PATTERN = new RegExp(${JSON.stringify(String.raw`(?<=(?:^|\s|${SCRIPT_PUNCTUATION.source})[*~]*)\p{Sc}((?:(?!${SCRIPT_PUNCTUATION.source})\S)+)`)}, "gu");
const PI_SKILL_TRAILING_PUNCTUATION = new Set(${JSON.stringify([...SKILL_TRAILING_PUNCTUATION])});
const PI_CURRENCY_NAME_PATTERN = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/;
const PROTOCOL = "2025-06-18";
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set(${JSON.stringify(PI_FILE_CHANGE_TOOLS)});

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

function isInside(root: string, target: string): boolean {
  return target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep) &&
    target !== root;
}

// Pi's built-in edit/write normalize these forms before resolving against cwd.
// Leave Windows shell aliases, device paths, and ambiguous names for confirmation.
function resolveEditPath(input: string, cwd: string): string | undefined {
  let path = input.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = NodeOS.homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\\\"))) {
    path = NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) path = NodeURL.fileURLToPath(path);
  if (path.length === 0 || path.includes("\\0")) return;
  if (process.platform === "win32") {
    if (path.startsWith("/") || path.startsWith("\\\\") || /^[a-z]:(?![\\\\/])/i.test(path)) return;
    const segments = path.replace(/^[a-z]:/i, "").split(/[\\\\/]/);
    if (segments.some((segment) => segment !== "." && segment !== ".." &&
      (/[. ]$/.test(segment) || /[:<>"|?*]/.test(segment) ||
        /^(con|conin\\$|conout\\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\\.|$)/i.test(segment)))) return;
  }
  return NodePath.resolve(cwd, path);
}

async function isWorkspaceEdit(toolName: string, input: unknown, cwd: string): Promise<boolean> {
  if (typeof input !== "object" || input === null || !("path" in input) ||
    typeof input.path !== "string" || typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return false;
  try {
    const launchCwd = process.cwd();
    const root = await NodeFSP.realpath(launchCwd);
    if (cwd !== launchCwd && await NodeFSP.realpath(cwd) !== root) return false;
    const target = resolveEditPath(input.path, cwd);
    if (target === undefined || (!isInside(cwd, target) && !isInside(root, target))) return false;
    let candidate = target;
    for (;;) {
      const real = await NodeFSP.realpath(candidate).catch((error: NodeJS.ErrnoException) => {
        if (toolName === "write" && error.code === "ENOENT") return undefined;
        throw error;
      });
      if (real !== undefined) {
        if (candidate === target) {
          if (!isInside(root, real)) return false;
          const file = await NodeFSP.stat(real);
          return file.isFile() && file.nlink === 1;
        }
        return (real === root || isInside(root, real)) && (await NodeFSP.stat(real)).isDirectory();
      }
      // A dangling symlink is an existing entry even though realpath returned ENOENT.
      const exists = await NodeFSP.lstat(candidate).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      const parent = NodePath.dirname(candidate);
      if (exists || parent === candidate) return false;
      candidate = parent;
    }
  } catch {
    return false;
  }
}

// The app keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  if (text.length <= 4_000) return text;
  const hash = NodeCrypto.createHash("sha256").update(text, "utf16le").digest("hex");
  return text.slice(0, 4_000) + "\\n... " + (text.length - 4_000) +
    " more characters not shown (sha256 " + hash + ")";
}

// SCIENT-FORK:START: Scient Extensions: incremental, request-correlated response reader. Remote Streamable
// HTTP servers (Scient connectors) split one JSON message across several data lines and
// may keep the event stream open after answering, so read events as they complete and
// stop at the message answering this request.
async function readJsonRpcResponse(
  response: Response,
  id: number,
  method: string,
): Promise<JsonRpcResponse | undefined> {
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const body = await response.text();
    return body.length === 0 ? undefined : (JSON.parse(body) as JsonRpcResponse);
  }
  const ended = \`MCP \${method} event stream ended without its response.\`;
  if (response.body === null) throw new Error(ended);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const lineBreak = /\\r\\n|\\r|\\n/g;
  let buffer = "";
  // A CR ends its line at once; an LF arriving next completes the same CRLF.
  let skipLf = false;
  let data: string[] = [];
  const dispatch = (): JsonRpcResponse | undefined => {
    const payload = data.join("\\n");
    data = [];
    // An event without data carries no message.
    if (payload === "") return undefined;
    let message: unknown;
    try {
      message = JSON.parse(payload);
    } catch {
      throw new Error(\`MCP \${method} event stream sent a message that is not JSON.\`);
    }
    // Notifications, server requests (which may reuse this id: the server numbers its own
    // requests) and other requests' responses are not this answer.
    if (typeof message !== "object" || message === null || "method" in message) return undefined;
    const response = message as JsonRpcResponse;
    return response.id === id && ("result" in response || "error" in response)
      ? response
      : undefined;
  };
  // A blank line completes an event; only data fields carry the message.
  const consume = (line: string): JsonRpcResponse | undefined => {
    if (line.length === 0) return dispatch();
    const colon = line.indexOf(":");
    if ((colon === -1 ? line : line.slice(0, colon)) !== "data") return undefined;
    const value = colon === -1 ? "" : line.slice(colon + 1);
    data.push(value.startsWith(" ") ? value.slice(1) : value);
    return undefined;
  };
  try {
    while (true) {
      const chunk = await reader.read();
      let text = decoder.decode(chunk.value, { stream: !chunk.done });
      if (skipLf && text.length > 0) {
        skipLf = false;
        if (text.startsWith("\\n")) text = text.slice(1);
      }
      buffer += text;
      let start = 0;
      lineBreak.lastIndex = 0;
      for (let match = lineBreak.exec(buffer); match !== null; match = lineBreak.exec(buffer)) {
        const matched = consume(buffer.slice(start, match.index));
        start = lineBreak.lastIndex;
        if (matched !== undefined) return matched;
      }
      if (start > 0 && start === buffer.length && buffer.endsWith("\\r")) skipLf = true;
      buffer = buffer.slice(start);
      if (chunk.done) {
        // Accept a final event whose closing blank line never arrived.
        const matched = consume(buffer) ?? dispatch();
        if (matched !== undefined) return matched;
        throw new Error(ended);
      }
    }
  } finally {
    // Best effort: an answered stream may stay open, and nothing else will drain it.
    reader.cancel().catch(() => undefined);
  }
}
// SCIENT-FORK:END

function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = (Type as { Unsafe?: (value: unknown) => unknown }).Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<Record<string, unknown>>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  let resourceTextRemaining = 12_000;
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      } else if (part && resourceTextRemaining > 0 && (part.type === "resource_link" || part.type === "resource")) {
        const resource = part.type === "resource" && typeof part.resource === "object" && part.resource !== null
          ? part.resource as Record<string, unknown>
          : part;
        const text = ["Resource", part.name, resource.uri, part.description, resource.mimeType, resource.text]
          .filter((value): value is string => typeof value === "string" && value.length > 0)
          .map((value) => value.slice(0, resourceTextRemaining))
          .join("\\n")
          .slice(0, resourceTextRemaining);
        content.push({ type: "text", text });
        resourceTextRemaining -= text.length;
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

function mcpScriptResult(result: JsonValue | undefined) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

// SCIENT-FORK:START: Scient Extensions: a settings server sends its own headers, not the bearer.
function createMcpClient(
  endpoint: string,
  token: string | undefined,
  ownHeaders: Record<string, string> = {},
) {
// SCIENT-FORK:END
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      // SCIENT-FORK:START
      ...ownHeaders,
      ...(token === undefined
        ? {}
        : { authorization: token.startsWith("Bearer ") ? token : \`Bearer \${token}\` }),
      // SCIENT-FORK:END
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (method: string, params?: unknown, signal?: AbortSignal) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      // SCIENT-FORK: a redirect would carry a settings server's headers to another address.
      redirect: "error",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    // SCIENT-FORK:START: Scient Extensions: read only until this request's response; streams may stay open.
    if (!response.ok) {
      const body = await response.text();
      throw new Error(\`MCP \${method} failed (\${response.status}): \${body.slice(0, 400)}\`);
    }
    const parsed = await readJsonRpcResponse(response, id, method);
    if (parsed === undefined) return undefined;
    // SCIENT-FORK:END
    if (parsed.error) {
      throw new Error(parsed.error.message ?? \`MCP \${method} returned an error\`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      // SCIENT-FORK
      redirect: "error",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal,
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "scient-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      return request("tools/call", { name, arguments: args }, signal);
    },
  };
}

// SCIENT-FORK:START: Scient Extensions: connectors: extra proxied MCP servers sharing the session credential.
type ConnectorClient = {
  readonly connect: (signal?: AbortSignal) => Promise<void>;
  readonly listTools: (signal?: AbortSignal) => Promise<McpTool[]>;
  readonly callTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<JsonValue | undefined>;
};

type ConnectorSession = {
  readonly serverName: string;
  readonly client: ConnectorClient;
  catalog: ReadonlyArray<McpTool>;
  started: Promise<void> | undefined;
};

function connectorSessionsFromEnv(token: string): ConnectorSession[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(env(CONNECTORS_ENV) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const sessions: ConnectorSession[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const { serverName, url } = entry as Record<string, unknown>;
    if (typeof serverName !== "string" || !/^[a-z0-9_-]{1,48}$/.test(serverName)) continue;
    if (typeof url !== "string" || url.length === 0) continue;
    if (sessions.some((session) => session.serverName === serverName)) continue;
    sessions.push({ serverName, client: createMcpClient(url, token), catalog: [], started: undefined });
  }
  return sessions;
}

// SCIENT-FORK:START: Scient Extensions: settings servers, each on its own credentials.
type SettingsServer =
  | {
      readonly type: "http";
      readonly serverName: string;
      readonly url: string;
      readonly headers: Record<string, string>;
      readonly secrets: ReadonlyArray<string>;
    }
  | {
      readonly type: "stdio";
      readonly serverName: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      // Scient resolved the command for this host: on Windows a shim runs as one cmd.exe line.
      readonly shell: boolean;
      readonly env: Record<string, string>;
      readonly secrets: ReadonlyArray<string>;
    };

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

const SETTINGS_SERVERS_KEY = Symbol.for("scient.pi.settingsServers");

${SETTINGS_SERVER_EXTENSION_HELPERS}
// Read once per process, then deleted; a reloaded extension finds the list here.
function settingsServersFromBootstrap(): ReadonlyArray<SettingsServer> {
  const store = globalThis as unknown as Record<symbol, ReadonlyArray<SettingsServer> | undefined>;
  const path = env(SETTINGS_SERVERS_FILE_ENV);
  delete process.env[SETTINGS_SERVERS_FILE_ENV];
  if (path === undefined) return store[SETTINGS_SERVERS_KEY] ?? [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    parsed = [];
  } finally {
    try {
      NodeFS.unlinkSync(path);
    } catch {}
  }
  const servers = (Array.isArray(parsed) ? parsed : []).flatMap((entry): SettingsServer[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const server = entry as Record<string, unknown>;
    const serverName = server.serverName;
    if (typeof serverName !== "string" || !/^[a-z0-9_-]{1,48}$/.test(serverName)) return [];
    const secrets = Array.isArray(server.secrets)
      ? server.secrets.filter((secret): secret is string => typeof secret === "string")
      : [];
    if (server.type === "http" && typeof server.url === "string" && server.url.length > 0)
      return [{ type: "http", serverName, url: server.url, headers: stringRecord(server.headers), secrets }];
    if (server.type === "stdio" && typeof server.command === "string" && server.command.length > 0)
      return [{
        type: "stdio",
        serverName,
        command: server.command,
        args: Array.isArray(server.args)
          ? server.args.filter((arg): arg is string => typeof arg === "string")
          : [],
        shell: server.shell === true,
        env: stringRecord(server.env),
        secrets,
      }];
    return [];
  });
  store[SETTINGS_SERVERS_KEY] = servers;
  return servers;
}

/**
 * A settings server run as a command, as Claude and Codex start one: its variables added to
 * Pi's environment without Scient's own, newline-delimited JSON-RPC on stdin and stdout. A
 * failed start or handshake stops it, so a retry starts it again; it ends with Pi.
 */
function createStdioMcpClient(
  server: Extract<SettingsServer, { readonly type: "stdio" }>,
): ConnectorClient {
  type Pending = {
    readonly resolve: (value: JsonValue | undefined) => void;
    readonly reject: (error: Error) => void;
  };
  const child = settingsServerChildSlot();
  let failure: Error | undefined;
  let nextId = 1;
  let buffer = "";
  const pending = new Map<number, Pending>();
  const fail = (error: Error) => {
    failure ??= error;
    for (const entry of pending.values()) entry.reject(failure);
    pending.clear();
  };
  const stop = child.stop;
  const write = (message: unknown) => {
    if (failure === undefined) child.current()?.stdin?.write(JSON.stringify(message) + "\\n");
  };
  const onLine = (line: string) => {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.method === "string") {
      // The server's own requests: answer a ping, decline the rest so it never waits.
      if ("id" in message)
        write(
          message.method === "ping"
            ? { jsonrpc: "2.0", id: message.id, result: {} }
            : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not supported." } },
        );
      return;
    }
    const id = typeof message.id === "number" ? message.id : undefined;
    const entry = id === undefined ? undefined : pending.get(id);
    if (id === undefined || entry === undefined) return;
    pending.delete(id);
    const error = message.error as { readonly message?: unknown } | undefined;
    if (error !== undefined && error !== null)
      entry.reject(
        new Error(typeof error.message === "string" ? error.message : "MCP request failed"),
      );
    else entry.resolve(message.result as JsonValue | undefined);
  };
  const start = () => {
    if (child.current() !== undefined) return;
    failure = undefined;
    buffer = "";
    const started = NodeChildProcess.spawn(server.command, [...server.args], {
      env: settingsServerChildEnvironment(process.env, server.env),
      shell: server.shell,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    child.set(started);
    started.once("error", (error) => {
      child.release(started);
      fail(new Error("Could not start " + server.serverName + ": " + error.message));
    });
    started.once("exit", () => {
      child.release(started);
      fail(new Error(server.serverName + " stopped."));
    });
    started.stdin?.on("error", () => undefined);
    started.stdout?.setEncoding("utf8");
    started.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\\n"); end !== -1; end = buffer.indexOf("\\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line.length > 0) onLine(line);
      }
      if (buffer.length > 16 * 1024 * 1024) {
        fail(new Error(server.serverName + " sent a message over its size limit."));
        stop();
      }
    });
  };
  process.once("exit", stop);
  const request = (method: string, params: unknown, signal?: AbortSignal) =>
    new Promise<JsonValue | undefined>((resolve, reject) => {
      if (failure !== undefined || child.current() === undefined)
        return reject(failure ?? new Error(server.serverName + " is not running."));
      const id = nextId++;
      const onAbort = () => {
        pending.delete(id);
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const settle =
        <A,>(finish: (value: A) => void) =>
        (value: A) => {
          signal?.removeEventListener("abort", onAbort);
          finish(value);
        };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      write({ jsonrpc: "2.0", id, method, params });
    });
  return {
    async connect(signal?: AbortSignal) {
      start();
      try {
        await request(
          "initialize",
          {
            protocolVersion: PROTOCOL,
            capabilities: {},
            clientInfo: { name: "scient-pi-mcp", version: "1.0.0" },
          },
          signal,
        );
        write({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
      } catch (error) {
        stop();
        throw error;
      }
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      return request("tools/call", { name, arguments: args }, signal);
    },
  };
}

// The server's keys stay with the server: its catalog, results and errors reach Pi masked, after
// the protocol has read them.
function maskedClient(client: ConnectorClient, secrets: ReadonlyArray<string>): ConnectorClient {
  const mask = settingsServerMasker(secrets);
  const guard = async <A,>(run: () => Promise<A>): Promise<A> => {
    try {
      return await run();
    } catch (error) {
      throw mask.error(error);
    }
  };
  return {
    connect: (signal) => guard(() => client.connect(signal)),
    listTools: (signal) => guard(async () => mask.tools(await client.listTools(signal))),
    callTool: (name, args, signal) =>
      guard(async () => mask.result(await client.callTool(name, args, signal))),
  };
}

function settingsServerSessions(
  servers: ReadonlyArray<SettingsServer>,
  taken: ReadonlyArray<ConnectorSession>,
): ConnectorSession[] {
  return servers
    .filter((server) => !taken.some((session) => session.serverName === server.serverName))
    .map((server) => ({
      serverName: server.serverName,
      client: maskedClient(
        server.type === "http"
          ? createMcpClient(server.url, undefined, server.headers)
          : createStdioMcpClient(server),
        server.secrets,
      ),
      catalog: [],
      started: undefined,
    }));
}
// SCIENT-FORK:END

/**
 * Model-facing name for a connector tool, valid for every model API:
 * ^[A-Za-z_][A-Za-z0-9_-]{0,63}$. A name that is too long or already taken
 * becomes a stable alias hashed from the exact server and tool names.
 */
function connectorToolName(
  serverName: string,
  toolName: string,
  isTaken: (name: string) => boolean,
): string | undefined {
  const sanitized = serverName + "__" + toolName.replace(/[^A-Za-z0-9_-]/g, "_");
  const base = /^[A-Za-z_]/.test(sanitized) ? sanitized : "_" + sanitized;
  if (base.length <= 64 && !isTaken(base)) return base;
  const hash = NodeCrypto.createHash("sha256").update(serverName + "\\u0000" + toolName).digest("hex").slice(0, 8);
  const alias = base.slice(0, 55) + "_" + hash;
  return isTaken(alias) ? undefined : alias;
}
// SCIENT-FORK:END

export default async function t3McpExtension(pi: ExtensionAPI) {
  // Runs even when MCP is disabled: native model input still includes system
  // instructions, tools and images that the conversation meter cannot count.
  (${piContextExtension.toString()})(pi);

  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and the app drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  // SCIENT-FORK:START: the single before_agent_start hook on each path below runs this check.
  const checkProjectTrust = (ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted" | "ui">) => {
    // SCIENT-FORK:END
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (ctx.isProjectTrusted() || process.argv.some((arg) => arg === "--no-approve" || arg === "-na")) return;
    ctx.ui.notify(
      \`Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for \${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Scient settings; to keep them off without this notice, add --no-approve.\`,
      "warning",
    );
    // SCIENT-FORK:START: Pi isolates a failure per hook, so the shared hook has to do it here:
    // a failed trust check must not cost the turn its system prompt or tool discovery.
  };
  const noticeUntrustedProject = (ctx: Parameters<typeof checkProjectTrust>[0]) => {
    try {
      checkProjectTrust(ctx);
    } catch {
      // The notice is advisory and the turn goes on without it.
    }
  };
  // SCIENT-FORK:END

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    if (!/\\p{Sc}/u.test(event.text)) return;
    const commands = pi.getCommands().filter((command) => command.source === "skill");
    const nativeSkill = /^\\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    for (const match of event.text.matchAll(PI_SKILL_MENTION_PATTERN)) {
      // Trim prose punctuation in one pass; a regex boundary here rescans long punctuation runs.
      const token = match[1] ?? "";
      let end = token.length;
      while (end > 0 && PI_SKILL_TRAILING_PUNCTUATION.has(token.charAt(end - 1))) end--;
      const name = token.slice(0, end);
      if (name === "" || seen.has(name) || PI_CURRENCY_NAME_PATTERN.test(name)) continue;
      const command = commands.find((candidate) => candidate.name === "skill:" + name);
      if (command === undefined) continue;
      seen.add(name);
      const path = command.sourceInfo.path;
      try {
        const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
        blocks.push(
          \`<skill name="\${name}" location="\${path}">\\nReferences are relative to \${NodePath.dirname(path)}.\\n\\n\${body}\\n</skill>\`,
        );
      } catch {
        ctx.ui.notify(\`Could not load skill \${name} from \${path}.\`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\\n\\n" + blocks.join("\\n\\n"),
      images: event.images,
    };
  });

  // Pi has no service tier setting, so Scient sets one through this command before each turn.
  // Only a tier the active model offers is sent; Standard sends none.
  let serviceTier: string | undefined;
  pi.registerCommand(SERVICE_TIER_COMMAND, {
    description: "Set the service tier Scient sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  // Off until T3 asks, so the status exists only while background compaction is on.
  let reportsCompactionPoint = false;
  const reportCompactionPoint = (model, ctx, cleared = false) => {
    if (!reportsCompactionPoint) return;
    const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
    const compaction = settings?.compaction ?? {};
    const key = model === undefined ? undefined : model.provider + "/" + model.id;
    const reserve = settings === undefined || key === undefined || compaction.enabled === false
      ? undefined
      : compaction.modelOverrides?.[key]?.reserveTokens ??
        compaction.reserveTokens ?? DEFAULT_COMPACTION_RESERVE_TOKENS;
    const tokens = reserve === undefined ? 0 : (model.contextWindow ?? 0) - reserve;
    ctx.ui.setStatus(
      COMPACTION_POINT_STATUS,
      tokens > 0 || cleared ? JSON.stringify({ model: key, tokens, cleared: cleared || undefined }) : undefined,
    );
  };
  pi.on("agent_start", (_event, ctx) => reportCompactionPoint(ctx.model, ctx));
  const invalidateCompaction = (model, ctx) => {
    const cleared = preparedCompaction !== undefined;
    preparedCompaction = undefined;
    reportCompactionPoint(model, ctx, cleared);
  };
  pi.on("model_select", (event, ctx) => invalidateCompaction(event.model, ctx));
  pi.on("session_shutdown", (event, ctx) => {
    // A reload replaces the extension but keeps the same session and model.
    if (event.reason === "reload") invalidateCompaction(undefined, ctx);
  });
  pi.registerCommand(COMPACTION_POINT_COMMAND, {
    description: "Report where Pi compacts, for Scient's background compaction",
    handler: async (args, ctx) => {
      reportsCompactionPoint = args.trim() !== "off";
      if (reportsCompactionPoint) reportCompactionPoint(ctx.model, ctx);
      else ctx.ui.setStatus(COMPACTION_POINT_STATUS, undefined);
    },
  });

  // A compaction T3 ran on a copy of this session while it worked. Pi keeps every entry from
  // firstKeptEntryId on, so it is used only while the copy's cut and last entry are still on the
  // branch. A later context edit can replace or remove a message the summary already covers.
  type PreparedCompaction = {
    sessionFile: string;
    model: string;
    leafId: string;
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    estimatedTokensAfter: number;
    usage?: unknown;
    details?: unknown;
  };
  let preparedCompaction: PreparedCompaction | undefined;
  pi.registerCommand(PREPARED_COMPACTION_COMMAND, {
    description: "Hand Pi a compaction Scient prepared on a copy of this session",
    handler: async (args) => {
      const encoded = args.trim();
      preparedCompaction = encoded
        ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))
        : undefined;
    },
  });
  pi.on("session_compact", () => {
    preparedCompaction = undefined;
  });
  pi.on("session_before_compact", (event, ctx) => {
    if (event.customInstructions) return;
    const prepared = preparedCompaction;
    if (prepared === undefined) return;
    if (ctx.model?.provider + "/" + ctx.model?.id !== prepared.model) return;
    if (ctx.sessionManager.getSessionFile() !== prepared.sessionFile) return;
    const entries = event.branchEntries;
    const leaf = entries.findIndex((entry) => entry.id === prepared.leafId);
    const kept = entries.findIndex((entry) => entry.id === prepared.firstKeptEntryId);
    if (leaf === -1 || kept === -1 || kept > leaf) return;
    if (entries.slice(leaf + 1).some((entry) =>
      entry.type === "compaction" || entry.type === "context_edit"
    )) return;
    // Everything since the cut stays, so skip a copy that would leave Pi over its compaction point.
    const after =
      prepared.estimatedTokensAfter +
      Math.max(0, event.preparation.tokensBefore - prepared.tokensBefore);
    const contextWindow = ctx.model?.contextWindow;
    const reserve = event.preparation.settings?.reserveTokens;
    if (!Number.isFinite(reserve) || reserve < 0) return;
    // Written so a missing or non-numeric value never counts as fitting.
    const point = (contextWindow ?? Number.NaN) - reserve;
    const room = event.reason === "threshold"
      ? Math.min(event.preparation.settings.keepRecentTokens ?? 0, point / 10)
      : 0;
    if (!(after < point - room)) return;
    return {
      compaction: {
        summary: prepared.summary,
        firstKeptEntryId: prepared.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        usage: prepared.usage,
        details: prepared.details,
      },
    };
  });

  // An image whose declared type disagrees with its bytes makes Anthropic reject the request, and it
  // stays in history. Relabel every image from its bytes before each model call, including older ones.
  const imageMimeType = (data: string): string | undefined => {
    const bytes = Buffer.from(data.slice(0, 16), "base64");
    const startsWith = (signature: readonly number[], offset = 0) =>
      signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
    if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
      return "image/gif";
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    return undefined;
  };
  pi.on("context", (event) => {
    let changed = false;
    const messages = event.messages.map((message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return message;
      let relabelled = false;
      const next = content.map((block) => {
        if (block?.type !== "image" || typeof block.data !== "string") return block;
        const mimeType = imageMimeType(block.data);
        if (mimeType === undefined || mimeType === block.mimeType) return block;
        relabelled = true;
        return { ...block, mimeType };
      });
      if (!relabelled) return message;
      changed = true;
      return { ...message, content: next };
    });
    if (changed) return { messages };
  });

  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
    // previous response's usage even when a fork's instructions/tools differ,
    // then reserves almost all remaining context for output. OpenRouter can
    // reject even a short conversation. Remove this cap when Pi accounts for
    // the current request prefix reliably (api/simple-options + utils/estimate).
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const tiers = (ctx.model as { serviceTiers?: unknown } | undefined)?.serviceTiers;
    const advertised =
      serviceTier !== undefined &&
      Array.isArray(tiers) &&
      tiers.some((tier) => tier?.id === serviceTier);
    // Anthropic's fast mode is the \`speed\` field; its \`service_tier\` means Priority Tier.
    if (serviceTier === "fast" && ctx.model?.api === "anthropic-messages") {
      if (advertised || (tiers == null && ANTHROPIC_FAST_MODE_MODELS.has(ctx.model.id))) {
        replacement.speed = "fast";
        changed = true;
      }
    } else if (advertised) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. Scient's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi.getAllTools().some((tool) => tool.name === "tool_search" && BUILTIN_TOOL_SEARCH_PATHS.has(tool.sourceInfo?.path ?? ""));
  const isBuiltinTool = (name: string) =>
    (pi.getAllTools?.() ?? []).some((tool) => tool.name === name && tool.sourceInfo?.source === "builtin" &&
      (tool.sourceInfo.path === "builtin:" + name || tool.sourceInfo.path === "<builtin:" + name + ">"));

  const readOnlyMcpTools = new Set<string>();
  // SCIENT-FORK:START: Scient Extensions: model tool name -> "server/tool" for Scient connector tools.
  const connectorToolOwners = new Map<string, string>();
  // SCIENT-FORK:END
  const isReadOnlyMcpTool = (name: string) => {
    const extensionPath = env(EXTENSION_PATH_ENV);
    if (extensionPath === undefined || !readOnlyMcpTools.has(name) || typeof pi.getAllTools !== "function") return false;
    // SCIENT-FORK:START: Scient Extensions: connector tools never inherit Scient's read-only approvals.
    if (connectorToolOwners.has(name)) return false;
    // SCIENT-FORK:END
    // A user extension may own the same name. Only our registered HTTP bridge
    // may inherit the canonical T3 server's read-only annotation.
    return pi.getAllTools().some((tool) => tool.name === name &&
      typeof tool.sourceInfo?.path === "string" &&
      NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath));
  };

  pi.on("tool_call", async (event, ctx) => {
    const mode = runtimeMode();
    if (mode === "full-access") return;
    const { toolName, input } = event;
    if (toolName === "tool_search" && hasBuiltinToolSearch()) return;
    if (READ_ONLY_TOOLS.has(toolName) && isBuiltinTool(toolName)) return;
    if (isReadOnlyMcpTool(toolName)) return;
    if (
      mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(toolName) &&
      isBuiltinTool(toolName) && await isWorkspaceEdit(toolName, input, ctx.cwd)
    ) return;
    if (!ctx.hasUI) return { block: true, reason: "Scient permission confirmation is unavailable." };
    const approved = await ctx.ui.confirm(
      \`Allow \${event.toolName}?\`,
      toolInputSummary(event.input),
      { signal: ctx.signal },
    );
    if (!approved) {
      return { block: true, reason: \`\${event.toolName} was declined in Scient.\` };
    }
  });

  const endpoint = env(URL_ENV);
  const token = env(TOKEN_ENV);
  const awareness = env(RUNTIME_GUIDANCE_ENV) ?? "";
  delete process.env[RUNTIME_GUIDANCE_ENV];
  let toolNameMap: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(env(TOOL_NAME_MAP_ENV) ?? "{}");
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
      toolNameMap = parsed as Record<string, string>;
  } catch {
    toolNameMap = {};
  }
  delete process.env[TOOL_NAME_MAP_ENV];
  // SCIENT-FORK:START: read even without Scient's endpoint, so the keys never stay on disk.
  const settingsServers = settingsServersFromBootstrap();
  // SCIENT-FORK:END
  const modelToolName = (canonicalName: string) => toolNameMap[canonicalName] ?? canonicalName;
  // SCIENT-FORK:START: Pi's search covers only tools not loaded yet; say so wherever it is offered.
  const toolSearchNote = () =>
    hasBuiltinToolSearch()
      ? "tool_search finds only tools that are not loaded yet. Tools already in your tool list, such as bash, read, edit and write, are callable directly; an empty search does not mean a capability is missing."
      : "";
  // The pull request linking rules name bridge tools, so they ride with the orchestration copy.
  const runtimeSystemPrompt = (systemPrompt: string) =>
    [
      systemPrompt,
      awareness,
      toolSearchNote(),
      // Without Pi's subagent tool, delegate_task is the only way to start a child.
      endpoint && token
        ? pi.getActiveTools().includes("subagent") ? ORCHESTRATION_INSTRUCTIONS : DELEGATE_ONLY_INSTRUCTIONS
        : "",
      endpoint && token ? PULL_REQUEST_LINKING_INSTRUCTIONS : "",
      // Host awareness carries the browser text.
      endpoint && token && !awareness && env(BROWSER_TOOLS_ENV) === "1" ? BROWSER_INSTRUCTIONS : "",
    ]
      .filter(Boolean)
      .join("\\n\\n");
  // SCIENT-FORK:END
  if (endpoint === undefined || token === undefined) {
    // SCIENT-FORK:START: runtime guidance without MCP; this path's single before_agent_start hook.
    pi.on("before_agent_start", (event, ctx) => {
      noticeUntrustedProject(ctx);
      return { systemPrompt: runtimeSystemPrompt(event.systemPrompt) };
    });
    // SCIENT-FORK:END
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify(
        "Scient MCP unavailable: the MCP endpoint or access token is missing.",
        "warning",
      );
    });
    return;
  }

  // Tool exposure arrived with registerMcpServer in Pi 0.99. Keep the HTTP
  // bridge as the credential owner: mcp.json overrides native registrations.
  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  const directTools = new Set(["orchestrator_capabilities", "delegate_task", "task_status"]);
  let deferOptionalTools = supportsExposure;
  let catalog: ReadonlyArray<McpTool> = [];

  const client = createMcpClient(endpoint, token);
  const registeredToolNames = new Set<string>();
  // Pi obtains the native error flag from this hook, not execute's return value.
  pi.on("tool_result", (event) => {
    if (!registeredToolNames.has(event.toolName)) return;
    const details = event.details;
    if (typeof details === "object" && details !== null &&
        "isError" in details && details.isError === true) return { isError: true };
  });
  let started: Promise<void> | undefined;
  // SCIENT-FORK:START: Scient Extensions: each Scient connector is its own MCP client on the same credential.
  // Its tools are "<server>__<tool>" (or a hashed alias), always deferrable, and
  // always confirmed like any non-Scient tool. A failing connector never blocks the others.
  const connectors = connectorSessionsFromEnv(token);
  // Settings servers join the connectors' registration, naming and retries.
  connectors.push(...settingsServerSessions(settingsServers, connectors));
  // "server/tool" -> model tool name, stable across re-registration.
  const connectorToolNames = new Map<string, string>();

  // Connectors in delivered order and tools in listed order keep names
  // deterministic. Calls always use the server's own tool name.
  const registerConnectorTools = () => {
    const scientToolNames = new Set([
      ...Object.values(toolNameMap),
      ...catalog.map((scientTool) => modelToolName(scientTool.name)),
    ]);
    for (const connector of connectors) {
      for (const tool of connector.catalog) {
        if (typeof tool?.name !== "string" || tool.name.length === 0) continue;
        const owner = connector.serverName + "/" + tool.name;
        let name = connectorToolNames.get(owner);
        if (name !== undefined && scientToolNames.has(name)) {
          connectorToolNames.delete(owner);
          connectorToolOwners.delete(name);
          name = undefined;
        }
        if (name === undefined) {
          name = connectorToolName(
            connector.serverName,
            tool.name,
            (candidate) => scientToolNames.has(candidate) || connectorToolOwners.has(candidate),
          );
          if (name === undefined) continue;
        }
        const modelName = name;
        try {
          pi.registerTool({
            name: modelName,
            label: modelName,
            description: tool.description ?? modelName,
            parameters: jsonSchemaToTypebox(tool.inputSchema),
            ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
            ...(supportsExposure ? { exposure: deferOptionalTools ? "deferred" : "direct" } : {}),
            async execute(_toolCallId, params, signal) {
              const result = await connector.client.callTool(
                tool.name,
                (params ?? {}) as Record<string, unknown>,
                signal,
              );
              const content = mcpModelContent(result);
              if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
                content.push({ type: "text", text: "MCP tool " + owner + " returned an error" });
              }
              return {
                content,
                structuredContent: mcpScriptResult(result),
                details: { server: connector.serverName, tool: tool.name, isError: isMcpToolError(result) },
                ...(isMcpToolError(result) ? { isError: true } : {}),
              };
            },
          });
        } catch {
          continue;
        }
        connectorToolNames.set(owner, modelName);
        connectorToolOwners.set(modelName, owner);
        registeredToolNames.add(modelName);
      }
    }
  };

  const ensureConnector = (connector: ConnectorSession) => {
    if (connector.started !== undefined) return connector.started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await connector.client.connect(signal);
      const tools: unknown = await connector.client.listTools(signal);
      connector.catalog = Array.isArray(tools) ? tools : [];
    })();
    connector.started = attempt;
    void attempt.catch(() => {
      if (connector.started === attempt) connector.started = undefined;
    });
    return attempt;
  };
  // SCIENT-FORK:END

  const registerTools = () => {
    // The host supplies its canonical Scient projection; the MCP call itself
    // always uses the canonical catalog name from the bridge.
    readOnlyMcpTools.clear();
    for (const tool of catalog) {
      const name = modelToolName(tool.name);
      if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(name);
      const exposure = deferOptionalTools && !directTools.has(tool.name) ? "deferred" : "direct";
      registeredToolNames.add(name);
      pi.registerTool({
        name,
        label: name,
        description: tool.description ?? name,
        parameters: jsonSchemaToTypebox(tool.inputSchema),
        ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
        ...(supportsExposure ? { exposure } : {}),
        async execute(_toolCallId, params, signal) {
          const result = await client.callTool(
            tool.name,
            (params ?? {}) as Record<string, unknown>,
            signal,
          );
          const content = mcpModelContent(result);
          if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
            content.push({ type: "text", text: "MCP tool scient/" + name + " returned an error" });
          }
          return {
            content,
            structuredContent: mcpScriptResult(result),
            details: { server: "scient", tool: tool.name, isError: isMcpToolError(result) },
            ...(isMcpToolError(result) ? { isError: true } : {}),
          };
        },
      });
    }
  };

  const migrateLegacyToolLoadout = () => {
    if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
    const available = new Set(catalog.map((tool) => modelToolName(tool.name)));
    const legacyPrefixes = ["mcp__t3-code__", "mcp__t3_code__"];
    const active = pi.getActiveTools();
    const migrated = [...new Set(active.flatMap((name) => {
      const prefix = legacyPrefixes.find((candidate) => name.startsWith(candidate));
      if (prefix === undefined) return [name];
      const canonical = name.slice(prefix.length);
      const projected = modelToolName(canonical);
      return available.has(projected) ? [projected] : [];
    }))];
    if (migrated.length !== active.length || migrated.some((name, index) => name !== active[index]))
      pi.setActiveTools(migrated);
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      catalog = await client.listTools(signal);
      registerTools();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns canonical tool names even when
  // mcp.json configures it; retry a failed connection at session_start.
  await ensureStarted().catch(() => undefined);
  // SCIENT-FORK:START: Scient Extensions: connectors register after Scient so its tool names always win,
  // and only once all have settled so their names never depend on response order.
  await Promise.all(connectors.map((connector) => ensureConnector(connector).catch(() => undefined)));
  registerConnectorTools();
  // SCIENT-FORK:END

  const reconcileDiscovery = (ctx?: Pick<ExtensionContext, "model">) => {
    if (!supportsExposure) return;
    // A disabled or replaced search builtin cannot discover deferred tools.
    const hasToolSearch = hasBuiltinToolSearch();
    const exposureChanged = deferOptionalTools !== hasToolSearch;
    deferOptionalTools = hasToolSearch;
    if (exposureChanged) registerTools();
    // SCIENT-FORK:START: Scient Extensions: connector tools follow the same exposure.
    if (exposureChanged) registerConnectorTools();
    // SCIENT-FORK:END
    // Completion gateways can silently drop calls to undeclared tools named
    // in history or guidance. Eagerly load bridge schemas, including after tree
    // restores, while retaining deferred exposure for Pi's allowlist rules.
    // Pi still applies --tools/--exclude-tools to this active loadout.
    const eagerSchemas = ctx?.model?.api === "openai-completions";
    const required = [
      ...(hasToolSearch ? ["tool_search"] : []),
      ...(eagerSchemas ? catalog.map((tool) => modelToolName(tool.name)) : []),
      // SCIENT-FORK: Scient Extensions declares the projected connector names.
      ...(eagerSchemas ? connectorToolOwners.keys() : []),
    ];
    const current = pi.getActiveTools();
    const missing = required.filter((name) => !current.includes(name));
    if (missing.length > 0) pi.setActiveTools([...current, ...missing]);

  };

  // Tree navigation restores its saved loadout after session_start.
  pi.on("session_tree", (_event, ctx) => {
    reconcileDiscovery(ctx);
    migrateLegacyToolLoadout();
  });
  pi.on("model_select", (_event, ctx) => reconcileDiscovery(ctx));
  pi.on("session_start", async (_event, ctx) => {
    // Scient selects the thread's model over RPC after session_start. Eager tools
    // loaded for Pi's default model would stay active after that switch.
    reconcileDiscovery();
    try {
      await ensureStarted();
      migrateLegacyToolLoadout();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`Scient MCP unavailable: \${message}\`, "warning");
    }
    // SCIENT-FORK:START: Scient Extensions: retry failed connectors; report the server name only. Re-register
    // afterwards so newly loaded connectors and Scient tools resolve names in order.
    await Promise.all(
      connectors.map(async (connector) => {
        try {
          await ensureConnector(connector);
        } catch {
          ctx.ui.notify("Scient connector " + connector.serverName + " unavailable.", "warning");
        }
      }),
    );
    registerConnectorTools();
    // SCIENT-FORK:END
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  pi.on("before_agent_start", (event, ctx) => {
    // SCIENT-FORK:START: the trust notice shares this path's single before_agent_start hook.
    noticeUntrustedProject(ctx);
    // SCIENT-FORK:END
    reconcileDiscovery(ctx);
    const sections = event.systemPromptOptions?.sections;
    if (sections && typeof sections === "object" && event.systemPromptOptions?.forceSystemPrompt === undefined) {
      // A full prompt override bypasses Pi's later section rendering.
      // SCIENT-FORK:START: section rendering retains the host's runtime awareness.
      sections.t3_code_orchestration = runtimeSystemPrompt("");
      // SCIENT-FORK:END
      return undefined;
    }
    return { systemPrompt: runtimeSystemPrompt(event.systemPrompt) };
  });
}
`;
  // SCIENT-FORK:START — close the host-selectable source factory outside the generated extension.
};
// SCIENT-FORK:END

// SCIENT-FORK:START — the package's public source retains its generic default.
export const PI_T3_MCP_EXTENSION_SOURCE = makePiMcpExtensionSource();
// SCIENT-FORK:END
