// oxlint-disable effecttsgo/node-builtin-import -- Runs small stdio programs from a scratch folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Clock from "effect/Clock";
import * as Fiber from "effect/Fiber";
import { LocalLaunchError } from "./LocalConnectorLaunch.ts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";

import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import { processExists } from "../../execution/LocalProcessTestSupport.ts";
import { makeLocalCatalogs } from "./LocalConnectorCatalogs.ts";
import { MAX_BINDINGS } from "./ConnectorSessionBindings.ts";
import { credentialSet } from "./ConnectorRedaction.ts";
import {
  answeredByHost,
  type LocalConnectorEvent,
  type LocalSignInHandler,
  makeLocalConnectorHost,
} from "./LocalConnectorProcesses.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

/**
 * A site connector: its session is the text of SESSION_FILE when it starts. A call with an old
 * session answers the sign-in marker, as the template's helper does.
 */
const SITE_SERVER = `
import { readFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const session = readFileSync(process.env.SESSION_FILE, "utf8");
let initialized = false;
appendFileSync(process.env.STARTS_FILE, "start\\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize" && session === "refuse")
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "bad setup" } });
  else if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "site", version: "1" } } });
  else if (message.method === "notifications/initialized") initialized = true;
  else if (message.method === "ping")
    send({ jsonrpc: "2.0", id: message.id, result: { pid: process.pid } });
  else if (message.method === "tools/call" && !initialized)
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "missing initialized" } });
  else if (message.method === "notifications/cancelled")
    appendFileSync(process.env.WRITES_FILE, "cancel " + message.params.requestId + "\\n");
  else if (message.method === "tools/call" && message.params.name === "write") {
    // Something that must not happen twice: recorded at once, answered late or never.
    appendFileSync(process.env.WRITES_FILE, "write\\n");
    if (message.params.arguments?.exitAfterMs !== undefined)
      setTimeout(() => process.exit(1), message.params.arguments.exitAfterMs);
    else if (message.params.arguments?.hang !== true)
      setTimeout(() => send({ jsonrpc: "2.0", id: message.id,
        result: { content: [{ type: "text", text: "written" }] } }), 300);
  } else if (message.method === "tools/call")
    send({ jsonrpc: "2.0", id: message.id, result: session === "fresh"
      ? { content: [{ type: "text", text: "courses: 3" }] }
      : { isError: true, content: [{ type: "text", text: "SCIENT_SIGN_IN_EXPIRED: sent to the sign-in page" }] } });
  else if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
});
`;

const scratch = Effect.promise(async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-local-host-"));
  roots.push(root);
  await NodeFSP.writeFile(NodePath.join(root, "server.mjs"), SITE_SERVER);
  await NodeFSP.writeFile(NodePath.join(root, "session"), "old");
  await NodeFSP.writeFile(NodePath.join(root, "starts"), "");
  await NodeFSP.writeFile(NodePath.join(root, "writes"), "");
  return root;
});

it.live("reuses only matching discovery across hosts and fences late lists after a change", () =>
  Effect.gen(function* () {
    const root = yield* scratch;
    const id = "con_catalog01";
    const catalogs = makeLocalCatalogs(root, root);
    const init = { params: { protocolVersion: "2025-11-25", capabilities: {} } };
    const credentials = credentialSet(["synthetic + sensitive"]);
    const start = {
      launch: { executable: process.execPath, args: [], shell: false, cwd: root, environment: {} },
      catalogInputs: ["manifest-v1"],
      credentials,
    };
    const handshake = {
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "demo", version: "1" },
    };
    const list = { tools: [{ name: "read", inputSchema: { type: "object" } }] };
    const first = (yield* catalogs.open(id, init, start))!;
    const slow = (yield* catalogs.open(id, init, start))!;
    yield* first.save(handshake, list, credentials);
    yield* slow.save(handshake, { tools: [] }, credentials);
    const restarted = makeLocalCatalogs(root, root);
    expect((yield* restarted.open(id, init, start))?.saved).toEqual({ handshake, list });
    expect(
      (yield* restarted.open(id, init, {
        ...start,
        launch: { ...start.launch, cwd: root + "/project" },
      }))?.saved,
    ).toBeUndefined();
    const pending = (yield* catalogs.open(id, init, start))!;
    yield* catalogs.clear(id);
    yield* pending.save(handshake, list, credentials);
    const fresh = (yield* catalogs.open(id, init, start))!;
    expect(fresh.saved).toBeUndefined();
    yield* fresh.save(
      handshake,
      { ...list, _meta: { text: encodeURIComponent(credentials.secrets[0]!) } },
      credentials,
    );
    expect((yield* catalogs.open(id, init, start))?.saved).toBeUndefined();
    yield* fresh.save(handshake, list, credentials);
    expect(
      (yield* catalogs.open(id, init, { ...start, credentials: credentialSet(["other"]) }))?.saved,
    ).toBeUndefined();
  }),
);

/** A request the agent never cancels. */
const openSignal = () => new AbortController().signal;

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const readEvents = (response: Response) =>
  Effect.promise(async () =>
    (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>),
  );

const textOf = (message: Record<string, unknown> | undefined) =>
  (message?.result as { content: Array<{ text: string }> } | undefined)?.content[0]?.text;

const setup = Effect.fn("setup")(function* (
  signIn: (root: string) => LocalSignInHandler,
  hostOptions: {
    readonly inFlightGraceMs?: number;
    readonly program?: string;
    readonly onStopped?: Effect.Effect<unknown>;
    readonly beforeRestart?: Effect.Effect<void>;
    readonly afterPlaceholder?: Effect.Effect<void, LocalLaunchError>;
  } = {},
) {
  const root = yield* scratch;
  if (hostOptions.program !== undefined) {
    const program = hostOptions.program;
    yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "server.mjs"), program));
  }
  const events: LocalConnectorEvent[] = [];
  const host = yield* makeLocalConnectorHost({
    onEvent: (event) =>
      Effect.sync(() => void events.push(event)).pipe(
        Effect.andThen(
          event.type === "stopped" && hostOptions.onStopped ? hostOptions.onStopped : Effect.void,
        ),
      ),
    ...(hostOptions.inFlightGraceMs === undefined
      ? {}
      : { inFlightGraceMs: hostOptions.inFlightGraceMs }),
  });
  const identity = { connectorId: "con_site", displayName: "Site" };
  /** Done when the program starts a second time: only a replacement after a sign-in does that. */
  const restarted = yield* Deferred.make<void>();
  let launches = 0;
  const launch = Effect.succeed({
    launch: {
      executable: process.execPath,
      args: [NodePath.join(root, "server.mjs")],
      shell: false,
      cwd: root,
      environment: {
        SESSION_FILE: NodePath.join(root, "session"),
        STARTS_FILE: NodePath.join(root, "starts"),
        WRITES_FILE: NodePath.join(root, "writes"),
      },
    },
    credentials: credentialSet([]),
    signInGeneration: 0,
  });
  const start = launch.pipe(
    Effect.tap(() => {
      launches += 1;
      return launches === 2 ? Deferred.succeed(restarted, undefined) : Effect.void;
    }),
    Effect.tap(() =>
      launches > 1 && hostOptions.beforeRestart ? hostOptions.beforeRestart : Effect.void,
    ),
    Effect.flatMap((ready) =>
      !hostOptions.afterPlaceholder
        ? Effect.succeed(ready)
        : launches === 1
          ? Effect.succeed({ ...ready, waitingForSignIn: true })
          : hostOptions.afterPlaceholder.pipe(Effect.as(ready)),
    ),
  );
  const handler = signIn(root);
  const post = (sessionId: string | undefined, message: unknown, signal = openSignal()) =>
    host.exchange(
      identity,
      {
        method: "POST",
        sessionId,
        body: encode(message),
        signal,
      },
      start,
      handler,
    );
  const opened = yield* post(undefined, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t" } },
  });
  const sessionId = opened.headers.get("mcp-session-id")!;
  yield* readEvents(opened);
  yield* post(sessionId, { jsonrpc: "2.0", method: "notifications/initialized" });
  const call = (id: number) =>
    post(sessionId, {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "courses", arguments: {} },
    }).pipe(Effect.flatMap(readEvents));
  /** Starts a write and returns its answer still to be read. */
  const startWrite = (id: number, hang = false, exitAfterMs?: number) =>
    post(sessionId, {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "write",
        arguments: exitAfterMs === undefined ? { hang } : { exitAfterMs },
      },
    });
  const writes = Effect.promise(async () =>
    (await NodeFSP.readFile(NodePath.join(root, "writes"), "utf8")).split("\n").filter(Boolean),
  );
  const starts = Effect.promise(async () =>
    (await NodeFSP.readFile(NodePath.join(root, "starts"), "utf8")).split("\n").filter(Boolean),
  );
  const callTool = (id: number, name: string) =>
    post(sessionId, {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: {} },
    }).pipe(Effect.flatMap(readEvents));
  return {
    root,
    host,
    call,
    callTool,
    post,
    sessionId,
    startWrite,
    writes,
    starts,
    events,
    restarted,
  };
});

