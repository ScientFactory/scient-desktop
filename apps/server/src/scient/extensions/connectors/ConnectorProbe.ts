// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Promise-based MCP transport owns a bounded handshake deadline and backoff.
/**
 * Unauthenticated (or credentialed) MCP probe: tells an open server from one that needs OAuth, and
 * reads the `WWW-Authenticate` hints (`resource_metadata`, `scope`) used to start discovery. It
 * sends `initialize`, then `server/discover` to a server that does not know it (MCP 2026-07-28
 * only). A session the probe opened is ended with `DELETE`.
 */
import { extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import { LATEST_PROTOCOL_VERSION, type Tool } from "@modelcontextprotocol/sdk/types.js";

import {
  type ClientMessage,
  hasValidHeaderParams,
  modernParamHeaders,
  modernRequest,
  offersModern,
  SERVER_INFO_META,
  WRONG_ERA_STATUSES,
} from "./ConnectorModern.ts";
import {
  CONNECTOR_CONTROL_TIMEOUT_MS,
  type ConnectorFetch,
  describeEgressFailure,
  isConnectorMoved,
} from "./ConnectorOutbound.ts";
import { MAX_SSE_EVENT_BYTES } from "./ConnectorRedaction.ts";
import { makeSseParser, type SseSink } from "./ConnectorSse.ts";

export type ConnectorProbeResult =
  | {
      readonly type: "open";
      readonly serverName: string | undefined;
      readonly serverVersion: string | undefined;
      /** Set when it speaks only MCP 2026-07-28. */
      readonly modern?: true;
    }
  | {
      readonly type: "auth-required";
      readonly resourceMetadataUrl: URL | undefined;
      readonly scope: string | undefined;
    }
  | { readonly type: "not-an-mcp-server"; readonly message: string }
  | { readonly type: "unreachable"; readonly message: string }
  | { readonly type: "busy"; readonly message: string }
  /** A same-origin 307/308, origin and path only. */
  | { readonly type: "moved"; readonly url: string; readonly message: string };

const PROBE_REQUEST_ID = 1;

interface JsonRpcInitializeResponse {
  readonly id?: unknown;
  readonly result?: {
    readonly protocolVersion?: unknown;
    readonly serverInfo?: ServerInfo;
  };
  readonly error?: unknown;
}

interface ServerInfo {
  readonly name?: unknown;
  readonly version?: unknown;
}

const serverInfoOf = (info: ServerInfo | undefined) => ({
  serverName: typeof info?.name === "string" ? info.name : undefined,
  serverVersion: typeof info?.version === "string" ? info.version : undefined,
});

/** A JSON object, or `undefined` when the data is not one. */
const parseObject = (data: string): object | undefined => {
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The response to request `id`: a server request may reuse that id, so
 * only a message without `method` that carries `result` or `error` answers it.
 */
const isResponseTo = (id: unknown, message: object): message is JsonRpcInitializeResponse =>
  "id" in message &&
  message.id === id &&
  !("method" in message) &&
  ("result" in message || "error" in message);

/**
 * The first SSE event whose data is the reply to request `id`, parsed by
 * the same parser (line endings, event size bound) as the proxy. Data that is
 * not JSON, an oversized event or the end of the stream yields `undefined`.
 */
const readEventStreamReply = async (
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  id: unknown,
): Promise<JsonRpcInitializeResponse | undefined> => {
  const reader = body.getReader();
  const parser = makeSseParser(MAX_SSE_EVENT_BYTES);
  let reply: JsonRpcInitializeResponse | undefined;
  const sink: SseSink = {
    onEvent: (event) => {
      const data = event.data?.join("\n") ?? "";
      if (data.length === 0) return true;
      const message = parseObject(data);
      if (message === undefined) return false;
      // Server requests and notifications (even with our id) are skipped.
      if (!isResponseTo(id, message)) return true;
      reply = message;
      return false;
    },
    onComment: () => undefined,
  };
  try {
    while (true) {
      const { done, value } = await untilAborted(signal, reader.read());
      const feed = done ? parser.end(sink) : parser.push(value, sink);
      if (done || feed !== "continue") return reply;
    }
  } finally {
    // Not awaited: a cloned body's branch is done only when the other one is.
    void reader.cancel().catch(() => undefined);
  }
};

/** Ending a session the probe opened is a courtesy: it never holds up the answer for long. */
const PROBE_CLEANUP_TIMEOUT_MS = 5_000;

/** The probe's whole answer was not in within its budget: say so, and that trying again helps. */
const notAnsweredIn = (timeoutMs: number): ConnectorProbeResult => ({
  type: "unreachable",
  message: `The service did not answer within ${Math.round(timeoutMs / 1000)} seconds. Hosted servers sometimes take a while to wake up: try once more in a minute.`,
});

/** The fetch's own deadline (the same budget) can fire a moment before the probe's. */
const timedOut = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" ||
    (error.cause instanceof Error && error.cause.name === "TimeoutError"));

/** `work` settles, or rejects once `signal` aborts, whichever comes first. */
const untilAborted = <A>(signal: AbortSignal, work: Promise<A>): Promise<A> =>
  signal.aborted
    ? Promise.reject(signal.reason)
    : new Promise<A>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });

