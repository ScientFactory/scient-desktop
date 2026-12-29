/**
 * Local MCP programs served to the connector proxy as Streamable HTTP. A stdio program serves one
 * client. The agent session owns its handshake across process restarts. Responses go to their
 * POST; other messages to the oldest open POST, else the GET stream, else a bounded backlog.
 */
import { DuplexProcessId, type DuplexProcessHandle } from "@scientfactory/execution";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { DuplexProcess } from "../../execution/LocalDuplexProcess.ts";
import {
  makeLocalCatalogs,
  toolsDigest,
  toolsOnly,
  type CatalogEntry,
} from "./LocalConnectorCatalogs.ts";
import { MAX_BINDINGS } from "./ConnectorSessionBindings.ts";
import { HANDSHAKE_VERSIONS } from "./ConnectorDiscovery.ts";
import { type CredentialSet, redactText } from "./ConnectorRedaction.ts";
import type { LocalLaunchError, ResolvedLocalLaunch } from "./LocalConnectorLaunch.ts";

const LOCAL_SESSION_IDLE_MS = 30 * 60_000;
const MAX_LOCAL_PROCESSES_PER_CONNECTOR = 8;
const MAX_LOCAL_PROCESSES = 32;
const MAX_BACKLOG = 100;
/** Same bound as a proxied upstream response. */
const MAX_LINE_CHARS = 32 * 1024 * 1024;
const STDERR_TAIL_CHARS = 4_096;
const STOPPED_CODE = -32001;
/** What a connector's tool error starts with when the site ended its session. */
const SIGN_IN_EXPIRED_MARKER = "SCIENT_SIGN_IN_EXPIRED";
/**
 * Launch preparation and the handshake each finish within this. A first `npx` or `uvx` start
 * downloads its packages before it can answer, and preparation can sign in to a website.
 */
const STARTUP_MS = 5 * 60_000;
/** A program that ran a moment ago answers again within this after a new sign-in. */
const RESTART_HANDSHAKE_MS = 30_000;
/** Other calls running when a new sign-in is ready may finish within this before the swap. */
const IN_FLIGHT_GRACE_MS = 30_000;

/**
 * Agents (by the `clientInfo.name` they send, with the first version that does it, if any) that
 * list their tools again mid-session on `notifications/tools/list_changed` and use them on their
 * next model step. Checked 2026-12-08: Claude Code 2.1.339 and OpenCode 2.4.5 do; Codex 0.174.0
 * does with its `mcp_tool_list_changed` feature, which Scient turns on for its Codex threads.
 */
const LATE_TOOLS_CLIENTS: Readonly<Record<string, string | null>> = {
  "claude-code": null,
  opencode: null,
  "codex-mcp-client": "0.174.0",
};
/**
 * How long such an agent's discovery waits on the program before Scient answers for it, counted
 * from the agent's request. Launch preparation has its own deadline.
 */
const DISCOVERY_ANSWER_MS = 4_000;

export interface LocalConnectorIdentity {
  readonly connectorId: string;
  readonly displayName: string;
  readonly projectId?: string | undefined;
  readonly providerInstanceId?: string | undefined;
  /** The Scient provider session whose agent opened it; none for Scient's own checks. */
  readonly providerSessionId?: string | undefined;
  readonly test?: boolean;
}

export interface LocalExchange {
  readonly method: "GET" | "POST" | "DELETE";
  /** The id this host issued at `initialize`; the proxy maps the agent's own id onto it. */
  readonly sessionId: string | undefined;
  readonly body: Uint8Array | undefined;
  readonly signal: AbortSignal;
}

export interface LocalStart {
  readonly launch: ResolvedLocalLaunch;
  readonly catalogInputs?: readonly unknown[];
  readonly startWithEveryChat?: boolean;
  readonly keysCurrent?: Effect.Effect<boolean>;
  /** Only the temporary setup stub shown during a manual sign-in. */
  readonly waitingForSignIn?: boolean;
  /** Scient's setup answerer runs instead of the program, so it holds nothing worth missing. */
  readonly setupAnswerer?: boolean;
  /** Its keys and session cookies, hidden from its error output before Scient shows it. */
  readonly credentials: CredentialSet;
  /** Which sign-in the program's session files came from, for a connector that signs in. */
  readonly signInGeneration?: number;
  /** Everything it holds now, tokens minted since it started included, read at each redaction. */
  readonly liveCredentials?: () => CredentialSet;
}

/**
 * A connector that signs in to a website. When a tool says the site ended its session, the host
 * holds that answer, has Scient sign in again, swaps in a fresh process inside the same agent
 * session and sends the call once more.
 */
export interface LocalSignInHandler {
  /** Who a scheduled run is set to be. A program started for another never serves this one. */
  readonly runsAs?: string | undefined;
  readonly expired: (
    generation: number | undefined,
  ) => Effect.Effect<
    { readonly retry: true } | { readonly retry: false; readonly message: string }
  >;
  /** What the agent reads when the call still finds the session ended after a new sign-in. */
  readonly stillExpired: Effect.Effect<string>;
  /**
   * A request the program sent Scient itself (`scient/…`), such as a read Scient makes with the
   * session. Its answer goes back to the program alone; the agent never sees either.
   */
  readonly hostRequest?: (
    method: string,
    params: unknown,
  ) => Effect.Effect<unknown, { readonly message: string }>;
}

export type LocalConnectorEvent =
  | { readonly type: "tools-changed"; readonly connectorId: string }
  | { readonly type: "started"; readonly connectorId: string }
  /** The program answered its first request. */
  | { readonly type: "ready"; readonly connectorId: string }
  | { readonly type: "failed"; readonly connectorId: string; readonly message: string }
  | { readonly type: "stopped"; readonly connectorId: string }
  /** Error output, with the program's keys already hidden. */
  | { readonly type: "stderr"; readonly connectorId: string; readonly text: string };

interface Channel {
  readonly write: (message: string) => void;
  readonly close: () => void;
}

interface PostChannel extends Channel {
  /** Request ids still owed a response, by their JSON spelling. */
  readonly pending: Map<string, unknown>;
  /** Request ids this host answered in the program's place, by their JSON spelling. */
  readonly byHost: Set<string>;
}

type StartFailure = { readonly message: string };

/** A remembered list only serves discovery before the first real start. */
interface AgentSession {
  readonly id: string;
  readonly identity: LocalConnectorIdentity;
  readonly initialize: JsonMessage;
  readonly lateTools: boolean;
  initializedNote?: JsonMessage;
  get: Channel | undefined;
  opening: Deferred.Deferred<Session | undefined, StartFailure> | undefined;
  discovery?: { entry: CatalogEntry; keysCurrent: LocalStart["keysCurrent"] };
  listDigest?: string;
  /** The remembered answer to its `initialize`, given even if it was forgotten meanwhile. */
  savedHandshake?: JsonMessage;
  changed?: boolean;
  notice?: string;
}

/** State owned by a live stdio connection. */
interface Session {
  readonly agent: AgentSession;
  readonly id: string;
  readonly identity: LocalConnectorIdentity;
  /** The current process's scope; a replacement process gets its own. */
  scope: Scope.Closeable;
  process: DuplexProcessHandle;
  keysCurrent: LocalStart["keysCurrent"];
  credentials: CredentialSet;
  live: (() => CredentialSet) | undefined;
  entry: CatalogEntry | undefined;
  handshake?: JsonMessage;
  /** Its answers are not remembered: it offers more than tools, or asks the agent things. */
  eager: boolean;
  /** The person chose to keep it running, also when idle. */
  keepRunning: boolean;
  listing?: JsonMessage;
  refreshId?: string;
  readonly posts: Set<PostChannel>;
  readonly backlog: string[];
  lastActivity: number;
  initialized: boolean;
  stopping: boolean;
  stderr: string;
  readonly start: Effect.Effect<LocalStart, LocalLaunchError>;
  readonly signIn: LocalSignInHandler | undefined;
  signInGeneration: number | undefined;
  waitingForSignIn: boolean;
  /** It took over from the sign-in placeholder, whose agent was already told to list again. */
  replacedPlaceholder?: boolean;
  setupAnswerer: boolean;
  /** Only an explicit sign-in expiry can cause an outstanding call to be sent again. */
  readonly inFlight: Map<string, JsonMessage>;
  /** Calls already sent again after a new sign-in. */
  readonly retried: Set<string>;
  /** Calls whose "session ended" answer waits for the new sign-in. */
  readonly awaiting: Set<string>;
  /** Set while Scient signs in again: messages from the agent wait here. */
  held: JsonMessage[] | undefined;
  /** Answers Scient itself waits for (a replacement process's handshake). */
  readonly internal: Map<string, Deferred.Deferred<JsonMessage, StartFailure>>;
  /** Done when the current process's error output has been read to its end. */
  stderrDone: Deferred.Deferred<void>;
  /** Called once no call that reached the old process is left running. */
  drained: (() => void) | undefined;
  /** Discovery Scient answered for the program, by request id; the program's own answer is dropped. */
  readonly answered: Map<string, "initialize" | "tools/list">;
  /** Set until the program accepts a handshake Scient answered for it: agent messages wait here. */
  starting: JsonMessage[] | undefined;
  /** The program's late `tools/list` answer, given to the agent's next `tools/list` at once. */
  lateList: JsonMessage | undefined;
}