const layer = LocalDuplexProcess.layer.pipe(Layer.provideMerge(NodeServices.layer));

describe("signed-in local connectors", () => {
  it.live("sign in again, start a fresh process in the same session and retry the call", () =>
    Effect.gen(function* () {
      let signIns = 0;
      const { call, starts, host } = yield* setup((root) => ({
        expired: () =>
          Effect.promise(async () => {
            signIns += 1;
            await NodeFSP.writeFile(NodePath.join(root, "session"), "fresh");
            return { retry: true } as const;
          }),
        stillExpired: Effect.succeed("still"),
      }));
      const answered = yield* call(2);
      expect(answered).toMatchObject([{ id: 2 }]);
      expect(textOf(answered[0])).toBe("courses: 3");
      expect(signIns).toBe(1);
      // The first process, then its replacement after the new sign-in.
      expect(yield* starts).toEqual(["start", "start"]);
      // The session goes on with the new process.
      expect(textOf((yield* call(3))[0])).toBe("courses: 3");
      expect(yield* starts).toHaveLength(2);
      yield* host.stop("con_site", "done");
    }).pipe(Effect.provide(layer)),
  );

  it.live("retries once: a call that still finds the session ended gets the explanation", () =>
    Effect.gen(function* () {
      let signIns = 0;
      const { call, host } = yield* setup(() => ({
        expired: () => Effect.sync(() => (signIns += 1)).pipe(Effect.as({ retry: true } as const)),
        stillExpired: Effect.succeed("The site still ended the session."),
      }));
      const answered = yield* call(2);
      expect(textOf(answered[0])).toBe("The site still ended the session.");
      expect(answered[0]).toMatchObject({ result: { isError: true } });
      expect(signIns).toBe(1);
      yield* host.stop("con_site", "done");
    }).pipe(Effect.provide(layer)),
  );

  it.live("answers the template's session.read, out of the agent's sight", () =>
    Effect.gen(function* () {
      const asked: Array<[string, unknown]> = [];
      const templates = NodePath.join(
        import.meta.dirname,
        "../../skills/built-ins/connector-authoring/templates",
      );
      const program = `
import { serve } from ${JSON.stringify(NodePath.join(templates, "mcp.mjs"))};
import { createSession } from ${JSON.stringify(NodePath.join(templates, "session.mjs"))};
const session = createSession({ http: fetch, env: { SCIENT_SIGN_IN_SITE: "https://hours.example.test" } });
serve({ name: "hours", version: "1", tools: [{ name: "hours", description: "Hours.",
  annotations: { readOnlyHint: true },
  handler: async () => (await session.read("hours", { month: "11" })).body }] });
`;
      const { callTool, host } = yield* setup(
        () => ({
          expired: () => Effect.succeed({ retry: false, message: "unused" } as const),
          stillExpired: Effect.succeed("still"),
          hostRequest: (method, params) =>
            Effect.sync(() => {
              asked.push([method, params]);
              return { outcome: "ok", status: 200, body: "hours: 8", kept: "rotated" };
            }),
        }),
        { program },
      );
      const answered = yield* callTool(2, "hours");
      // One message reaches the agent: the tool's answer, never the request to Scient.
      expect(answered).toHaveLength(1);
      expect(textOf(answered[0])).toBe("hours: 8");
      expect(asked).toEqual([
        ["scient/readWithWebsiteSession", { operation: "hours", query: { month: "11" } }],
      ]);
      yield* host.stop("con_site", "done");
    }).pipe(Effect.provide(layer)),
  );

  const freshAfterSignIn = (root: string): LocalSignInHandler => ({
    expired: () =>
      Effect.promise(async () => {
        await NodeFSP.writeFile(NodePath.join(root, "session"), "fresh");
        return { retry: true } as const;
      }),
    stillExpired: Effect.succeed("still"),
  });

  it.live("holds concurrent calls across a placeholder restart and drops an aborted write", () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const { startWrite, writes, starts, host, restarted, post, sessionId } = yield* setup(
        freshAfterSignIn,
        {
          afterPlaceholder: Deferred.await(ready),
        },
      );
      const first = yield* startWrite(2).pipe(Effect.flatMap(readEvents), Effect.forkChild);
      yield* Deferred.await(restarted);
      const second = yield* startWrite(3);
      const cancelled = yield* Effect.scoped(
        Effect.gen(function* () {
          return yield* post(
            sessionId,
            {
              jsonrpc: "2.0",
              id: 4,
              method: "tools/call",
              params: { name: "write", arguments: {} },
            },
            yield* Effect.abortSignal,
          );
        }),
      );
      yield* Deferred.succeed(ready, undefined);
      expect(yield* readEvents(cancelled)).toEqual([]);
      expect(textOf((yield* Fiber.join(first)).find((m) => m.id === 2))).toBe("written");
      expect(textOf((yield* readEvents(second))[0])).toBe("written");
      expect(yield* writes).toEqual(["write", "write"]);
      expect(yield* starts).toHaveLength(2);
      yield* host.stop("con_site", "done");
    }).pipe(Effect.provide(layer)),
  );

  it.live("reports why a connector could not start after the placeholder", () =>
    Effect.gen(function* () {
      const message = "The program could not start.";
      const { call, events } = yield* setup(freshAfterSignIn, {
        afterPlaceholder: Effect.fail(new LocalLaunchError({ message })),
      });
      expect((yield* call(2))[0]).toMatchObject({ id: 2, error: { message } });
      expect(events).toContainEqual({ type: "failed", connectorId: "con_site", message });
    }).pipe(Effect.provide(layer)),
  );

  it.live("lets a running call finish on the old process and never sends it again", () =>
    Effect.gen(function* () {
      const { call, startWrite, writes, starts, host } = yield* setup(freshAfterSignIn);
      const writing = yield* startWrite(2);
      // regression: the write was killed and replayed, so it happened twice.
      const answered = yield* call(3);
      expect(textOf(answered[0])).toBe("courses: 3");
      expect(textOf((yield* readEvents(writing))[0])).toBe("written");
      expect(yield* writes).toEqual(["write"]);
      expect(yield* starts).toHaveLength(2);
      yield* host.stop("con_site", "done");
    }).pipe(Effect.provide(layer)),
  );

  it.live(
    "says a call cut off by the new sign-in has an unknown outcome, without replaying it",
    () =>
      Effect.gen(function* () {
        const { call, startWrite, writes, host } = yield* setup(freshAfterSignIn, {
          inFlightGraceMs: 200,
        });
        const writing = yield* startWrite(2, true);
        expect(textOf((yield* call(3))[0])).toBe("courses: 3");
        // Bounded: without the fix the write is never answered.
        const [cut] = yield* readEvents(writing).pipe(Effect.timeout("5 seconds"));
        expect(cut).toMatchObject({ result: { isError: true } });
        expect(textOf(cut)).toContain("its outcome is unknown");
        expect(answeredByHost(writing, "2")).toBe(true);
        expect(yield* writes).toEqual(["write"]);
        yield* host.stop("con_site", "done");
      }).pipe(Effect.provide(layer)),
  );

  it.live("tells the program's own answer apart from the error Scient writes when it stops", () =>
    Effect.gen(function* () {
      const { startWrite, host } = yield* setup(freshAfterSignIn);
      const answered = yield* startWrite(2);
      expect(textOf((yield* readEvents(answered))[0])).toBe("written");
      expect(answeredByHost(answered, "2")).toBe(false);
      const hanging = yield* startWrite(3, true);
      yield* host.stop("con_site", "Site was removed.");
      expect((yield* readEvents(hanging))[0]).toMatchObject({
        id: 3,
        error: {
          message: expect.stringContaining("Site was removed. The call's outcome is unknown."),
        },
      });
      expect(answeredByHost(hanging, "3")).toBe(true);
      expect(answeredByHost(hanging, "2")).toBe(false);
    }).pipe(Effect.provide(layer)),
  );

  it.live("starts no replacement when the session ends while a new sign-in waits", () =>
    Effect.gen(function* () {
      const { call, startWrite, restarted } = yield* setup(freshAfterSignIn, {
        inFlightGraceMs: 3_000,
      });
      // The running write ends its program 300 ms in, while the swap waits for it to finish.
      yield* startWrite(2, false, 300);
      yield* call(3).pipe(Effect.timeout("5 seconds"));
      // regression: once the wait ran out it started a replacement nothing would ever stop.
      const replaced = yield* Deferred.await(restarted).pipe(Effect.timeoutOption("5 seconds"));
      expect(Option.isNone(replaced)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );
});

describe("why a local connector stopped", () => {
  it.live("hides a token Scient handed it after it started, in its error output and its exit", () =>
    Effect.gen(function* () {
      const root = yield* scratch;
      const token = "synthetic-service-token-0001";
      const minted = new Set<string>();
      const stopped = yield* Deferred.make<string>();
      const events: LocalConnectorEvent[] = [];
      const host = yield* makeLocalConnectorHost({
        onEvent: (event) =>
          Effect.sync(() => void events.push(event)).pipe(
            Effect.andThen(
              event.type === "failed" ? Deferred.succeed(stopped, event.message) : Effect.void,
            ),
          ),
      });
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(root, "leaky.mjs"),
          `
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: "ask-1", method: "scient/serviceToken", params: { name: "app" } });
  else if (message.id === "ask-1") {
    // A careless HTTP library logs the URL it was given, token and all, then the program dies.
    process.stderr.write("error: GET /api?wstoken=" + message.result.token + "\\n", () =>
      process.exit(1),
    );
  }
});
`,
        ),
      );
      const start = Effect.succeed({
        launch: {
          executable: process.execPath,
          args: [NodePath.join(root, "leaky.mjs")],
          shell: false,
          cwd: root,
          environment: {},
        },
        credentials: credentialSet([]),
        liveCredentials: () => credentialSet([...minted]),
      });
      yield* host
        .exchange(
          { connectorId: "con_leaky", displayName: "Leaky" },
          {
            method: "POST",
            sessionId: undefined,
            body: encode({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "t" },
              },
            }),
            signal: openSignal(),
          },
          start,
          {
            expired: () => Effect.succeed({ retry: false, message: "unused" } as const),
            stillExpired: Effect.succeed("unused"),
            hostRequest: () =>
              Effect.sync(() => {
                minted.add(token);
                return { outcome: "ok", token };
              }),
          },
        )
        .pipe(Effect.flatMap(readEvents), Effect.forkChild);
      const message = yield* Deferred.await(stopped);
      // regression: error output was hidden with the keys the program started with, not this one.
      expect(message).not.toContain(token);
      const logged = events.flatMap((event) => (event.type === "stderr" ? [event.text] : []));
      expect(logged.join("")).not.toContain(token);
      expect(logged.join("")).not.toBe("");
    }).pipe(Effect.provide(layer)),
  );
});