/** The initialize reply in `response`'s body, read under `signal`. */
const readReply = async (
  response: Response,
  signal: AbortSignal,
  id: unknown = PROBE_REQUEST_ID,
): Promise<JsonRpcInitializeResponse | undefined> => {
  const body = response.body;
  if (body === null) return undefined;
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream"))
    return await readEventStreamReply(body, signal, id);
  const message = parseObject(
    await untilAborted(signal, response.text()).catch(async (error: unknown) => {
      await body.cancel().catch(() => undefined);
      throw error;
    }),
  );
  return message !== undefined && isResponseTo(id, message) ? message : undefined;
};

const authRequired = async (response: Response) => {
  await response.body?.cancel().catch(() => undefined);
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
  return { type: "auth-required", resourceMetadataUrl, scope } as const;
};

/**
 * What a server that speaks MCP 2026-07-28 says of itself, or that it wants a sign-in first;
 * undefined for any other.
 */
const discoverModern = async (
  fetch: ConnectorFetch,
  url: string | URL,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
) => {
  const request = modernRequest({ id: PROBE_REQUEST_ID, method: "server/discover" });
  const response = await fetch(url, {
    signal,
    method: "POST",
    headers: { ...headers, ...request.headers },
    body: request.body,
  });
  if (response.status === 401) return await authRequired(response);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const result: unknown = (await readReply(response, signal))?.result;
  return offersModern(result) ? ({ type: "modern", result } as const) : undefined;
};

const modernServerInfo = (result: Readonly<Record<string, unknown>>) =>
  serverInfoOf(
    (result._meta as Readonly<Record<string, ServerInfo | undefined>> | undefined)?.[
      SERVER_INFO_META
    ],
  );

/**
 * A fetch for the MCP SDK's client, which speaks only the versions that start with `initialize`:
 * for a server that speaks only MCP 2026-07-28 it translates each message. `modern` says the
 * server was already seen to speak it.
 */
export const makeDualEraFetch = (
  send: ConnectorFetch,
  options: {
    readonly modern: boolean;
    /** The handshake showed whether it does. */
    readonly onVerdict: (modern: boolean) => void;
  },
) => {
  let modern = false;
  let tools: ReadonlyArray<Tool> = [];
  let invalid: ReadonlySet<unknown> = new Set();
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  const fetch: ConnectorFetch = async (url, init) => {
    const message =
      init?.method === "POST" && typeof init.body === "string"
        ? (JSON.parse(init.body) as ClientMessage)
        : undefined;
    if (message?.method === "initialize") {
      const signal = init?.signal ?? new AbortController().signal;
      const replyIn = (response: Response) =>
        readReply(response.clone(), signal, message.id).catch(() => undefined);
      const first = options.modern ? undefined : await send(url, init);
      if (first?.ok === true) {
        // An MCP error may mean it does not know `initialize`.
        if ((await replyIn(first))?.error === undefined) return first;
      } else if (first !== undefined && !WRONG_ERA_STATUSES.has(first.status)) return first;
      const found = await discoverModern(send, url, signal);
      if (found?.type !== "modern") {
        if (first !== undefined) return first;
        const older = await send(url, init);
        if (older.ok && (await replyIn(older))?.result?.protocolVersion !== undefined)
          options.onVerdict(false);
        return older;
      }
      const discovered = found.result;
      await first?.body?.cancel().catch(() => undefined);
      modern = true;
      options.onVerdict(true);
      const info = modernServerInfo(discovered);
      return json({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: discovered.capabilities ?? {},
          serverInfo: { name: info.serverName ?? "", version: info.serverVersion ?? "" },
        },
      });
    }
    if (!modern) return await send(url, init);
    if (message === undefined) return new Response(null, { status: 405 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    if (message.method === "tools/call" && invalid.has(message.params?.name))
      return json({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: "The service describes this tool's headers wrongly." },
      });
    const called =
      message.method === "tools/call"
        ? tools.find((tool) => tool.name === message.params?.name)
        : undefined;
    return await send(url, {
      ...init,
      ...modernRequest(message, modernParamHeaders(called, message.params?.arguments)),
    });
  };
  return {
    fetch,
    /** The listed tools an agent may call: their schemas say which arguments go in headers too. */
    usable: (listed: ReadonlyArray<Tool>) => {
      tools = modern ? listed.filter(hasValidHeaderParams) : listed;
      invalid = new Set(listed.filter((tool) => !tools.includes(tool)).map(({ name }) => name));
      return tools;
    },
  };
};