type Routed =
  | { readonly type: "none" }
  | { readonly type: "host"; readonly message: JsonMessage }
  | { readonly type: "ready" }
  | { readonly type: "refused"; readonly message: string }
  | { readonly type: "expired"; readonly key: string; readonly again: boolean }
  | {
      readonly type: "internal";
      readonly waiter: Deferred.Deferred<JsonMessage, StartFailure>;
      readonly message: JsonMessage;
    }
  | {
      readonly type: "late";
      readonly method: "initialize" | "tools/list";
      readonly message: JsonMessage;
    };

type JsonMessage = Readonly<Record<string, unknown>>;

const JsonText = Schema.fromJsonString(Schema.Unknown);
const parseJson = Schema.decodeUnknownExit(JsonText);
const toJson = Schema.encodeSync(JsonText);

const encoder = new TextEncoder();
const sseEvent = (message: string) => encoder.encode(`event: message\ndata: ${message}\n\n`);
const idKey = (id: unknown) => toJson(id);

const jsonResponse = (status: number, value: unknown, headers: Record<string, string> = {}) =>
  new Response(toJson(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const rpcError = (id: unknown, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code: STOPPED_CODE, message },
});

const isMessage = (value: unknown): value is JsonMessage =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Per response, the request ids this host answered itself because the program could not. */
const hostAnswers = new WeakMap<Response, ReadonlySet<string>>();

/** Whether this host, not the program, answered request `idToken` (its JSON text) in `response`. */
export const answeredByHost = (response: Response, idToken: string): boolean => {
  const answered = hostAnswers.get(response);
  if (answered === undefined) return false;
  try {
    return answered.has(idKey(JSON.parse(idToken)));
  } catch {
    return false;
  }
};

const isResponse = (message: JsonMessage) =>
  "id" in message && !("method" in message) && ("result" in message || "error" in message);

const isRequest = (message: JsonMessage) => "method" in message && "id" in message;

/** Requests a program addresses to Scient rather than to the agent. */
const isHostRequest = (message: JsonMessage) =>
  isRequest(message) && typeof message.method === "string" && message.method.startsWith("scient/");

/** A tool result whose first text starts with the session-ended marker. */
const signInExpired = (message: JsonMessage) => {
  const result = message.result;
  if (typeof result !== "object" || result === null || !("content" in result)) return false;
  const content = result.content;
  if (!Array.isArray(content)) return false;
  const first: unknown = content.find(
    (item: unknown) => typeof item === "object" && item !== null && "text" in item,
  );
  return (
    typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof first.text === "string" &&
    first.text.trimStart().startsWith(SIGN_IN_EXPIRED_MARKER)
  );
};

/**
 * A program restarted in the same session may list other tools: setup finished, or an update. Some
 * agents only listen for that when the handshake said it can happen, and Scient sends the notice.
 */
const withToolChanges = (message: JsonMessage): JsonMessage => {
  const result = message.result;
  if (!isMessage(result) || !isMessage(result.capabilities)) return message;
  const { capabilities } = result;
  if (!isMessage(capabilities.tools)) return message;
  return {
    ...message,
    result: {
      ...result,
      capabilities: { ...capabilities, tools: { ...capabilities.tools, listChanged: true } },
    },
  };
};

const TOOLS_CHANGED: JsonMessage = {
  jsonrpc: "2.0",
  method: "notifications/tools/list_changed",
};

const toolError = (id: unknown, text: string): JsonMessage => ({
  jsonrpc: "2.0",
  id,
  result: { isError: true, content: [{ type: "text", text }] },
});

/** What the program holds right now: a token minted after it started is hidden too. */
const credentialsOf = (session: Session) => session.live?.() ?? session.credentials;

/** Lines that are not JSON objects (a program logging on stdout) are not messages. */
const messageOf = (line: string): JsonMessage | undefined => {
  const parsed = parseJson(line);
  return Exit.isSuccess(parsed) && isMessage(parsed.value) ? parsed.value : undefined;
};

/** Lines that never say why: Node's version banner, stack frames and closing braces. */
const NOISE = /^(Node\.js v\d|at |\}|\]|\^+$|code: |requireStack: )/u;

/** The line that best says why a program stopped: the last naming an error, else the last. */
const lastLine = (text: string) => {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !NOISE.test(line));
  return (
    lines.findLast((line) => /\b(?:[A-Z]\w*)?Error\b|\berror\b/u.test(line)) ?? lines.at(-1)
  )?.slice(0, 300);
};

const channelStream = (
  onCancel: () => void,
): { readonly stream: ReadableStream<Uint8Array>; readonly channel: Channel } => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created;
    },
    cancel() {
      closed = true;
      onCancel();
    },
  });
  return {
    stream,
    channel: {
      write: (message) => {
        if (!closed) controller.enqueue(sseEvent(message));
      },
      close: () => {
        if (closed) return;
        closed = true;
        controller.close();
      },
    },
  };
};