/**
 * A program that answers `initialize` only once INIT_GATE exists (with INIT_ERROR, if set, as an
 * error) and its Nth `tools/list` only once `<LIST_GATE>-N` exists, like one that is slow to
 * start or to list its tools.
 */
const GATED_SERVER = `
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const when = (file, answer) => {
  const poll = () => (existsSync(file) ? answer() : setTimeout(poll, 10));
  poll();
};
let lists = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    when(process.env.INIT_GATE, () => send(process.env.INIT_ERROR
      ? { jsonrpc: "2.0", id: message.id, error: { code: -32000, message: process.env.INIT_ERROR } }
      : { jsonrpc: "2.0", id: message.id, result: {
          protocolVersion: process.env.VERSION || message.params.protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: "gated-program", version: "1" } } }));
  else if (message.method === "tools/list")
    when(process.env.LIST_GATE + "-" + ++lists, () => send({ jsonrpc: "2.0", id: message.id,
      result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] } }));
  else if (message.method === "tools/call")
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "echoed" }] } });
  else if (message.method === "notifications/ask")
    send({ jsonrpc: "2.0", id: "ask", method: "scient/read", params: {} });
  else if (message.id === "ask")
    send({ jsonrpc: "2.0", method: message.error ? "notifications/refused" : "notifications/told" });
});
`;