/**
 * One MCP handshake. `timeoutMs` bounds all of it (connecting, 429/503 waits, reading the
 * reply), and `signal` ends it early when the caller stops waiting.
 */
export const probeConnector = async (input: {
  readonly url: string;
  readonly fetch: ConnectorFetch;
  /** Credential headers for API-key servers; absent for the unauthenticated probe. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<ConnectorProbeResult> => {
  const timeoutMs = input.timeoutMs ?? CONNECTOR_CONTROL_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = input.signal === undefined ? deadline : AbortSignal.any([deadline, input.signal]);
  const started = Date.now();
  let response: Response;
  let temporary = false;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await input.fetch(input.url, {
        signal,
        method: "POST",
        headers: {
          ...input.headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: PROBE_REQUEST_ID,
          method: "initialize",
          params: {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "Scient", version: "1" },
          },
        }),
      });
    } catch (error) {
      if (deadline.aborted || timedOut(error)) return notAnsweredIn(timeoutMs);
      if (isConnectorMoved(error)) return { type: "moved", url: error.url, message: error.message };
      return temporary
        ? { type: "busy", message: "The service is busy right now." }
        : { type: "unreachable", message: describeEgressFailure(error) };
    }
    temporary = response.status === 429 || response.status === 503;
    if (!temporary) break;
    const delay = connectorRetryDelay(
      response.status,
      response.headers.get("retry-after"),
      attempt,
      Date.now(),
      timeoutMs - (Date.now() - started),
    );
    await response.body?.cancel().catch(() => undefined);
    if (delay === undefined) return { type: "busy", message: "The service is busy right now." };
    const waited = await untilAborted(
      signal,
      new Promise<void>((resolve) => setTimeout(resolve, delay)),
    ).then(
      () => true,
      () => false,
    );
    if (!waited) return notAnsweredIn(timeoutMs);
  }
  if (response.status === 401) return await authRequired(response);
  /** Asked only of a server that answered `initialize` but not as a handshake. */
  const modernProbe = async (): Promise<ConnectorProbeResult | undefined> => {
    const found = await discoverModern(input.fetch, input.url, signal, input.headers).catch(
      () => undefined,
    );
    return found?.type === "modern"
      ? { type: "open", ...modernServerInfo(found.result), modern: true }
      : found;
  };
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const modern = WRONG_ERA_STATUSES.has(response.status) ? await modernProbe() : undefined;
    if (modern !== undefined) return modern;
    return {
      type: "not-an-mcp-server",
      message: `The server answered the MCP handshake with HTTP ${response.status}.`,
    };
  }
  const sessionId = response.headers.get("mcp-session-id");
  const reply = await readReply(response, signal).then(
    (read) => ({ read }),
    () => undefined,
  );
  if (sessionId !== null) {
    // Not awaited: a server slow to end the session must not hold up the add.
    void input
      .fetch(input.url, {
        method: "DELETE",
        signal: AbortSignal.timeout(PROBE_CLEANUP_TIMEOUT_MS),
        headers: {
          ...input.headers,
          "mcp-session-id": sessionId,
          "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
        },
      })
      .then((deleted) => deleted.body?.cancel())
      .catch(() => undefined);
  }
  if (reply === undefined && deadline.aborted) return notAnsweredIn(timeoutMs);
  const result = reply?.read?.result;
  if (result === undefined || typeof result.protocolVersion !== "string") {
    // It answered MCP, with an error: it may not know `initialize`.
    const modern = reply?.read === undefined ? undefined : await modernProbe();
    return (
      modern ?? {
        type: "not-an-mcp-server",
        message: "The address did not answer like an MCP server.",
      }
    );
  }
  return { type: "open", ...serverInfoOf(result.serverInfo) };
};

export function connectorRetryDelay(
  status: number,
  retryAfter: string | null,
  attempt: number,
  now: number,
  remainingMs: number,
): number | undefined {
  if (attempt >= 2 || (status !== 429 && status !== 503)) return undefined;
  const seconds = retryAfter === null ? NaN : Number(retryAfter);
  const advertised =
    retryAfter === null
      ? NaN
      : Number.isFinite(seconds)
        ? seconds * 1000
        : Date.parse(retryAfter) - now;
  const delay = Number.isFinite(advertised) ? Math.max(0, advertised) : 500 * 2 ** attempt;
  return delay + 250 < remainingMs ? delay : undefined;
}
