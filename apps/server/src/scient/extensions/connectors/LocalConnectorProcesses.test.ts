// @effect-diagnostics nodeBuiltinImport:off -- Runs small stdio programs from a scratch folder.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";

import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import { credentialSet } from "./ConnectorRedaction.ts";
import {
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
appendFileSync(process.env.STARTS_FILE, "start\\n");
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25",
      capabilities: { tools: {} }, serverInfo: { name: "site", version: "1" } } });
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
  hostOptions: { readonly inFlightGraceMs?: number; readonly program?: string } = {},
) {
  const root = yield* scratch;
  if (hostOptions.program !== undefined) {
    const program = hostOptions.program;
    yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "server.mjs"), program));
  }
  const events: LocalConnectorEvent[] = [];
  const host = yield* makeLocalConnectorHost({
    onEvent: (event) => Effect.sync(() => void events.push(event)),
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
  );
  const handler = signIn(root);
  const post = (sessionId: string | undefined, message: unknown) =>
    host.exchange(
      identity,
      {
        method: "POST",
        sessionId,
        body: encode(message),
        signal: openSignal(),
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
  return { host, call, callTool, post, sessionId, startWrite, writes, starts, events, restarted };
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

  it.live("says when the site needs the person, and keeps the process", () =>
    Effect.gen(function* () {
      const { call, starts, host } = yield* setup(() => ({
        expired: () =>
          Effect.succeed({ retry: false, message: "site.test needs you to sign in" } as const),
        stillExpired: Effect.succeed("still"),
      }));
      expect(textOf((yield* call(2))[0])).toBe("site.test needs you to sign in");
      expect(yield* starts).toEqual(["start"]);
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
        expect(yield* writes).toEqual(["write"]);
        yield* host.stop("con_site", "done");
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
  it.live("names the error, not Node's version banner after it", () =>
    Effect.gen(function* () {
      const root = yield* scratch;
      const events: LocalConnectorEvent[] = [];
      const host = yield* makeLocalConnectorHost({
        onEvent: (event) => Effect.sync(() => void events.push(event)),
      });
      const start = Effect.succeed({
        launch: {
          executable: process.execPath,
          args: [NodePath.join(root, "missing.mjs")],
          shell: false,
          cwd: root,
          environment: {},
        },
        credentials: credentialSet([]),
      });
      const response = yield* host.exchange(
        { connectorId: "con_broken", displayName: "Broken" },
        {
          method: "POST",
          sessionId: undefined,
          body: encode({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t" } },
          }),
          signal: openSignal(),
        },
        start,
      );
      const [answer] = yield* readEvents(response);
      const message = (answer as { error?: { message: string } } | undefined)?.error?.message;
      const failed = events.find((event) => event.type === "failed");
      expect(failed).toMatchObject({ type: "failed" });
      expect((failed as { message: string }).message).toMatch(
        /^Broken could not start: Error: Cannot find module/u,
      );
      expect(message ?? (failed as { message: string }).message).not.toContain("Node.js v");
    }).pipe(Effect.provide(layer)),
  );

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

describe("local host places", () => {
  /** A host for the site program, whose starts can be held until several are being prepared. */
  const placesHost = Effect.fn("placesHost")(function* (
    options: { readonly slowExit?: boolean } = {},
  ) {
    const root = yield* scratch;
    if (options.slowExit === true) {
      // Told to stop, it says so and exits only once the test lets it.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(root, "server.mjs"),
          `${SITE_SERVER}
import { existsSync, writeFileSync } from "node:fs";
process.on("SIGTERM", () => {
  writeFileSync(process.env.EXIT_FILE + ".asked", "");
  setInterval(() => { if (existsSync(process.env.EXIT_FILE)) process.exit(0); }, 10);
});
`,
        ),
      );
    }
    const host = yield* makeLocalConnectorHost({ onEvent: () => Effect.void });
    /** Done when a program was told to stop: it marks it in its folder. */
    const terminating = Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          const watcher = NodeFS.watch(root, (_event, name) => {
            if (name !== "exit.asked") return;
            watcher.close();
            resolve();
          });
          if (NodeFS.existsSync(NodePath.join(root, "exit.asked"))) {
            watcher.close();
            resolve();
          }
        }),
    );
    const identity = { connectorId: "con_places", displayName: "Places" };
    let holding = 0;
    let preparing = 0;
    const allPreparing = yield* Deferred.make<void>();
    const start = Effect.gen(function* () {
      if (holding > 0) {
        preparing += 1;
        if (preparing === holding) yield* Deferred.succeed(allPreparing, undefined);
        yield* Deferred.await(allPreparing);
      }
      return {
        launch: {
          executable: process.execPath,
          args: [NodePath.join(root, "server.mjs")],
          shell: false,
          cwd: root,
          environment: {
            SESSION_FILE: NodePath.join(root, "session"),
            STARTS_FILE: NodePath.join(root, "starts"),
            WRITES_FILE: NodePath.join(root, "writes"),
            EXIT_FILE: NodePath.join(root, "exit"),
          },
        },
        credentials: credentialSet([]),
      };
    });
    const post = (
      sessionId: string | undefined,
      message: unknown,
      flags: { readonly spare?: boolean; readonly claim?: boolean } = {},
    ) =>
      host.exchange(
        identity,
        { method: "POST", sessionId, body: encode(message), signal: openSignal(), ...flags },
        start,
      );
    const open = Effect.fn("open")(function* (flags: { readonly spare?: boolean } = {}) {
      const opened = yield* post(
        undefined,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        flags,
      );
      yield* readEvents(opened);
      return opened.headers.get("mcp-session-id")!;
    });
    const alive = (sessionId: string) =>
      post(sessionId, []).pipe(Effect.map((answer) => answer.status === 202));
    return {
      host,
      identity,
      post,
      open,
      alive,
      terminating,
      letExit: Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "exit"), "")),
      holdNext: (count: number) => {
        holding = count;
      },
    };
  });

  it.live("never runs more programs than its limit when starts are prepared together", () =>
    Effect.gen(function* () {
      const places = yield* placesHost();
      for (let chat = 0; chat < 7; chat += 1) yield* places.open();
      // Two starts are prepared at once with one place left.
      places.holdNext(2);
      yield* Effect.all([places.open(), places.open()], { concurrency: "unbounded" });
      // regression: both saw the free place before either took it, so nine ran.
      expect(places.host.running(places.identity.connectorId)).toBe(8);
    }).pipe(Effect.provide(layer)),
  );

  it.live("gives up an unused spare before a chat's program, until a chat claims it", () =>
    Effect.gen(function* () {
      const places = yield* placesHost();
      const chats: Array<string> = [];
      for (let chat = 0; chat < 7; chat += 1) chats.push(yield* places.open());
      // A spare started last, whose own handshake and catalog keep it a spare.
      const spare = yield* places.open({ spare: true });
      for (const message of [
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "scient-start", method: "tools/list" },
      ]) {
        yield* readEvents(yield* places.post(spare, message, { spare: true }));
      }
      // A chat's start at the limit stops the spare, not the oldest chat.
      yield* places.open();
      // regression: the spare's own requests made it a chat's, so the oldest chat was stopped.
      expect(yield* places.alive(spare)).toBe(false);
      expect(yield* places.alive(chats[0]!)).toBe(true);

      // At the limit a spare is not started at all; with a place free, a claimed spare is a
      // chat's program like any other.
      expect(yield* places.open({ spare: true }).pipe(Effect.flatMap(places.alive))).toBe(false);
      yield* places.host.exchange(
        places.identity,
        { method: "DELETE", sessionId: chats[1]!, body: undefined, signal: openSignal() },
        Effect.die("not started"),
      );
      const claimed = yield* places.open({ spare: true });
      expect(yield* places.alive(claimed)).toBe(true);
      yield* places.post(claimed, [], { claim: true });
      yield* places.open();
      expect(yield* places.alive(claimed)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );

  it.live(
    "keeps the place it frees for the start that asked, while the stopped program exits",
    () =>
      Effect.gen(function* () {
        const places = yield* placesHost({ slowExit: true });
        const chats: Array<string> = [];
        for (let chat = 0; chat < 8; chat += 1) chats.push(yield* places.open());
        // A chat's start at the limit stops the oldest chat, which takes its time to exit.
        const starting = yield* places.open().pipe(Effect.forkChild);
        yield* places.terminating;
        // regression: a spare took the place while it was being freed, and the start then stopped
        // another chat.
        const spare = yield* places.post(
          undefined,
          { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
          { spare: true },
        );
        expect(spare.headers.get("mcp-session-id")).toBeNull();
        yield* places.letExit;
        yield* Fiber.join(starting);
        for (const chat of chats.slice(1)) expect(yield* places.alive(chat)).toBe(true);
        expect(places.host.running(places.identity.connectorId)).toBe(8);
      }).pipe(Effect.provide(layer)),
  );

  it.live("stops a program whose start is cancelled once it runs, before its answer", () =>
    Effect.gen(function* () {
      const root = yield* scratch;
      let cancelAtStart = true;
      const host = yield* makeLocalConnectorHost({
        // Cancels the request at the host's own milestone: the program runs, unanswered.
        onEvent: (event) =>
          Effect.sync(() => {
            if (event.type !== "started" || !cancelAtStart) return;
            cancelAtStart = false;
            Fiber.getCurrent()?.interruptUnsafe();
          }),
      });
      const identity = { connectorId: "con_cancelled", displayName: "Cancelled" };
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
      const opening = yield* host
        .exchange(
          identity,
          {
            method: "POST",
            sessionId: undefined,
            body: encode({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
            signal: openSignal(),
          },
          launch,
        )
        .pipe(Effect.forkChild);
      yield* Fiber.await(opening);
      // regression: the program kept running with no session handed out to stop it.
      expect(host.running(identity.connectorId)).toBe(0);
    }).pipe(Effect.provide(layer)),
  );
});