const gated = Effect.fn("gated")(function* (
  client: string,
  options: {
    readonly startupMs?: number | "default";
    readonly discoveryAnswerMs?: number;
    readonly environment?: Record<string, string>;
    readonly key?: string;
    readonly version?: string;
    readonly beforeStart?: Effect.Effect<void>;
    readonly onStopped?: Effect.Effect<void>;
  } = {},
) {
  const root = yield* scratch;
  yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "gated.mjs"), GATED_SERVER));
  const failed = yield* Deferred.make<string>();
  const host = yield* makeLocalConnectorHost({
    onEvent: (event) =>
      event.type === "failed"
        ? Deferred.succeed(failed, event.message)
        : event.type === "stopped" && options.onStopped
          ? options.onStopped
          : Effect.void,
    ...(options.startupMs === "default" ? {} : { startupMs: options.startupMs ?? 30_000 }),
    discoveryAnswerMs: options.discoveryAnswerMs ?? 50,
  });
  const identity = {
    connectorId: "con_gated",
    displayName: "Gated",
    providerSessionId: "provider",
  };
  let launches = 0;
  /** The run each of the program's own requests to Scient was answered as. */
  const asked: Array<string | undefined> = [];
  const start = Effect.sync(() => ({
    launch: {
      executable: process.execPath,
      args: [NodePath.join(root, "gated.mjs")],
      shell: false,
      cwd: root,
      environment: {
        INIT_GATE: NodePath.join(root, "init-open"),
        LIST_GATE: NodePath.join(root, "list-open"),
        ...options.environment,
      },
    },
    credentials: credentialSet(options.key === undefined ? [] : [options.key]),
    launches: ++launches,
  }));
  const signInFor = (runsAs: string | undefined): LocalSignInHandler => ({
    runsAs,
    expired: () => Effect.succeed({ retry: false, message: "unused" } as const),
    stillExpired: Effect.succeed("still"),
    hostRequest: () => Effect.sync(() => void asked.push(runsAs)).pipe(Effect.as({})),
  });
  const exchange = (
    method: "GET" | "POST",
    sessionId: string | undefined,
    message?: unknown,
    runsAs?: string,
  ) =>
    host.exchange(
      identity,
      {
        method,
        sessionId,
        body: message === undefined ? undefined : encode(message),
        signal: openSignal(),
      },
      options.beforeStart ? Effect.andThen(options.beforeStart, start) : start,
      signInFor(runsAs),
    );
  const open = (gate: "init-open" | "list-open-1") =>
    Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, gate), ""));
  const initialize = exchange("POST", undefined, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: client, version: options.version ?? "1.0.0" },
    },
  });
  /** Reads an answer that is JSON or a stream of events. */
  const answers = (response: Response) =>
    response.headers.get("content-type")?.startsWith("application/json")
      ? Effect.promise(async () => [(await response.json()) as Record<string, unknown>])
      : readEvents(response);
  /** Opens the session's GET stream; yields a read of the first event it carries. */
  const listen = (sessionId: string) =>
    exchange("GET", sessionId).pipe(
      Effect.map((response) =>
        Effect.promise(async () => {
          const reader = response.body!.getReader();
          let text = "";
          while (!text.includes("\n\n")) {
            const chunk = await reader.read();
            if (chunk.done)
              throw new Error("The program closed the stream before the notification.");
            text += new TextDecoder().decode(chunk.value);
          }
          await reader.cancel();
          return JSON.parse(text.split("data: ")[1]!) as Record<string, unknown>;
        }),
      ),
    );
  return {
    host,
    exchange,
    open,
    initialize,
    answers,
    listen,
    failed: Deferred.await(failed),
    launched: () => launches,
    asked,
  };
});

const toolNames = (message: Record<string, unknown> | undefined) =>
  (message?.result as { tools: Array<{ name: string }> } | undefined)?.tools.map(
    (tool) => tool.name,
  );