export const makeLocalConnectorHost = Effect.fn("LocalConnectorHost.make")(function* (options: {
  readonly stateDir?: string;
  readonly secretsDir?: string | undefined;
  readonly onEvent: (event: LocalConnectorEvent) => Effect.Effect<void>;
  /** How long other running calls may finish before a new sign-in swaps the process. */
  readonly inFlightGraceMs?: number;
  /** How long launch preparation and the handshake each have to finish. */
  readonly startupMs?: number;
  /** How long discovery waits before Scient answers for the program (`DISCOVERY_ANSWER_MS`). */
  readonly discoveryAnswerMs?: number;
}) {
  const duplex = yield* DuplexProcess;
  const catalogs = options.stateDir
    ? makeLocalCatalogs(options.stateDir, options.secretsDir ?? options.stateDir)
    : undefined;
  const startupMs = options.startupMs ?? STARTUP_MS;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const discoveryAnswerMs = options.discoveryAnswerMs ?? DISCOVERY_ANSWER_MS;
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const copies = new Map<string, Session>();
  const agents = new Map<string, AgentSession>();
  /** Provider sessions that ended, oldest first: a request of one still on its way opens nothing. */
  const ended = new Set<string>();
  const hostScope = yield* Effect.scope;
  const admission = Semaphore.makeUnsafe(1);
  let sequence = 0;

  /** Calls the current process has and still owes, other than those waiting on a sign-in. */
  const outstanding = (session: Session) => {
    const unsent = new Set(session.held);
    return [...session.inFlight.entries()].flatMap(([key, message]) =>
      session.awaiting.has(key) || unsent.has(message) ? [] : [message],
    );
  };

  /** Delivers one message from the program; says whether it was its first answer. */
  const route = (session: Session, message: JsonMessage): Routed => {
    if (isResponse(message)) {
      const key = idKey(message.id);
      const waiter = session.internal.get(key);
      if (waiter !== undefined) {
        session.internal.delete(key);
        return { type: "internal", waiter, message };
      }
      const late = session.answered.get(key);
      if (late !== undefined) {
        session.answered.delete(key);
        session.inFlight.delete(key);
        return { type: "late", method: late, message };
      }
      const request = session.inFlight.get(key);
      if (request?.method === "initialize" && "error" in message) {
        const reason = startError(session, message);
        if (reason) return { type: "refused", message: reason };
      }
      if (
        request?.method === "tools/call" &&
        session.signIn !== undefined &&
        signInExpired(message)
      ) {
        return { type: "expired", key, again: session.retried.has(key) };
      }
      session.inFlight.delete(key);
      session.retried.delete(key);
      if (request?.method === "initialize" && session.agent.lateTools)
        message = withToolChanges(message);
      const notice = session.agent.notice;
      if (
        notice &&
        request?.method === "tools/call" &&
        isMessage(message.result) &&
        Array.isArray(message.result.content)
      ) {
        // Raw clients ignore server notifications. Keep the result and include the warning
        // where they actually read it, even when discovery was the first request after idle.
        message = {
          ...message,
          result: {
            ...message.result,
            content: [...message.result.content, { type: "text", text: notice }],
          },
        };
        delete session.agent.notice;
      }
      const first = deliver(session, message, key);
      if (session.drained !== undefined && outstanding(session).length === 0) {
        const drained = session.drained;
        session.drained = undefined;
        drained();
      }
      return first ? { type: "ready" } : { type: "none" };
    }
    if (isHostRequest(message)) return { type: "host", message };
    deliver(session, message, undefined);
    return { type: "none" };
  };

  /** Returns true when this is the program's first answer. */
  const deliver = (
    session: Session,
    message: JsonMessage,
    key: string | undefined,
    byHost = false,
  ): boolean => {
    const text = toJson(message);
    if (key !== undefined) {
      for (const post of session.posts) {
        if (!post.pending.has(key)) continue;
        if (byHost) post.byHost.add(key);
        post.write(text);
        post.pending.delete(key);
        if (post.pending.size === 0) {
          post.close();
          session.posts.delete(post);
        }
        session.lastActivity = now();
        if (session.initialized) return false;
        session.initialized = true;
        return true;
      }
      return false;
    }
    const target = session.posts.values().next().value ?? session.agent.get;
    if (target !== undefined) target.write(text);
    else {
      session.backlog.push(text);
      if (session.backlog.length > MAX_BACKLOG) session.backlog.shift();
    }
    return false;
  };

  const announce = (agent: AgentSession) => {
    if (!agent.lateTools) return;
    const session = copies.get(agent.id);
    if (session) deliver(session, TOOLS_CHANGED, undefined);
    else if (agent.get) agent.get.write(toJson(TOOLS_CHANGED));
    else agent.changed = true;
  };

  /**
   * Forgets what was remembered of a connector. `failed`: its program stopped or could not start,
   * which says nothing about its tools. Chats answered from memory are not told then: an agent
   * told so lists again, and that would start a copy for every such chat at once. They get no
   * more answers from memory and stay on record, so a later change or Restart still reaches them.
   */
  const invalidate = Effect.fn("LocalConnectorHost.invalidate")(function* (
    connectorId: string,
    keep?: string,
    failed = false,
  ) {
    if (!catalogs || connectorId.startsWith("check_")) return;
    if (failed) return yield* catalogs.expire(connectorId);
    yield* catalogs.clear(connectorId, keep);
    for (const agent of agents.values()) {
      if (
        agent.identity.connectorId === connectorId &&
        agent.discovery &&
        !agent.discovery.entry.current()
      ) {
        delete agent.discovery;
        announce(agent);
      }
    }
  });

  const changed = Effect.fn("LocalConnectorHost.changed")(function* (
    agent: AgentSession,
    keep?: string,
  ) {
    const { connectorId } = agent.identity;
    if (agent.identity.test || connectorId.startsWith("check_")) return;
    // The program can have been remembered for several MCP capability shapes.
    yield* invalidate(connectorId, keep);
    for (const other of agents.values()) {
      if (other !== agent && other.identity.connectorId === connectorId && copies.has(other.id)) {
        announce(other);
      }
    }
    yield* options.onEvent({ type: "tools-changed", connectorId });
  });

  const catalogFor = Effect.fn("LocalConnectorHost.catalogFor")(function* (
    agent: AgentSession,
    prepared: LocalStart,
  ) {
    const { connectorId } = agent.identity;
    if (!catalogs || agent.identity.test || connectorId.startsWith("check_")) return;
    if (prepared.setupAnswerer) {
      yield* invalidate(connectorId);
      return;
    }
    return yield* catalogs.open(connectorId, agent.initialize, prepared);
  });

  // Only real replies on stdout can teach discovery. A notification fences an older list
  // still in flight. Internal refreshes never become replies to an agent's POST.
  const observe = Effect.fn("LocalConnectorHost.observe")(function* (
    session: Session,
    message: JsonMessage,
  ) {
    if (isRequest(message)) {
      session.eager = true;
      if (session.entry) yield* invalidate(session.identity.connectorId);
      session.entry = undefined;
    }
    if (message.method === TOOLS_CHANGED.method) {
      delete session.listing;
      session.lateList = undefined;
      delete session.agent.listDigest;
      yield* changed(session.agent);
    }
    if (!isResponse(message)) return false;
    const key = idKey(message.id);
    const request = session.inFlight.get(key);
    if (request?.method === "initialize" || session.internal.has(key)) {
      // A refused handshake is a failed start, not an answer: it says nothing about what the
      // program offers, and what was remembered stays for the next start to be compared with.
      if (startError(session, message) !== undefined) return false;
      if (isMessage(message.result)) session.handshake = message.result;
      if (!toolsOnly(session.handshake)) {
        session.eager = true;
        if (session.entry?.saved && session.handshake) yield* changed(session.agent);
        else if (session.entry) yield* session.entry.forget;
        session.entry = undefined;
      }
      return false;
    }
    const refresh = message.id === session.refreshId && session.refreshId !== undefined;
    if (refresh) delete session.refreshId;
    const listing = session.listing;
    if (!listing || listing.id !== message.id) return refresh;
    delete session.listing;
    if (isMessage(listing.params) && "cursor" in listing.params) return refresh;
    const list = "error" in message || !isMessage(message.result) ? undefined : message.result;
    const previous = session.agent.listDigest;
    if (
      refresh &&
      previous === undefined &&
      list &&
      Array.isArray(list.tools) &&
      !("nextCursor" in list)
    )
      session.lateList = { jsonrpc: "2.0", result: list };
    const digest = toolsDigest(list);
    const known = previous ?? session.entry?.staleTools;
    session.agent.listDigest = digest;
    if (session.entry) yield* session.entry.save(session.handshake, list, credentialsOf(session));
    if (known !== undefined && known !== digest) {
      yield* changed(session.agent, session.entry?.file);
      // A client issuing its own list already has the new answer.
      if (refresh && previous !== undefined) {
        if (session.agent.lateTools) announce(session.agent);
        else if (!session.replacedPlaceholder)
          session.agent.notice ??=
            "This connector's tools changed. This chat may still list the old ones. A new chat has the new ones.";
      }
    }
    return refresh;
  });

  /** Owed responses become errors so no agent waits on a program that is gone. */
  const settle = (session: Session, message: string) => {
    for (const post of session.posts) {
      for (const [key, id] of post.pending) {
        post.byHost.add(key);
        const call = session.inFlight.get(key);
        const sent =
          call?.method === "tools/call" &&
          !session.held?.includes(call) &&
          !session.awaiting.has(key);
        const reason = sent
          ? `${message} The call's outcome is unknown. Check whether it took effect before trying it again.`
          : message;
        post.write(toJson(rpcError(id, reason)));
      }
      post.close();
    }
    session.posts.clear();
  };

  const stopProcess = Effect.fn("LocalConnectorHost.stopProcess")(function* (
    session: Session,
    message: string,
  ) {
    if (session.stopping) return;
    session.stopping = true;
    if (session.initialized && !session.setupAnswerer)
      session.agent.notice ??=
        "Scient restarted this program since your last call. Its previous in-memory state was lost.";
    // A new sign-in waiting for other calls stops waiting; it then sees the session is gone.
    const drained = session.drained;
    session.drained = undefined;
    drained?.();
    copies.delete(session.id);
    settle(session, message);
    for (const waiter of session.internal.values())
      Deferred.doneUnsafe(waiter, Effect.fail({ message }));
    session.internal.clear();
    session.inFlight.clear();
    session.held = undefined;
    session.starting = undefined;
    yield* Effect.uninterruptible(Scope.close(session.scope, Exit.void));
    yield* options.onEvent({ type: "stopped", connectorId: session.identity.connectorId });
  });

  const stopAgent = Effect.fn("LocalConnectorHost.stopAgent")(function* (
    agent: AgentSession,
    message: string,
    forget: boolean,
  ) {
    if (forget) {
      agents.delete(agent.id);
      agent.get?.close();
    }
    if (agent.opening) {
      Deferred.doneUnsafe(agent.opening, Effect.fail({ message }));
      agent.opening = undefined;
    }
    const current = copies.get(agent.id);
    if (current) yield* stopProcess(current, message);
  });

  const exited = Effect.fn("LocalConnectorHost.exited")(function* (
    session: Session,
    process: DuplexProcessHandle,
    code: number,
  ) {
    // A process replaced after a new sign-in ends on purpose.
    if (session.stopping || session.process !== process) return;
    // Its last words explain the exit; they may still be in the pipe.
    yield* Deferred.await(session.stderrDone).pipe(Effect.timeout("2 seconds"), Effect.ignore);
    if (session.stopping || session.process !== process) return;
    const detail = lastLine(redactText(session.stderr, credentialsOf(session)));
    const reason = detail ? `: ${detail}` : ` (exit code ${code})`;
    const message = session.initialized
      ? `${session.identity.displayName} stopped${reason}.`
      : `${session.identity.displayName} could not start${reason}.`;
    if (!session.identity.test && !session.agent.opening)
      yield* invalidate(session.identity.connectorId, undefined, true);
    // Recorded first, so the failure is visible by the time a waiting agent hears of it.
    yield* options.onEvent({ type: "failed", connectorId: session.identity.connectorId, message });
    if (session.process === process) yield* stopProcess(session, message);
  });

  const startError = (session: Session, message: JsonMessage) => {
    const version = (message.result as { protocolVersion?: unknown } | undefined)?.protocolVersion;
    const asked = (session.agent.initialize.params as { protocolVersion?: unknown } | undefined)
      ?.protocolVersion;
    // The client and program negotiate with separate transports. An older supported
    // version is valid on stdio even after we answered the tools-only HTTP handshake.
    if (
      !("error" in message) &&
      typeof version === "string" &&
      (version === asked || HANDSHAKE_VERSIONS[version] === true)
    )
      return;
    const detail = (message.error as { message?: unknown } | undefined)?.message;
    return typeof detail === "string"
      ? `${session.identity.displayName} could not start: ${redactText(detail, credentialsOf(session))}`
      : `${session.identity.displayName} could not start with this MCP version.`;
  };

  const timedOut = (session: Session) =>
    `${session.identity.displayName} timed out waiting for the program to answer initialize.`;

  const failStart = Effect.fn("LocalConnectorHost.failStart")(function* (
    session: Session,
    process: DuplexProcessHandle,
    message: string,
  ) {
    if (session.stopping || session.process !== process || session.initialized) return;
    if (!session.identity.test) yield* invalidate(session.identity.connectorId, undefined, true);
    if (session.stopping || session.process !== process || session.initialized) return;
    yield* options.onEvent({ type: "failed", connectorId: session.identity.connectorId, message });
    if (session.process === process) yield* stopProcess(session, message);
  });

  /**
   * The program answered discovery Scient had already answered for it (`answerForProgram`). A
   * handshake it accepted lets the agent's waiting messages through; the agent then hears that the
   * tools changed and lists them again.
   */
  const lateAnswer = Effect.fn("LocalConnectorHost.lateAnswer")(function* (
    session: Session,
    process: DuplexProcessHandle,
    method: "initialize" | "tools/list",
    message: JsonMessage,
  ) {
    if (method === "initialize") {
      const error = startError(session, message);
      if (error !== undefined) {
        // Stopping closes this reader's own scope, so it runs outside it.
        yield* failStart(session, process, error).pipe(Effect.forkDetach);
        return;
      }
      const waiting = session.starting ?? [];
      session.starting = undefined;
      session.initialized = true;
      yield* writeTo(process, waiting).pipe(Effect.ignore);
      yield* options.onEvent({ type: "ready", connectorId: session.identity.connectorId });
    } else {
      // Kept, so a program that is slow to list every time still has its tools listed.
      const { id: _id, ...answer } = message;
      session.lateList = answer;
    }
    deliver(session, TOOLS_CHANGED, undefined);
  });

  /** Answers the program's own request to Scient on its stdin; a replaced process gets nothing. */
  const answerHost = Effect.fn("LocalConnectorHost.answerHost")(function* (
    session: Session,
    process: DuplexProcessHandle,
    message: JsonMessage,
  ) {
    const handler = session.signIn?.hostRequest;
    const answer =
      handler === undefined
        ? rpcError(message.id, `Scient has no ${String(message.method)} for this connector.`)
        : yield* handler(String(message.method), message.params).pipe(
            Effect.map((result) => ({ jsonrpc: "2.0", id: message.id, result })),
            Effect.catch((error) => Effect.succeed(rpcError(message.id, error.message))),
          );
    if (session.process === process && !session.stopping)
      yield* writeTo(process, [answer]).pipe(Effect.ignore);
  });

  const readStdout = Effect.fn("LocalConnectorHost.readStdout")(function* (
    session: Session,
    process: DuplexProcessHandle,
  ): Effect.fn.Return<void> {
    let buffer = "";
    const lines = Effect.fnUntraced(function* (chunk: string) {
      buffer += chunk;
      let ready = false;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        if (session.stopping || session.process !== process) return;
        const message = messageOf(buffer.slice(0, newline).trim());
        buffer = buffer.slice(newline + 1);
        const internal = message !== undefined && (yield* observe(session, message));
        if (session.stopping || session.process !== process) return;
        const routed = message === undefined || internal ? undefined : route(session, message);
        if (routed?.type === "ready") ready = true;
        else if (routed?.type === "refused")
          yield* failStart(session, process, routed.message).pipe(Effect.forkDetach);
        else if (routed?.type === "internal")
          yield* Deferred.succeed(routed.waiter, routed.message);
        else if (routed?.type === "late")
          yield* lateAnswer(session, process, routed.method, routed.message);
        else if (routed?.type === "expired")
          // Detached: signing in again replaces this process, which ends this reader.
          yield* expired(session, routed.key, routed.again).pipe(Effect.forkDetach);
        else if (routed?.type === "host")
          yield* answerHost(session, process, routed.message).pipe(Effect.forkIn(session.scope));
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > MAX_LINE_CHARS) {
        // Stopping closes this reader's own scope, so it runs outside it.
        yield* stopProcess(
          session,
          `${session.identity.displayName} sent a message larger than 32 MB.`,
        ).pipe(Effect.forkDetach);
        return;
      }
      if (ready)
        yield* options.onEvent({ type: "ready", connectorId: session.identity.connectorId });
    });
    yield* process.stdout.pipe(Stream.decodeText(), Stream.runForEach(lines), Effect.ignore);
  });

  /** Whole lines go to the log, so a key split across two chunks is still hidden. */
  const readStderr = (session: Session, process: DuplexProcessHandle) => {
    let partial = "";
    const emit = (text: string) =>
      text.length === 0
        ? Effect.void
        : options.onEvent({
            type: "stderr",
            connectorId: session.identity.connectorId,
            text: redactText(text, credentialsOf(session)),
          });
    return process.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) => {
        session.stderr = (session.stderr + chunk).slice(-STDERR_TAIL_CHARS);
        partial += chunk;
        const end = partial.lastIndexOf("\n");
        if (end === -1 && partial.length < STDERR_TAIL_CHARS) return Effect.void;
        const cut = end === -1 ? partial.length : end + 1;
        const complete = partial.slice(0, cut);
        partial = partial.slice(cut);
        return emit(complete);
      }),
      Effect.ensuring(Effect.suspend(() => emit(partial))),
      Effect.ignore,
    );
  };

  const countFor = (connectorId: string) =>
    [...copies.values()].filter((session) => session.identity.connectorId === connectorId).length;

  /** Frees a slot by stopping the least recently used session with nothing in flight. */
  const makeRoom = Effect.fn("LocalConnectorHost.makeRoom")(function* (connectorId: string) {
    const all = [...copies.values()];
    const limits = [
      [
        all.filter((session) => session.identity.connectorId === connectorId),
        MAX_LOCAL_PROCESSES_PER_CONNECTOR,
      ],
      [all, MAX_LOCAL_PROCESSES],
    ] as const;
    for (const [candidates, limit] of limits) {
      if (candidates.length < limit) continue;
      const evict = candidates
        .filter(
          (session) =>
            session.initialized &&
            !session.stopping &&
            !session.agent.opening &&
            session.posts.size === 0,
        )
        .toSorted((a, b) => a.lastActivity - b.lastActivity)[0];
      if (evict === undefined) return false;
      evict.agent.notice =
        "Scient restarted this program to make room for another chat. Its previous in-memory state was lost.";
      yield* stopProcess(evict, "Stopped to make room for another chat.");
      return true;
    }
    return true;
  });

  /** Starts the program in a scope of its own. */
  const spawn = Effect.fn("LocalConnectorHost.spawn")(function* (
    identity: LocalConnectorIdentity,
    prepared: LocalStart,
    id: string,
  ) {
    const scope = yield* Scope.make();
    const process = yield* duplex
      .start({
        processId: DuplexProcessId.make(`${id}-${++sequence}`),
        executable: prepared.launch.executable,
        args: prepared.launch.args,
        cwd: prepared.launch.cwd,
        environment: prepared.launch.environment,
        extendEnv: false,
        shell: prepared.launch.shell,
      })
      .pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
        Effect.mapError(() => ({
          message: `${identity.displayName} could not start: ${prepared.launch.executable} did not run.`,
        })),
      );
    return { scope, process };
  });

  /** Readers live in the process's scope; the exit watch stops just that process. */
  const watch = Effect.fn("LocalConnectorHost.watch")(function* (
    session: Session,
  ): Effect.fn.Return<void> {
    const { process, scope } = session;
    const stderrDone = yield* Deferred.make<void>();
    session.stderrDone = stderrDone;
    yield* readStdout(session, process).pipe(Effect.forkIn(scope));
    yield* readStderr(session, process).pipe(
      Effect.ensuring(Deferred.succeed(stderrDone, undefined)),
      Effect.forkIn(scope),
    );
    yield* process.exitCode.pipe(
      Effect.orElseSucceed(() => -1),
      Effect.flatMap((code) => exited(session, process, code)),
      Effect.forkDetach,
    );
  });

  const startProcess = Effect.fn("LocalConnectorHost.startProcess")(function* (
    agent: AgentSession,
    opening: Deferred.Deferred<Session | undefined, StartFailure>,
    entry: CatalogEntry | undefined,
    prepared: LocalStart,
    initial: boolean,
    start: Effect.Effect<LocalStart, LocalLaunchError>,
    signIn: LocalSignInHandler | undefined,
  ) {
    const { identity, id } = agent;
    const stopped = { message: `${identity.displayName} was stopped while it was starting.` };
    if (agent.opening !== opening) return yield* Effect.fail(stopped);
    if (!(yield* makeRoom(identity.connectorId))) {
      return yield* Effect.fail({
        message: `Too many copies of ${identity.displayName} are running. Close other chats that use it, or restart it in Scient Settings → Extensions.`,
      });
    }
    if (agent.opening !== opening) return yield* Effect.fail(stopped);
    const { scope, process } = yield* spawn(identity, prepared, id);
    if (agent.opening !== opening) {
      yield* Scope.close(scope, Exit.void);
      return yield* Effect.fail(stopped);
    }
    const session: Session = {
      agent,
      id,
      identity,
      scope,
      process,
      keysCurrent: prepared.keysCurrent,
      credentials: prepared.credentials,
      live: prepared.liveCredentials,
      entry,
      eager: prepared.startWithEveryChat === true,
      keepRunning: prepared.startWithEveryChat === true,
      posts: new Set(),
      backlog: [],
      lastActivity: now(),
      initialized: false,
      stopping: false,
      stderr: "",
      start,
      signIn,
      signInGeneration: prepared.signInGeneration,
      waitingForSignIn: prepared.waitingForSignIn === true,
      setupAnswerer: prepared.setupAnswerer === true,
      inFlight: new Map(),
      retried: new Set(),
      awaiting: new Set(),
      held: undefined,
      internal: new Map(),
      stderrDone: yield* Deferred.make<void>(),
      drained: undefined,
      answered: new Map(),
      starting: undefined,
      lateList: undefined,
    };
    copies.set(id, session);
    yield* watch(session);
    if (initial)
      yield* Effect.sleep(startupMs).pipe(
        Effect.andThen(() =>
          failStart(session, process, timedOut(session)).pipe(Effect.forkDetach),
        ),
        Effect.forkIn(scope),
      );
    yield* options.onEvent({ type: "started", connectorId: identity.connectorId });
    return session;
  });

  const writeTo = (process: DuplexProcessHandle, messages: ReadonlyArray<JsonMessage>) =>
    Effect.forEach(messages, (message) => process.write(encoder.encode(`${toJson(message)}\n`)), {
      discard: true,
    });

  // Some clients (OpenCode) negotiate capabilities in a separate session that never
  // sends tools/list. Learn from the real program there too, after initialized.
  const refreshList = (session: Session) => {
    if (!session.handshake || session.listing || session.refreshId) return Effect.void;
    session.refreshId = `scient-list-${++sequence}`;
    session.listing = { jsonrpc: "2.0", id: session.refreshId, method: "tools/list" };
    return writeTo(session.process, [session.listing]).pipe(Effect.ignore);
  };

  /** Agent messages: requests are remembered until answered; while signing in they wait. */
  const write = Effect.fn("LocalConnectorHost.write")((
    session: Session,
    messages: ReadonlyArray<JsonMessage>,
  ) => {
    // Only an idle placeholder may be replaced here. A previous call that got the
    // waiting message is finished. Just the new requests go to the real program.
    const refresh =
      session.waitingForSignIn &&
      session.initialized &&
      session.inFlight.size === 0 &&
      messages.some(
        (message) => message.method === "tools/call" || message.method === "tools/list",
      );
    for (const message of messages) {
      if (isRequest(message)) session.inFlight.set(idKey(message.id), message);
      if (message.method === "tools/list") session.listing = message;
      if (message.method === "notifications/initialized") session.agent.initializedNote = message;
    }
    if (session.starting !== undefined) {
      session.starting.push(...messages);
      return Effect.void;
    }
    if (session.held !== undefined) {
      session.held.push(...messages);
      return Effect.void;
    }
    if (refresh) {
      session.held = [...messages];
      return replaceProcess(session).pipe(
        Effect.tapError(({ message }) =>
          Effect.gen(function* () {
            if (session.stopping) return;
            yield* options.onEvent({
              type: "failed",
              connectorId: session.identity.connectorId,
              message,
            });
            yield* stopProcess(session, message);
          }),
        ),
        Effect.andThen(() => {
          if (!session.waitingForSignIn) {
            // Clients may have seen only the placeholder tool, or incomplete schemas.
            deliver(session, TOOLS_CHANGED, undefined);
          }
          return releaseHeld(session);
        }),
        Effect.onInterrupt(() => stopProcess(session, "The connector restart was interrupted.")),
      );
    }
    const sent = writeTo(session.process, messages);
    return session.entry &&
      !session.eager &&
      messages.some((message) => message.method === "notifications/initialized")
      ? sent.pipe(Effect.andThen(() => refreshList(session)))
      : sent;
  });

  /** Answers every call waiting on the new sign-in with `text` instead. */
  const answerAwaiting = (session: Session, text: string) => {
    for (const key of session.awaiting) {
      const request = session.inFlight.get(key);
      session.inFlight.delete(key);
      session.retried.delete(key);
      if (request !== undefined) deliver(session, toolError(request.id, text), key, true);
    }
    session.awaiting.clear();
  };

  /**
   * A fresh process for the session after a new sign-in: the agent's handshake is replayed
   * before anything else reaches it.
   */
  const replaceProcess = Effect.fn("LocalConnectorHost.replaceProcess")(function* (
    session: Session,
  ): Effect.fn.Return<void, { readonly message: string }> {
    const gone = { message: `${session.identity.displayName} was closed.` };
    const prepared = yield* session.start;
    if (session.stopping) return yield* Effect.fail(gone);
    if (session.waitingForSignIn && prepared.waitingForSignIn) return;
    // Keep ownership continuous if the POST is cancelled while the new process starts.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const next = yield* spawn(session.identity, prepared, session.id);
        // The session stopped while this one started: it must not outlive it.
        if (session.stopping) {
          yield* Scope.close(next.scope, Exit.void);
          return yield* Effect.fail(gone);
        }
        const previous = session.scope;
        session.scope = next.scope;
        session.process = next.process;
        if (!session.setupAnswerer)
          session.agent.notice ??=
            "The program restarted after signing in again. Its previous in-memory state was lost.";
        session.entry = undefined;
        session.eager = prepared.startWithEveryChat === true;
        session.keepRunning = session.eager;
        delete session.handshake;
        delete session.listing;
        delete session.refreshId;
        session.keysCurrent = prepared.keysCurrent;
        session.credentials = prepared.credentials;
        session.live = prepared.liveCredentials;
        session.signInGeneration = prepared.signInGeneration;
        session.replacedPlaceholder = session.waitingForSignIn;
        session.waitingForSignIn = prepared.waitingForSignIn === true;
        session.setupAnswerer = prepared.setupAnswerer === true;
        session.stderr = "";
        // A list the old process gave late says nothing about the new one.
        session.lateList = undefined;
        yield* Scope.close(previous, Exit.void);
        yield* watch(session);
      }),
    );
    session.entry = yield* catalogFor(session.agent, prepared);
    yield* replay(session, RESTART_HANDSHAKE_MS);
  });

  const replay = Effect.fn("LocalConnectorHost.replay")(
    function* (session: Session, _limitMs: number) {
      const { process, agent } = session;
      const handshake = agent.initialize;
      const replayId = `scient-restart-${++sequence}`;
      const answered = yield* Deferred.make<JsonMessage, StartFailure>();
      session.internal.set(idKey(replayId), answered);
      yield* writeTo(process, [{ ...handshake, id: replayId }]).pipe(
        Effect.mapError(() => ({
          message: `${session.identity.displayName} did not start again.`,
        })),
      );
      const answer = yield* Deferred.await(answered);
      const error = startError(session, answer);
      if (error !== undefined) return yield* Effect.fail({ message: error });
      if (agent.initializedNote !== undefined)
        yield* writeTo(process, [agent.initializedNote]).pipe(
          Effect.mapError(() => ({
            message: `${session.identity.displayName} stopped during initialization.`,
          })),
        );
      session.initialized = true;
      // Do not wait for a list response to dispatch calls. Some programs never answer it.
      if (agent.listDigest !== undefined || session.entry) yield* refreshList(session);
      yield* options.onEvent({ type: "ready", connectorId: agent.identity.connectorId });
    },
    (effect, session, limitMs) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: limitMs,
          orElse: () => Effect.fail({ message: timedOut(session) }),
        }),
      ),
  );

  const releaseHeld = (session: Session) => {
    const waiting = session.held ?? [];
    session.held = undefined;
    return writeTo(session.process, waiting);
  };

  const expired = Effect.fn("LocalConnectorHost.expired")(function* (
    session: Session,
    key: string,
    again: boolean,
  ): Effect.fn.Return<void> {
    const signIn = session.signIn;
    const request = session.inFlight.get(key);
    if (signIn === undefined || request === undefined || session.stopping) return;
    if (again) {
      session.inFlight.delete(key);
      session.retried.delete(key);
      deliver(session, toolError(request.id, yield* signIn.stillExpired), key, true);
      return;
    }
    session.retried.add(key);
    session.awaiting.add(key);
    // Another call already started the new sign-in; this one is sent again with the rest.
    if (session.held !== undefined) return;
    session.held = [];
    const outcome = yield* signIn.expired(session.signInGeneration);
    if (session.stopping) return;
    const release = Effect.suspend(() => releaseHeld(session).pipe(Effect.ignore));
    if (!outcome.retry) {
      answerAwaiting(session, outcome.message);
      yield* release;
      return;
    }
    // Other calls on the old process may have done something that can't be repeated: they finish
    // first, within a bound, and are never sent again.
    if (outstanding(session).length > 0) {
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            session.drained = resolve;
          }),
      ).pipe(Effect.timeoutOption(options.inFlightGraceMs ?? IN_FLIGHT_GRACE_MS));
      session.drained = undefined;
    }
    if (session.stopping) return;
    const unknown = `${session.identity.displayName} restarted to sign in again while this call was running, so its outcome is unknown. Check whether it took effect before trying it again.`;
    for (const message of outstanding(session)) {
      const pending = idKey(message.id);
      session.inFlight.delete(pending);
      session.retried.delete(pending);
      deliver(
        session,
        message.method === "tools/call"
          ? toolError(message.id, unknown)
          : rpcError(message.id, unknown),
        pending,
        true,
      );
    }
    const replaced = yield* replaceProcess(session).pipe(Effect.result);
    if (session.stopping) return;
    if (replaced._tag === "Failure") {
      const message = `${session.identity.displayName} could not start again after signing in: ${replaced.failure.message}`;
      answerAwaiting(session, message);
      yield* stopProcess(session, message);
      return;
    }
    // Only the calls that found the session ended are sent again, then what waited, in order.
    const retried = [...session.awaiting].flatMap((pending) => {
      const message = session.inFlight.get(pending);
      return message === undefined ? [] : [message];
    });
    session.awaiting.clear();
    session.held = [...retried, ...(session.held ?? [])];
    yield* release;
  });

  /**
   * For an agent in `LATE_TOOLS_CLIENTS`: answers a discovery request the program has not answered
   * within `discoveryAnswerMs` of the agent asking. The handshake offers tools only, which stay
   * empty until the program accepts it (`lateAnswer`).
   */
  const answerForProgram = (
    session: Session,
    channel: PostChannel,
    request: JsonMessage,
    asked: number,
  ) =>
    Effect.sleep(Math.max(0, discoveryAnswerMs - (now() - asked))).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const key = idKey(request.id);
          if (session.stopping || !session.posts.has(channel) || !channel.pending.has(key)) return;
          const handshake = request.method === "initialize";
          session.answered.set(key, handshake ? "initialize" : "tools/list");
          if (handshake) session.starting = [];
          const result = handshake
            ? {
                protocolVersion: (request.params as { protocolVersion?: unknown } | undefined)
                  ?.protocolVersion,
                capabilities: { tools: { listChanged: true } },
                serverInfo: { name: session.identity.displayName, version: "0" },
              }
            : { tools: [] };
          channel.write(toJson({ jsonrpc: "2.0", id: request.id, result }));
          channel.pending.delete(key);
          if (channel.pending.size === 0) {
            channel.close();
            session.posts.delete(channel);
          }
        }),
      ),
    );

  /** The host owns the start. Cancelling one waiter must not cancel another caller's handshake. */
  const ensureProcess = Effect.fn("LocalConnectorHost.ensureProcess")(function* (
    agent: AgentSession,
    initial: boolean,
    start: Effect.Effect<LocalStart, LocalLaunchError>,
    signIn: LocalSignInHandler | undefined,
    single: boolean,
  ) {
    // Both starting and stopping can outlive the agent. Recheck ownership after either wait
    // before using a copy or preparing a replacement with this run's sign-in.
    for (;;) {
      const provider = agent.identity.providerSessionId;
      if (agents.get(agent.id) !== agent || (provider !== undefined && ended.has(provider)))
        return yield* Effect.fail({ message: `${agent.identity.displayName} was closed.` });
      if (agent.opening) {
        if ((yield* Deferred.await(agent.opening)) === undefined) return undefined;
        continue;
      }
      const running = copies.get(agent.id);
      if (!running) break;
      if (running.signIn?.runsAs === signIn?.runsAs) return running;
      yield* stopProcess(running, `${agent.identity.displayName} was closed for another run.`);
    }
    const opening = Deferred.makeUnsafe<Session | undefined, StartFailure>();
    agent.opening = opening;
    const launch = Effect.gen(function* () {
      const prepared = yield* start.pipe(
        Effect.timeoutOrElse({
          duration: startupMs,
          orElse: () =>
            Effect.fail({ message: `${agent.identity.displayName} timed out preparing to start.` }),
        }),
      );
      const entry = yield* catalogFor(agent, prepared);
      if (initial && single && entry?.saved && entry.current() && agent.opening === opening) {
        agent.discovery = { entry, keysCurrent: prepared.keysCurrent };
        agent.listDigest = toolsDigest(entry.saved.list);
        agent.savedHandshake = entry.saved.handshake;
        return undefined;
      }
      delete agent.discovery;
      // Serialize slot admission through registration, never credential reads or the handshake.
      const session = yield* startProcess(
        agent,
        opening,
        entry,
        prepared,
        initial,
        start,
        signIn,
      ).pipe(Effect.uninterruptible, admission.withPermits(1));
      if (session.stopping)
        return yield* Effect.fail({
          message: `${agent.identity.displayName} stopped while starting.`,
        });
      if (!initial) {
        yield* replay(session, startupMs);
        if (agent.lateTools && agent.listDigest === undefined)
          deliver(session, TOOLS_CHANGED, undefined);
      }
      return session;
    });
    yield* launch.pipe(
      Effect.tapError(({ message }) =>
        Effect.gen(function* () {
          if (agent.opening !== opening) return;
          if (!agent.identity.test) yield* invalidate(agent.identity.connectorId, undefined, true);
          if (agent.opening !== opening) return;
          const current = copies.get(agent.id);
          if (current) yield* stopProcess(current, message);
          yield* options.onEvent({
            type: "failed",
            connectorId: agent.identity.connectorId,
            message,
          });
        }),
      ),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (agent.opening === opening) agent.opening = undefined;
          Deferred.doneUnsafe(opening, exit);
        }),
      ),
      Effect.forkIn(hostScope),
    );
    return yield* Deferred.await(opening);
  });

  const post = Effect.fn("LocalConnectorHost.post")(function* (
    identity: LocalConnectorIdentity,
    request: LocalExchange,
    start: Effect.Effect<LocalStart, LocalLaunchError>,
    signIn: LocalSignInHandler | undefined,
  ) {
    const asked = now();
    const parsed = parseJson(new TextDecoder().decode(request.body ?? new Uint8Array()));
    if (Exit.isFailure(parsed)) return jsonResponse(400, { error: "The request is not JSON." });
    const messages = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    if (!messages.every(isMessage)) return jsonResponse(400, { error: "Not a JSON-RPC message." });
    const requests = messages.filter((message) => "method" in message && "id" in message);
    const initialize = requests.find((message) => message.method === "initialize");

    let agent: AgentSession;
    const issued = request.sessionId === undefined;
    if (request.sessionId === undefined) {
      if (initialize === undefined) {
        return jsonResponse(400, { error: "Start a session with initialize first." });
      }
      // Its credential was accepted before the revocation, which could not stop what starts now.
      if (identity.providerSessionId !== undefined && ended.has(identity.providerSessionId))
        return jsonResponse(404, { error: "Session not found." });
      const client = (
        initialize.params as { clientInfo?: { name?: unknown; version?: unknown } } | undefined
      )?.clientInfo;
      const since =
        typeof client?.name === "string" && Object.hasOwn(LATE_TOOLS_CLIENTS, client.name)
          ? LATE_TOOLS_CLIENTS[client.name]
          : undefined;
      const lateTools =
        since === null ||
        (since !== undefined &&
          typeof client?.version === "string" &&
          parseSemver(client.version) !== null &&
          compareSemverVersions(client.version, since) >= 0);
      const id = `local-${++sequence}-${now().toString(36)}`;
      agent = { id, identity, initialize, lateTools, get: undefined, opening: undefined };
      agents.set(id, agent);
      // The proxy also bounds its session handles. Never retain an unbounded handshake history.
      const oldest = agents.values().next().value;
      if (agents.size > MAX_BINDINGS && oldest) yield* stopAgent(oldest, "Session expired.", true);
    } else {
      const existing = agents.get(request.sessionId);
      if (!existing || existing.identity.connectorId !== identity.connectorId) {
        return jsonResponse(404, { error: "Session not found." });
      }
      agent = existing;
      const discovery = agent.discovery;
      if (discovery && !agent.opening && messages.length === 1 && requests.length === 1) {
        const request = requests[0]!;
        const list =
          request.method === "tools/list" &&
          !(isMessage(request.params) && "cursor" in request.params);
        if (
          (list || request.method === "ping") &&
          discovery.entry.saved &&
          (!discovery.keysCurrent || (yield* discovery.keysCurrent)) &&
          agent.discovery === discovery &&
          discovery.entry.current()
        ) {
          const answer = {
            jsonrpc: "2.0",
            id: request.id,
            result: list ? discovery.entry.saved.list : {},
          };
          return jsonResponse(200, Array.isArray(parsed.value) ? [answer] : answer);
        }
      }
      const copy = copies.get(agent.id);
      if (requests.length === 0 && (!copy || copy.signIn?.runsAs !== signIn?.runsAs)) {
        // Stale replies and cancellations belong to the old process, and another run's program
        // takes none of this one's. Remember only the handshake.
        const note = messages.find((message) => message.method === "notifications/initialized");
        if (note) agent.initializedNote = note;
        return new Response(null, { status: 202 });
      }
    }
    const started = yield* ensureProcess(agent, issued, start, signIn, messages.length === 1).pipe(
      Effect.onInterrupt(() =>
        issued ? stopAgent(agent, "Initialization was cancelled.", true) : Effect.void,
      ),
      Effect.result,
    );
    if (started._tag === "Failure") {
      if (issued) agents.delete(agent.id);
      const errors = requests.map(({ id }) => rpcError(id, started.failure.message));
      const response = jsonResponse(200, Array.isArray(parsed.value) ? errors : errors[0]);
      hostAnswers.set(response, new Set(requests.map(({ id }) => idKey(id))));
      return response;
    }
    const owner = started.success;
    if (!owner && agent.savedHandshake) {
      const answer = { jsonrpc: "2.0", id: agent.initialize.id, result: agent.savedHandshake };
      const message = agent.lateTools ? withToolChanges(answer) : answer;
      return jsonResponse(200, Array.isArray(parsed.value) ? [message] : message, {
        "mcp-session-id": agent.id,
      });
    }
    if (!owner) return jsonResponse(404, { error: "Session not found." });
    // A restart this request waited for says nothing about how long the program takes to answer.
    const waitingSince = issued ? asked : now();
    if (request.signal.aborted) {
      if (issued) yield* stopAgent(agent, "Initialization was cancelled.", true);
      return new Response(null, { status: 202 });
    }
    if (owner.stopping) {
      const errors = requests.map(({ id }) =>
        rpcError(id, "The program stopped before the request was sent. Try again."),
      );
      return jsonResponse(200, Array.isArray(parsed.value) ? errors : errors[0]);
    }
    owner.lastActivity = now();
    const headers: Record<string, string> = issued ? { "mcp-session-id": owner.id } : {};
    if (requests.length === 0) {
      yield* write(owner, messages).pipe(Effect.ignore);
      return new Response(null, { status: 202, headers });
    }
    if (owner.starting !== undefined) {
      // Until the program accepts the handshake Scient gave for it, it has no tools.
      const answers = requests.map((message) =>
        message.method === "tools/list"
          ? { jsonrpc: "2.0", id: message.id, result: { tools: [] } }
          : message.method === "ping"
            ? { jsonrpc: "2.0", id: message.id, result: {} }
            : rpcError(message.id, `${identity.displayName} is still starting. Try again shortly.`),
      );
      yield* write(
        owner,
        messages.filter((message) => !isRequest(message)),
      ).pipe(Effect.ignore);
      const starting = jsonResponse(
        200,
        Array.isArray(parsed.value) ? answers : answers[0],
        headers,
      );
      hostAnswers.set(
        starting,
        new Set(
          requests
            .filter(({ method }) => method !== "tools/list" && method !== "ping")
            .map(({ id }) => idKey(id)),
        ),
      );
      return starting;
    }
    if (
      owner.lateList !== undefined &&
      requests.length === 1 &&
      requests[0]!.method === "tools/list" &&
      (requests[0]!.params as { cursor?: unknown } | undefined)?.cursor === undefined
    ) {
      const answer = { ...owner.lateList, id: requests[0]!.id };
      owner.lateList = undefined;
      yield* write(
        owner,
        messages.filter((message) => !isRequest(message)),
      ).pipe(Effect.ignore);
      return jsonResponse(200, Array.isArray(parsed.value) ? [answer] : answer, headers);
    }
    const pending = new Map(requests.map((message) => [idKey(message.id), message.id]));
    let channel: PostChannel | undefined;
    const cancel = () => {
      if (channel === undefined || !owner.posts.delete(channel)) return;
      const cancellations: JsonMessage[] = [];
      for (const [key, requestId] of pending) {
        const sent = owner.inFlight.get(key);
        if (sent === undefined) continue;
        if (sent.method === "initialize") {
          // MCP initialize cannot be cancelled. The caller never acquired this session.
          channel.close();
          runFork(stopAgent(agent, "Initialization was cancelled.", true));
          return;
        }
        owner.inFlight.delete(key);
        owner.retried.delete(key);
        if (owner.awaiting.delete(key) || owner.held?.includes(sent)) continue;
        cancellations.push({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId },
        });
      }
      // A call waiting for a replacement must never be sent after cancellation.
      if (owner.held) owner.held = owner.held.filter((message) => !requests.includes(message));
      if (cancellations.length > 0) {
        runFork(
          writeTo(owner.process, cancellations).pipe(
            Effect.ignore,
            Effect.forkIn(owner.scope, { startImmediately: true }),
          ),
        );
      }
      if (owner.drained && outstanding(owner).length === 0) owner.drained();
      channel.close();
    };
    const { stream, channel: base } = channelStream(cancel);
    channel = {
      ...base,
      pending,
      byHost: new Set(),
      close: () => {
        request.signal.removeEventListener("abort", cancel);
        base.close();
      },
    };
    const registered = channel;
    owner.posts.add(registered);
    for (const waiting of owner.backlog.splice(0)) registered.write(waiting);
    request.signal.addEventListener("abort", cancel, { once: true });
    const written = yield* write(owner, messages).pipe(Effect.exit);
    if (Exit.isFailure(written)) {
      yield* stopProcess(owner, `${identity.displayName} stopped before it could answer.`);
    } else if (agent.lateTools) {
      for (const message of requests) {
        // Only a first page: a later page's answer belongs to its own cursor, so it is awaited.
        const firstList =
          message.method === "tools/list" &&
          (message.params as { cursor?: unknown } | undefined)?.cursor === undefined;
        if (message.method === "initialize" || firstList)
          yield* answerForProgram(owner, registered, message, waitingSince).pipe(
            Effect.forkIn(owner.scope),
          );
      }
    }
    const response = new Response(stream, {
      status: 200,
      headers: { ...headers, "content-type": "text/event-stream" },
    });
    hostAnswers.set(response, registered.byHost);
    return response;
  });

  const exchange = Effect.fn("LocalConnectorHost.exchange")(function* (
    identity: LocalConnectorIdentity,
    request: LocalExchange,
    start: Effect.Effect<LocalStart, LocalLaunchError>,
    signIn?: LocalSignInHandler,
  ) {
    const session = request.sessionId === undefined ? undefined : agents.get(request.sessionId);
    if (session && session.identity.connectorId === identity.connectorId) {
      if (session.identity.projectId !== identity.projectId) {
        yield* stopAgent(session, "This connector session belongs to another project.", true);
        return jsonResponse(404, { error: "Session not found." });
      }
      const copy = copies.get(session.id);
      // An overlapping check must never stop a replacement with the new key.
      const check = copy?.keysCurrent;
      if (
        request.method !== "DELETE" &&
        copy &&
        check &&
        !(yield* check) &&
        copy.keysCurrent === check
      ) {
        yield* stopProcess(copy, "The connector's key changed in Accounts.");
        yield* invalidate(session.identity.connectorId);
      }
    }
    if (request.method === "POST") return yield* post(identity, request, start, signIn);
    if (session === undefined || session.identity.connectorId !== identity.connectorId) {
      return request.method === "GET"
        ? new Response(null, { status: 405 })
        : jsonResponse(404, { error: "Session not found." });
    }
    if (request.method === "DELETE") {
      yield* stopAgent(session, `${identity.displayName} was closed.`, true);
      return new Response(null, { status: 204 });
    }
    session.get?.close();
    let channel: Channel | undefined;
    const opened = channelStream(() => {
      if (session.get === channel) session.get = undefined;
    });
    channel = opened.channel;
    const current = channel;
    session.get = current;
    if (session.changed) {
      current.write(toJson(TOOLS_CHANGED));
      delete session.changed;
    }
    for (const waiting of copies.get(session.id)?.backlog.splice(0) ?? []) current.write(waiting);
    request.signal.addEventListener("abort", () => {
      if (session.get === current) session.get = undefined;
      current.close();
    });
    return new Response(opened.stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });

  const stop = Effect.fn("LocalConnectorHost.stop")(function* (
    connectorId: string,
    reason: string,
  ) {
    for (const agent of agents.values()) {
      if (agent.identity.connectorId === connectorId) yield* stopAgent(agent, reason, false);
    }
    yield* invalidate(connectorId);
    if (!connectorId.startsWith("check_"))
      yield* options.onEvent({ type: "tools-changed", connectorId });
  });

  const close = Effect.fn("LocalConnectorHost.close")(function* (
    connectorId: string,
    reason: string,
    matches?: (identity: LocalConnectorIdentity) => boolean,
  ) {
    for (const agent of agents.values()) {
      if (agent.identity.connectorId === connectorId && (!matches || matches(agent.identity)))
        yield* stopAgent(agent, reason, true);
    }
    if (!matches) yield* invalidate(connectorId);
  });

  /**
   * The provider session is gone, so nothing can reach the programs its agent opened: they stop,
   * also one asked to keep running, which the idle sweep leaves alone.
   */
  const endProviderSession = Effect.fn("LocalConnectorHost.endProviderSession")(function* (
    providerSessionId: string,
  ) {
    ended.add(providerSessionId);
    // Bounded like the sessions themselves; a request is on its way for moments, not this long.
    const oldest = ended.values().next().value;
    if (ended.size > MAX_BINDINGS && oldest !== undefined) ended.delete(oldest);
    // Together: whoever revoked the session waits for the slowest program, not for each in turn.
    yield* Effect.forEach(
      [...agents.values()].filter(
        (agent) => agent.identity.providerSessionId === providerSessionId,
      ),
      (agent) => stopAgent(agent, `${agent.identity.displayName} was closed.`, true),
      { concurrency: MAX_LOCAL_PROCESSES, discard: true },
    );
  });

  /** Stops processes with no request in flight and no traffic for the idle period. */
  const sweepIdle = Effect.gen(function* () {
    const cutoff = now() - LOCAL_SESSION_IDLE_MS;
    for (const session of copies.values()) {
      if (
        !session.keepRunning &&
        session.posts.size === 0 &&
        !session.agent.opening &&
        session.lastActivity < cutoff
      ) {
        session.agent.notice =
          "Scient restarted this program after 30 minutes of inactivity. Its previous in-memory state was lost.";
        yield* stopProcess(session, `${session.identity.displayName} stopped after being idle.`);
      }
    }
  });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...agents.values()], (agent) =>
      stopAgent(agent, "Scient is shutting down.", true),
    ),
  );

  return { exchange, stop, close, endProviderSession, sweepIdle, running: countFor };
});

export type LocalConnectorHost = Effect.Success<ReturnType<typeof makeLocalConnectorHost>>;