describe("agents that list their tools again when told they changed", () => {
  it.live("Claude Code gets an answer while the program starts, then hears when it is ready", () =>
    Effect.gen(function* () {
      const { exchange, open, initialize, answers, listen } = yield* gated("claude-code");
      const opened = yield* initialize;
      const sessionId = opened.headers.get("mcp-session-id")!;
      const [handshake] = yield* readEvents(opened);
      expect(handshake?.result).toMatchObject({
        serverInfo: { name: "Gated" },
        capabilities: { tools: { listChanged: true } },
      });
      yield* exchange("POST", sessionId, { jsonrpc: "2.0", method: "notifications/initialized" });
      const early = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }).pipe(Effect.flatMap(answers));
      expect(toolNames(early[0])).toEqual([]);
      yield* open("list-open-1");
      const notice = yield* listen(sessionId);
      yield* open("init-open");
      expect(yield* notice).toMatchObject({
        method: "notifications/tools/list_changed",
      });
      const listed = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
      }).pipe(Effect.flatMap(answers));
      expect(toolNames(listed[0])).toEqual(["echo"]);
      const called = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "echo", arguments: {} },
      }).pipe(Effect.flatMap(answers));
      expect(textOf(called[0])).toBe("echoed");
    }).pipe(Effect.provide(layer)),
  );

  it.live("a program slow to list its tools every time still gets them listed", () =>
    Effect.gen(function* () {
      const { exchange, open, initialize, answers, listen } = yield* gated("opencode");
      const opened = yield* initialize;
      const sessionId = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      // Scient answered the handshake too; the program accepts it once its gate opens.
      const accepted = yield* listen(sessionId);
      yield* open("init-open");
      yield* accepted;
      const early = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }).pipe(Effect.flatMap(answers));
      expect(toolNames(early[0])).toEqual([]);
      const notice = yield* listen(sessionId);
      yield* open("list-open-1");
      expect(yield* notice).toMatchObject({
        method: "notifications/tools/list_changed",
      });
      // The program would answer this list late too (its gate stays shut): the kept one is used.
      const listed = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
      }).pipe(Effect.flatMap(answers));
      expect(toolNames(listed[0])).toEqual(["echo"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("a program's late refusal to start is recorded with its key hidden", () =>
    Effect.gen(function* () {
      const key = "sk-synthetic-7e1f";
      const { open, initialize, failed } = yield* gated("claude-code", {
        key,
        environment: { INIT_ERROR: `key ${key} was refused` },
      });
      yield* initialize.pipe(Effect.flatMap(readEvents));
      yield* open("init-open");
      const message = yield* failed;
      expect(message).toContain("could not start");
      expect(message).not.toContain(key);
    }).pipe(Effect.provide(layer)),
  );

  it.live("a later page of the tools list waits for the program's own answer", () =>
    Effect.gen(function* () {
      // Scient would answer at once if it answered later pages; the program answers only later.
      const { exchange, open, initialize, answers, listen } = yield* gated("opencode", {
        discoveryAnswerMs: 0,
      });
      const opened = yield* initialize;
      const sessionId = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      // Scient answered the handshake too; the program accepts it once its gate opens.
      const accepted = yield* listen(sessionId);
      yield* open("init-open");
      yield* accepted;
      const page = yield* exchange("POST", sessionId, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: { cursor: "page-2" },
      });
      yield* open("list-open-1");
      expect(toolNames((yield* answers(page))[0])).toEqual(["echo"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("Codex before 0.174, which does not list again, waits for the program's handshake", () =>
    Effect.gen(function* () {
      // Scient would answer at once if it answered for this Codex; the program answers only later.
      const { open, initialize } = yield* gated("codex-mcp-client", {
        discoveryAnswerMs: 0,
        version: "0.173.2",
      });
      const opened = yield* initialize;
      yield* open("init-open");
      const [handshake] = yield* readEvents(opened);
      expect(handshake?.result).toMatchObject({ serverInfo: { name: "gated-program" } });
    }).pipe(Effect.provide(layer)),
  );

  it.live("Codex 0.174 and later gets an answer while the program starts", () =>
    Effect.gen(function* () {
      const { initialize } = yield* gated("codex-mcp-client", { version: "0.174.0" });
      const [handshake] = yield* initialize.pipe(Effect.flatMap(readEvents));
      expect(handshake?.result).toMatchObject({ serverInfo: { name: "Gated" } });
    }).pipe(Effect.provide(layer)),
  );
});

describe("local sessions across process stops", () => {
  const unused = () => ({
    expired: () => Effect.succeed({ retry: false, message: "unused" } as const),
    stillExpired: Effect.succeed("unused"),
  });

  it.live("shares one new handshake after idle and tells the caller about lost state", () =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      let time = 0;
      const { host, startWrite, starts, writes } = yield* setup(unused).pipe(
        Effect.provideService(
          Clock.Clock,
          Object.assign(Object.create(clock) as Clock.Clock, {
            currentTimeMillisUnsafe: () => time,
          }),
        ),
      );
      time += 31 * 60_000;
      yield* host.sweepIdle;
      expect(host.running("con_site")).toBe(0);
      const results = yield* Effect.forEach(
        [2, 3],
        (id) => startWrite(id).pipe(Effect.flatMap(readEvents)),
        { concurrency: "unbounded" },
      );
      expect(results.map(([answer]) => textOf(answer))).toEqual(["written", "written"]);
      expect(JSON.stringify(results)).toContain("in-memory state");
      expect(yield* starts).toHaveLength(2);
      expect(yield* writes).toHaveLength(2);
    }).pipe(Effect.provide(layer)),
  );

  it.live("tells the caller about lost state after a crash between calls", () =>
    Effect.gen(function* () {
      const stopped = yield* Deferred.make<void>();
      const { startWrite, starts, post, sessionId } = yield* setup(unused, {
        onStopped: Deferred.succeed(stopped, undefined),
      });
      const [ping] = yield* readEvents(
        yield* post(sessionId, { jsonrpc: "2.0", id: 2, method: "ping" }),
      );
      // No call is running, so nothing reports the loss when the program dies.
      process.kill((ping!.result as { pid: number }).pid, "SIGKILL");
      yield* Deferred.await(stopped);
      const [next] = yield* readEvents(yield* startWrite(3));
      expect(textOf(next)).toBe("written");
      expect(JSON.stringify(next)).toContain("in-memory state was lost");
      const [after] = yield* readEvents(yield* startWrite(4));
      expect(JSON.stringify(after)).not.toContain("in-memory state");
      expect(yield* starts).toHaveLength(2);
    }).pipe(Effect.provide(layer)),
  );

  it.live.each(["Restart", "crash"])(
    "%s never retries an interrupted write and the next request works",
    (reason) =>
      Effect.gen(function* () {
        const { host, startWrite, writes, starts, post, sessionId } = yield* setup(unused);
        const writing = yield* startWrite(2, true, reason === "crash" ? 30 : undefined);
        if (reason === "Restart") {
          yield* readEvents(yield* post(sessionId, { jsonrpc: "2.0", id: 4, method: "ping" }));
          yield* host.stop("con_site", "Restarting.");
        }
        const [answer] = yield* readEvents(writing);
        expect(answer).toMatchObject({
          id: 2,
          error: { message: expect.stringContaining("outcome is unknown") },
        });
        expect(textOf((yield* readEvents(yield* startWrite(3)))[0])).toBe("written");
        expect(yield* starts).toHaveLength(2);
        expect(yield* writes).toHaveLength(2);
      }).pipe(Effect.provide(layer)),
  );

  it.live("reports a refused replay without sending the write, then retries with fresh setup", () =>
    Effect.gen(function* () {
      const { root, host, startWrite, writes, events } = yield* setup(unused);
      yield* host.stop("con_site", "Restarting.");
      const set = (value: string) =>
        Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "session"), value));
      yield* set("refuse");
      const refused = yield* startWrite(2);
      expect(yield* Effect.promise(() => refused.text())).toContain("bad setup");
      expect(events).toContainEqual(
        expect.objectContaining({ type: "failed", message: expect.stringContaining("bad setup") }),
      );
      expect(yield* writes).toEqual([]);
      yield* set("fresh");
      expect(textOf((yield* readEvents(yield* startWrite(3)))[0])).toBe("written");
      expect(yield* writes).toEqual(["write"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("reaps both the original and restarted process on scope close", () =>
    Effect.gen(function* () {
      const pid = yield* Effect.scoped(
        Effect.gen(function* () {
          const { host, post, sessionId } = yield* setup(unused);
          const ping = Effect.gen(function* () {
            const [answer] = yield* readEvents(
              yield* post(sessionId, { jsonrpc: "2.0", id: 2, method: "ping" }),
            );
            return (answer!.result as { pid: number }).pid;
          });
          const first = yield* ping;
          expect(processExists(first)).toBe(true);
          yield* host.stop("con_site", "Restarting.");
          expect(processExists(first)).toBe(false);
          const replacement = yield* ping;
          expect(processExists(replacement)).toBe(true);
          return replacement;
        }),
      );
      expect(processExists(pid)).toBe(false);
    }).pipe(Effect.provide(layer)),
  );

  it.live("reopens an evicted session within the eight process limit", () =>
    Effect.gen(function* () {
      const { host, post, startWrite, starts } = yield* setup(unused);
      for (let i = 0; i < 8; i++) {
        yield* readEvents(yield* post(undefined, { jsonrpc: "2.0", id: 1, method: "initialize" }));
      }
      expect(host.running("con_site")).toBe(8);
      expect(textOf((yield* readEvents(yield* startWrite(2)))[0])).toBe("written");
      expect(host.running("con_site")).toBe(8);
      expect(yield* starts).toHaveLength(10);
    }).pipe(Effect.provide(layer)),
  );

  it.live("cancels a sent call on POST abort, once, with its original id", () =>
    Effect.gen(function* () {
      const { post, sessionId, writes, startWrite } = yield* setup(unused);
      const writing = yield* Effect.scoped(
        Effect.gen(function* () {
          return yield* post(
            sessionId,
            {
              jsonrpc: "2.0",
              id: "a",
              method: "tools/call",
              params: { name: "write", arguments: { hang: true } },
            },
            yield* Effect.abortSignal,
          );
        }),
      );
      expect(yield* readEvents(writing)).toEqual([]);
      yield* readEvents(yield* startWrite(3));
      expect(yield* writes).toEqual(["write", "cancel a", "write"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("drops an aborted write before the shared start completes", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const { host, post, sessionId, restarted, startWrite, writes, starts } = yield* setup(
        unused,
        {
          beforeRestart: Deferred.await(gate),
        },
      );
      yield* host.stop("con_site", "Restarting.");
      const caller = yield* Scope.make();
      const signal = yield* Effect.abortSignal.pipe(Scope.provide(caller));
      const cancelled = yield* post(
        sessionId,
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "write", arguments: {} } },
        signal,
      ).pipe(Effect.forkChild);
      yield* Deferred.await(restarted).pipe(Effect.timeout("2 seconds"));
      const other = yield* startWrite(3).pipe(Effect.forkChild);
      yield* Scope.close(caller, Exit.void);
      yield* Deferred.succeed(gate, undefined);
      expect(yield* readEvents(yield* Fiber.join(cancelled))).toEqual([]);
      expect(textOf((yield* readEvents(yield* Fiber.join(other)))[0])).toBe("written");
      expect(yield* starts).toHaveLength(2);
      expect(yield* writes).toEqual(["write"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live.each(["claude-code", "pi"])(
    "%s gets a bounded startup and can retry the same session",
    (client) =>
      Effect.gen(function* () {
        const { host, initialize, open, exchange, failed, answers } = yield* gated(client, {
          startupMs: 400,
        });
        const opened = yield* initialize;
        const id = opened.headers.get("mcp-session-id")!;
        expect(yield* failed.pipe(Effect.timeout("2 seconds"))).toContain("timed out");
        const [answer] = yield* answers(opened);
        if (client === "pi") expect(answer?.error).toBeDefined();
        yield* open("init-open");
        const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } };
        // An agent that lists tools again also hears here that they may have changed.
        const called = yield* answers(yield* exchange("POST", id, call));
        expect(textOf(called.find((message) => message.id === 2))).toBe("echoed");
        expect(host.running("con_gated")).toBe(1);
      }).pipe(Effect.provide(layer)),
  );

  it.live("lets a first start take as long as downloading its packages does", () =>
    Effect.gen(function* () {
      // As if a minute passed at once: anything set to happen by then does, later things do not.
      const clock = yield* Clock.Clock;
      const minuteLater = Object.assign(Object.create(clock) as Clock.Clock, {
        sleep: (duration: Duration.Duration) =>
          Duration.toMillis(duration) <= 60_000 ? Effect.void : Effect.never,
      });
      const { host, initialize, open, answers } = yield* gated("pi", {
        startupMs: "default",
      }).pipe(Effect.provideService(Clock.Clock, minuteLater));
      yield* open("init-open");
      const [answer] = yield* answers(
        yield* initialize.pipe(Effect.provideService(Clock.Clock, minuteLater)),
      );
      expect(answer?.result).toBeDefined();
      expect(host.running("con_gated")).toBe(1);
    }).pipe(Effect.provide(layer)),
  );

  it.live("tells an agent that lists tools again when a restarted program may have others", () =>
    Effect.gen(function* () {
      const { host, initialize, open, exchange, listen, answers } = yield* gated("claude-code", {
        discoveryAnswerMs: 10_000,
      });
      yield* open("init-open");
      const opened = yield* initialize;
      const id = opened.headers.get("mcp-session-id")!;
      // The program itself never said its list can change.
      expect((yield* answers(opened))[0]?.result).toMatchObject({
        capabilities: { tools: { listChanged: true } },
      });
      const notice = yield* listen(id);
      yield* host.stop("con_gated", "Restarting.");
      const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } };
      expect(textOf((yield* answers(yield* exchange("POST", id, call)))[0])).toBe("echoed");
      expect(yield* notice).toMatchObject({ method: "notifications/tools/list_changed" });
    }).pipe(Effect.provide(layer)),
  );

  it.live("also stops a program that rejects the initial handshake immediately", () =>
    Effect.gen(function* () {
      const { host, initialize, answers, open, failed } = yield* gated("pi", {
        environment: { INIT_ERROR: "bad setup" },
      });
      yield* open("init-open");
      const [answer] = yield* answers(yield* initialize);
      expect(answer?.error).toMatchObject({ message: expect.stringContaining("bad setup") });
      expect(yield* failed.pipe(Effect.timeout("2 seconds"))).toContain("bad setup");
      expect(host.running("con_gated")).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("allows a late older protocol handshake and then calls the tool", () =>
    Effect.gen(function* () {
      const { initialize, open, exchange, listen, answers } = yield* gated("opencode", {
        environment: { VERSION: "2025-06-18" },
      });
      const opened = yield* initialize;
      const id = opened.headers.get("mcp-session-id")!;
      yield* answers(opened);
      const notice = yield* listen(id);
      yield* open("init-open");
      expect(yield* notice).toMatchObject({ method: "notifications/tools/list_changed" });
      const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } };
      expect(textOf((yield* answers(yield* exchange("POST", id, call)))[0])).toBe("echoed");
    }).pipe(Effect.provide(layer)),
  );
});

/**
 * Its tools are named by the text of TOOL_FILE, with commas between them; RESOURCES makes it offer
 * more than tools; FAIL makes it exit at once (`exit`) or refuse the handshake. Calling `crash`
 * ends it without an answer; `hang` is never answered. Another call answers with its process id.
 */
const NAMED_TOOL_SERVER = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.env.FAIL === "exit") process.exit(1);
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize" && process.env.FAIL)
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "refused" } }) + "\\n");
  else if (method === "initialize")
    send(id, { protocolVersion: "2025-11-25", serverInfo: { name: "named", version: "1" },
      capabilities: process.env.RESOURCES ? { tools: {}, resources: {} } : { tools: {} } });
  else if (method === "tools/list")
    send(id, { tools: readFileSync(process.env.TOOL_FILE, "utf8").split(",").map((name) =>
      ({ name, inputSchema: { type: "object" } })) });
  else if (method === "tools/call" && params.name === "crash") process.exit(1);
  else if (method === "tools/call" && params.name === "hang") return;
  else if (method === "tools/call") send(id, { content: [{ type: "text", text: String(process.pid) }] });
});
`;

describe("remembered tools", () => {
  const remembering = Effect.gen(function* () {
    const root = yield* scratch;
    const toolFile = NodePath.join(root, "tool");
    const name = (tool: string) => Effect.promise(() => NodeFSP.writeFile(toolFile, tool));
    yield* name("first");
    yield* Effect.promise(() =>
      NodeFSP.writeFile(NodePath.join(root, "named.mjs"), NAMED_TOOL_SERVER),
    );
    const clock = yield* Clock.Clock;
    let time = clock.currentTimeMillisUnsafe();
    const movable = Object.assign(Object.create(clock) as Clock.Clock, {
      currentTimeMillisUnsafe: () => time,
    });
    const events: LocalConnectorEvent[] = [];
    let onStopped: Effect.Effect<unknown> = Effect.void;
    const host = yield* makeLocalConnectorHost({
      stateDir: root,
      onEvent: (event) =>
        Effect.suspend(() => {
          events.push(event);
          return event.type === "stopped" ? Effect.asVoid(onStopped) : Effect.void;
        }),
    }).pipe(Effect.provideService(Clock.Clock, movable));
    /** One chat: it connects, reads the tools and returns a way to call one. */
    const chat = Effect.fn("chat")(function* (
      environment: Record<string, string> = {},
      startWithEveryChat = false,
      agent: {
        readonly client?: string;
        readonly providerSessionId?: string;
        readonly keysCurrent?: Effect.Effect<boolean>;
      } = {},
    ) {
      let id = 0;
      let session: string | undefined;
      const identity = {
        connectorId: "con_named",
        displayName: "Named",
        providerSessionId: agent.providerSessionId,
      };
      const start = Effect.succeed({
        launch: {
          executable: process.execPath,
          args: [NodePath.join(root, "named.mjs")],
          shell: false,
          cwd: root,
          environment: { TOOL_FILE: toolFile, ...environment },
        },
        credentials: credentialSet([]),
        catalogInputs: [environment],
        startWithEveryChat,
        ...(agent.keysCurrent === undefined ? {} : { keysCurrent: agent.keysCurrent }),
      });
      /** Sends a request; yields a read of its answer once the program has the request. */
      const begin = (method: string, params: object = {}) => {
        const sent = ++id;
        return host
          .exchange(
            identity,
            {
              method: "POST",
              sessionId: session,
              body: encode({ jsonrpc: "2.0", id: sent, method, params }),
              signal: openSignal(),
            },
            start,
          )
          .pipe(
            Effect.provideService(Clock.Clock, movable),
            Effect.tap((response) =>
              Effect.sync(() => void (session ??= response.headers.get("mcp-session-id")!)),
            ),
            Effect.map((response) =>
              response.headers.get("content-type")?.startsWith("application/json")
                ? Effect.promise(async () => (await response.json()) as Record<string, unknown>)
                : readEvents(response).pipe(Effect.map((all) => all.find((m) => m.id === sent))),
            ),
          );
      };
      const send = (method: string, params: object = {}) => Effect.flatten(begin(method, params));
      yield* send("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        ...(agent.client === undefined ? {} : { clientInfo: { name: agent.client } }),
      });
      const tools = toolNames(yield* send("tools/list"));
      /** Everything Scient sent on the chat's stream for notices, from opening it to closing it. */
      const notices = Effect.gen(function* () {
        const listening = yield* Scope.make();
        const signal = yield* Effect.abortSignal.pipe(Scope.provide(listening));
        const stream = yield* host.exchange(
          identity,
          { method: "GET", sessionId: session, body: undefined, signal },
          start,
        );
        yield* Scope.close(listening, Exit.void);
        return yield* readEvents(stream);
      });
      return { tools, begin, send, notices, call: send("tools/call", { name: "first" }) };
    });
    return {
      host,
      name,
      chat,
      later: (ms: number) => (time += ms),
      changes: () => events.filter((event) => event.type === "tools-changed").length,
      /** Runs as part of every stop from now on, before the stop is done. */
      whenStopped: (effect: Effect.Effect<unknown>) => void (onStopped = effect),
    };
  });

  it.live("counts only another list as a change, and tells a chat that keeps the old one", () =>
    Effect.gen(function* () {
      const { chat, name, later, changes, host } = yield* remembering;
      yield* chat();
      const reader = yield* chat();
      expect(host.running("con_named")).toBe(1);
      // Out of date, then started with another session value: the tools are the same.
      later(5 * 60 * 60_000);
      yield* chat();
      yield* chat({ SESSION: "rotated" });
      expect(changes()).toBe(0);
      yield* name("second");
      expect((yield* chat({ SESSION: "again" })).tools).toEqual(["second"]);
      expect(changes()).toBe(1);
      // This chat never lists again, so one of its first answers says so, once.
      const answers = [yield* reader.call, yield* reader.call, yield* reader.call];
      expect(JSON.stringify(answers).split("tools changed")).toHaveLength(2);
    }).pipe(Effect.provide(layer)),
  );

  it.live("takes the same tools listed in another order for no change", () =>
    Effect.gen(function* () {
      const { chat, name, later, changes } = yield* remembering;
      yield* name("first,second");
      expect((yield* chat()).tools).toEqual(["first", "second"]);
      // Out of date, so the next chat starts the program, which lists them the other way round.
      later(5 * 60 * 60_000);
      yield* name("second,first");
      expect((yield* chat()).tools).toEqual(["second", "first"]);
      // regression: each such start counted as a change and reissued every chat's agent setup.
      expect(changes()).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("starts no copy for a chat that never used the program when another chat's crashes", () =>
    Effect.gen(function* () {
      const { chat, host, name, changes } = yield* remembering;
      const crashing = yield* chat();
      // Answered from what was remembered: this chat has no copy of its own.
      const idle = yield* chat({}, false, { client: "claude-code" });
      expect(host.running("con_named")).toBe(1);
      expect(yield* crashing.send("tools/call", { name: "crash" })).toMatchObject({
        error: { message: expect.stringContaining("outcome is unknown") },
      });
      // regression: the idle chat was told its tools changed, so its agent listed them again,
      // which started a copy that nothing ever called.
      expect(yield* idle.notices).toEqual([]);
      expect(host.running("con_named")).toBe(0);
      // regression: the crash left nothing to compare with and no record of the idle chat, so
      // other tools found by a new chat counted as no change and the idle chat never heard.
      yield* name("second");
      expect((yield* chat()).tools).toEqual(["second"]);
      expect(changes()).toBe(1);
      expect(yield* idle.notices).toMatchObject([{ method: "notifications/tools/list_changed" }]);
    }).pipe(Effect.provide(layer)),
  );

  it.live.each(["exit", "refuse"])(
    "still sees other tools after a crash when a chat in between could not start it (%s)",
    (failure) =>
      Effect.gen(function* () {
        const { chat, name, changes } = yield* remembering;
        const crashing = yield* chat();
        const idle = yield* chat({}, false, { client: "claude-code" });
        yield* crashing.send("tools/call", { name: "crash" });
        yield* name("second");
        expect((yield* chat({ FAIL: failure })).tools).toBeUndefined();
        expect((yield* chat()).tools).toEqual(["second"]);
        // regression: the start that failed used up what the next list is compared with.
        expect(changes()).toBe(1);
        expect(yield* idle.notices).toMatchObject([{ method: "notifications/tools/list_changed" }]);
      }).pipe(Effect.provide(layer)),
  );

  it.live("tells a chat answered from memory of a Restart after another chat's copy crashed", () =>
    Effect.gen(function* () {
      const { chat, host } = yield* remembering;
      const crashing = yield* chat();
      const idle = yield* chat({}, false, { client: "claude-code" });
      yield* crashing.send("tools/call", { name: "crash" });
      yield* host.stop("con_named", "Restarting.");
      // regression: the crash dropped the idle chat's record, so the Restart passed it by.
      expect(yield* idle.notices).toMatchObject([{ method: "notifications/tools/list_changed" }]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("stops the programs of a chat whose provider session ended, also one kept running", () =>
    Effect.gen(function* () {
      const { chat, host, later } = yield* remembering;
      const ended = yield* chat({}, true, { providerSessionId: "ended" });
      const open = yield* chat({}, true, { providerSessionId: "open" });
      const check = yield* chat({}, true);
      const pid = Number(textOf(yield* ended.call));
      const [openPid, checkPid] = [textOf(yield* open.call), textOf(yield* check.call)];
      // regression: the idle sweep leaves these alone, and nothing else stopped them.
      later(31 * 60_000);
      yield* host.sweepIdle;
      expect(processExists(pid)).toBe(true);
      const waiting = yield* ended.begin("tools/call", { name: "hang" });
      yield* host.endProviderSession("ended");
      expect(processExists(pid)).toBe(false);
      expect(yield* waiting).toMatchObject({
        error: { message: expect.stringContaining("was closed. The call's outcome is unknown") },
      });
      // Another chat's copy and one with no provider session (a check) run on.
      expect([textOf(yield* open.call), textOf(yield* check.call)]).toEqual([openPid, checkPid]);
      expect(host.running("con_named")).toBe(2);
    }).pipe(Effect.provide(layer)),
  );

  it.live("stops an ended provider session's programs together, not one after the other", () =>
    Effect.gen(function* () {
      const { chat, host, whenStopped } = yield* remembering;
      yield* chat({}, true, { providerSessionId: "ended" });
      yield* chat({}, true, { providerSessionId: "ended" });
      // Each stop is done only once both programs are down: in turn, the first waits for ever.
      let stopped = 0;
      const both = yield* Deferred.make<void>();
      whenStopped(
        Effect.suspend(() =>
          ++stopped === 2 ? Deferred.succeed(both, undefined) : Deferred.await(both),
        ),
      );
      // regression: a program slow to stop held up the next, and with it the chat's new credential.
      const ended = yield* host.endProviderSession("ended").pipe(Effect.timeoutOption("2 seconds"));
      expect(Option.isSome(ended)).toBe(true);
      expect(host.running("con_named")).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("starts nothing for a chat whose session ended while its request was waiting", () =>
    Effect.gen(function* () {
      const { chat, host, whenStopped } = yield* remembering;
      yield* chat();
      // A request that finds its keys changed, which Scient is still checking when the chat ends.
      const checking = yield* Deferred.make<void>();
      const checked = yield* Deferred.make<boolean>();
      let keys: Effect.Effect<boolean> = Effect.succeed(true);
      const reader = yield* chat({}, false, {
        providerSessionId: "reader",
        keysCurrent: Effect.suspend(() => keys),
      });
      keys = Deferred.succeed(checking, undefined).pipe(Effect.andThen(Deferred.await(checked)));
      const listing = yield* reader.send("tools/list").pipe(Effect.forkChild);
      yield* Deferred.await(checking);
      yield* host.endProviderSession("reader");
      yield* Deferred.succeed(checked, false);
      // regression: the request went on to start a copy for a session nothing could reach or stop.
      expect(yield* Fiber.join(listing)).toMatchObject({
        error: { message: expect.stringContaining("was closed") },
      });
      expect(host.running("con_named")).toBe(1);

      // A new chat, kept waiting while the oldest of 4,096 sessions stops to make room for it.
      yield* Effect.forEach(Array.from({ length: MAX_BINDINGS - 1 }), () => chat(), {
        discard: true,
      });
      const stopping = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      whenStopped(
        Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Deferred.await(stopped))),
      );
      const opening = yield* chat({}, true, { providerSessionId: "newcomer" }).pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(stopping);
      yield* host.endProviderSession("newcomer");
      yield* Deferred.succeed(stopped, undefined);
      expect((yield* Fiber.join(opening)).tools).toBeUndefined();
      expect(host.running("con_named")).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.live("stops an idle program that offers more than tools, unless it was asked to stay", () =>
    Effect.gen(function* () {
      const { chat, later, host } = yield* remembering;
      yield* chat({ RESOURCES: "1" });
      yield* chat({}, true);
      later(31 * 60_000);
      yield* host.sweepIdle;
      expect(host.running("con_named")).toBe(1);
    }).pipe(Effect.provide(layer)),
  );
});

describe("a scheduled run's own program", () => {
  it.live("a second run waiting on a start gets its own sign-in", () =>
    Effect.gen(function* () {
      const preparing = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      let hold = false;
      const { host, exchange, open, initialize, answers, listen, launched, asked } = yield* gated(
        "pi",
        {
          beforeStart: Effect.suspend(() =>
            hold
              ? Deferred.succeed(preparing, undefined).pipe(Effect.andThen(Deferred.await(ready)))
              : Effect.void,
          ),
        },
      );
      yield* open("init-open");
      const opened = yield* initialize;
      const id = opened.headers.get("mcp-session-id")!;
      yield* answers(opened);
      yield* host.stop("con_gated", "Restarting.");
      hold = true;
      const call = (n: number, run: string) =>
        exchange(
          "POST",
          id,
          { jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "echo" } },
          run,
        ).pipe(Effect.flatMap(answers));
      const first = yield* call(2, "first").pipe(Effect.forkChild);
      yield* Deferred.await(preparing);
      const second = yield* call(3, "second").pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(ready, undefined);
      yield* Fiber.join(first);
      expect(textOf((yield* Fiber.join(second)).find((m) => m.id === 3))).toBe("echoed");
      expect(launched()).toBe(3);
      const told = yield* listen(id);
      yield* exchange("POST", id, { jsonrpc: "2.0", method: "notifications/ask" }, "second");
      expect(yield* told).toMatchObject({ method: "notifications/told" });
      expect(asked).toEqual(["second"]);
    }).pipe(Effect.provide(layer)),
  );

  it.live(
    "revocation while another run waits for the old copy to stop prevents a replacement",
    () =>
      Effect.gen(function* () {
        const stopping = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        const { host, exchange, open, initialize, answers, launched } = yield* gated("pi", {
          onStopped: Deferred.succeed(stopping, undefined).pipe(
            Effect.andThen(Deferred.await(stopped)),
          ),
        });
        yield* open("init-open");
        const opened = yield* initialize;
        const id = opened.headers.get("mcp-session-id")!;
        yield* answers(opened);
        const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo" } };
        const waiting = yield* exchange("POST", id, call, "other").pipe(
          Effect.flatMap(answers),
          Effect.forkChild,
        );
        yield* Deferred.await(stopping);
        yield* host.endProviderSession("provider");
        yield* Deferred.succeed(stopped, undefined);
        expect(yield* Fiber.join(waiting)).toMatchObject([
          { error: { message: expect.stringContaining("was closed") } },
        ]);
        expect(launched()).toBe(1);
        expect(host.running("con_gated")).toBe(0);
      }).pipe(Effect.provide(layer)),
  );

  it.live("a program started for another run never serves this one", () =>
    Effect.gen(function* () {
      // No time decides here: this agent's discovery is never answered for the program.
      const { exchange, open, initialize, answers, listen, launched, asked } = yield* gated("pi");
      const run = "a task's run";
      const call = { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "echo" } };
      yield* open("init-open");
      yield* open("list-open-1");
      const opened = yield* initialize;
      const sessionId = opened.headers.get("mcp-session-id")!;
      yield* readEvents(opened);
      // The run's notification is not the chat's program's to act on: it asks Scient nothing.
      yield* exchange("POST", sessionId, { jsonrpc: "2.0", method: "notifications/ask" }, run);
      const chat = yield* exchange("POST", sessionId, call).pipe(Effect.flatMap(answers));
      expect(textOf(chat.find(({ id }) => id === 5))).toBe("echoed");
      expect(asked).toEqual([]);
      expect(launched()).toBe(1);
      // regression: the run's call went to the chat's program, which holds the chat's session.
      const ran = yield* exchange("POST", sessionId, { ...call, id: 6 }, run).pipe(
        Effect.flatMap(answers),
      );
      expect(textOf(ran.find(({ id }) => id === 6))).toBe("echoed");
      expect(launched()).toBe(2);
      // What the run's own program asks for is read as the run.
      const told = yield* listen(sessionId);
      yield* exchange("POST", sessionId, { jsonrpc: "2.0", method: "notifications/ask" }, run);
      expect(yield* told).toMatchObject({ method: "notifications/told" });
      expect(asked).toEqual([run]);
    }).pipe(Effect.provide(layer)),
  );
});
