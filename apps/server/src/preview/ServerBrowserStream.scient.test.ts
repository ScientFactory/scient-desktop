import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { AuthSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { WebSocket as OriginSocket } from "undici";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { makeSignInAttempts } from "../scient/accounts/agent/signInAttempts.ts";
import { ServerBrowser, type ServerBrowserViewerOutput } from "./ServerBrowser.ts";
import { routeLayer } from "./ServerBrowserStream.ts";

const typed = { type: "text", text: "synthetic input" };
const frame = new Uint8Array([255, 216, 255, 217]);
const proof = (key: string) => ({ type: "privateSignIn", key });

const fixture = Effect.gen(function* () {
  const attempts = makeSignInAttempts();
  const signIns = attempts.privateSignIns;
  const job = {
    threadId: ThreadId.make("thread"),
    runId: RunId.make("run"),
    storeId: "store",
    self: "123@s.whatsapp.net",
  };
  const device = { sessionId: "owner", proofKeyThumbprint: "trusted-test-device" };
  let sessionId = device.sessionId;
  let duringAuth: Effect.Effect<void> = Effect.void;
  const inputs: unknown[] = [];
  const accepted = Promise.withResolvers<void>();
  let attachments = 0;
  const browser = Layer.mock(ServerBrowser, {
    attachViewer: () =>
      Effect.gen(function* () {
        attachments++;
        const output = yield* Queue.make<ServerBrowserViewerOutput>();
        yield* Queue.offerAll(output, [
          { _tag: "clipboard", text: "sample" },
          { _tag: "fileChooser", id: "picker", multiple: false, accept: "" },
          { _tag: "download", id: "file", fileName: "test.pdf", sizeBytes: 1 },
          { _tag: "popup", tabId: "other" },
          { _tag: "frame", data: frame, ack: Effect.void },
        ]);
        return {
          output,
          input: (value: unknown) =>
            Effect.sync(() => {
              inputs.push(value);
              if (value && typeof value === "object" && "type" in value && value.type === "text")
                accepted.resolve();
            }),
          setPaused: () => Effect.void,
          setFrameCap: () => Effect.void,
        };
      }),
    openDownload: () => Effect.die("private download reached the browser"),
    answerFileChooser: () => Effect.die("private upload reached the browser"),
  });
  const services = yield* Layer.build(
    HttpRouter.serve(
      routeLayer.pipe(
        Layer.provide(browser),
        Layer.provide(Layer.mock(AccountsService, { signInAttempts: Effect.succeed(attempts) })),
        Layer.provide(NodeHttpPlatform.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
      { disableListenLog: true },
    ).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provide(
        Layer.mock(SessionStore, {
          cookieName: "test",
          legacyCookieName: undefined,
          awaitInvalidation: () => Effect.never,
        }),
      ),
      Layer.provide(
        Layer.mock(EnvironmentAuth, {
          authenticateWebSocketUpgrade: () =>
            duringAuth.pipe(
              Effect.as({
                sessionId: AuthSessionId.make(sessionId),
                subject: "test",
                method: "bearer-access-token",
                scopes: [AuthOrchestrationReadScope, AuthPreviewOperateScope],
              }),
            ),
        }),
      ),
    ),
  );
  const base =
    HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address) +
    "/api/preview-stream";
  const query = "?threadId=thread&tabId=tab&wsTicket=test";
  const connect = Effect.fn("test.connect")(function* (
    first?: unknown,
    extra = "",
    input: unknown[] = [],
    guest = false,
  ) {
    const url =
      base.replace(/^http/u, "ws") + "/ws" + query + (first ? "&privateSignIn=1" : "") + extra;
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() =>
        guest
          ? (new OriginSocket(url.replace("&wsTicket=test", "") + "&guestSignIn=1", {
              headers: { origin: new URL(base).origin.replace("http:", "https:") },
            }) as unknown as WebSocket)
          : new WebSocket(url),
      ),
      (ws) => Effect.sync(() => ws.close()),
    );
    const events: string[] = [];
    // The first frame or the close code is a barrier for all preceding messages.
    const result = Promise.withResolvers<Uint8Array | number>();
    const closed = Promise.withResolvers<void>();
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      if (first) socket.send(JSON.stringify(first));
      for (const message of input) socket.send(JSON.stringify(message));
    });
    socket.addEventListener("message", ({ data }) => {
      if (typeof data === "string") events.push(JSON.parse(data).type);
      else if (data.byteLength > 0) result.resolve(new Uint8Array(data));
    });
    socket.addEventListener("close", ({ code }) => {
      result.resolve(code);
      closed.resolve();
    });
    return {
      events,
      result: yield* Effect.promise(() => result.promise),
      closed: Effect.promise(() => closed.promise),
    };
  });
  const claim = Effect.gen(function* () {
    signIns.jobs([job]);
    const tab = signIns.protect({
      threadId: job.threadId,
      tabId: PreviewTabId.make("tab"),
      job,
      profileName: "profile",
      permitted: Effect.succeed(true),
    });
    tab.show("first", "example.invalid", (yield* Clock.currentTimeMillis) + 60_000);
    const [invite] = yield* signIns.invitations(job);
    const locator = new URL(invite!.url).hash.slice(1);
    const take = signIns.access({ action: "claim", locator }, device).pipe(
      Effect.map((status) => {
        if (status.state !== "claimed") throw new Error("Expected a claimed sign-in");
        return proof(status.viewerKey);
      }),
    );
    return {
      locator,
      job,
      invitationId: invite!.id,
      take,
      release: signIns.access({ action: "release", locator }, device),
      finish: tab.finish,
    };
  });
  const client = Context.get(services, HttpClient.HttpClient);
  return {
    claim,
    base,
    client,
    protectDuringAuth: () => {
      // Both checks of the tab alone would say ordinary. The lease must remember the change.
      duringAuth = Effect.map(claim, ({ finish }) => finish());
    },
    connect,
    signIns,
    inputs,
    accepted: Effect.promise(() => accepted.promise),
    changeSession: (id: string) => {
      sessionId = id;
    },
    attachments: () => attachments,
    download: client.get("/api/preview-stream/download" + query + "&id=file"),
    upload: client.post("/api/preview-stream/upload" + query + "&chooser=picker", {
      body: HttpBody.formDataRecord({ file: new File(["sample"], "sample.txt") }),
    }),
  };
});

it.effect("limits a ticketless link to the approved guest on this HTTPS origin", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const { locator, job, invitationId, finish } = yield* f.claim;
    const origin = new URL(f.base).origin.replace("http:", "https:");
    const post = (action: string, from = origin, browserKey = "a".repeat(43)) =>
      Effect.gen(function* () {
        const response = yield* f.client.post("/api/preview-stream/sign-in", {
          headers: { origin: from },
          body: HttpBody.jsonUnsafe({ action, browserKey, locator }),
        });
        if (response.status !== 200) return { status: response.status };
        expect(response.headers["cache-control"]).toBe("no-store");
        return (yield* response.json) as { state: string; code?: string; viewerKey?: string };
      });
    expect(yield* post("claim", "https://other.example")).toEqual({ status: 403 });
    expect(yield* post("claim", origin, "short")).toEqual({ status: 400 });
    expect(yield* post("inspect")).toMatchObject({ state: "pending" });
    const result = yield* post("claim");
    if (!("code" in result) || !result.code) throw new Error("Missing approval");
    expect(yield* f.signIns.approve(job, result.code, invitationId)).toBe(true);
    const guest = yield* post("claim");
    if (!("viewerKey" in guest) || !guest.viewerKey) throw new Error("Missing viewer");
    expect(typeof (yield* f.connect(proof("w".repeat(43)), "", [], true)).result).toBe("number");
    const live = yield* f.connect(proof(guest.viewerKey), "", [typed], true);
    expect(live.result).toEqual(frame);
    yield* f.accepted;
    expect(live.events).toEqual(["frameCapSupported"]);
    finish();
    yield* live.closed;
    expect(yield* post("inspect")).toEqual({ state: "unavailable" });
  }),
);

it.effect("requires a claimed session and the first-message proof before any private frame", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const key = yield* (yield* f.claim).take;
    for (const viewer of [
      yield* f.connect(),
      yield* f.connect({ type: "ack" }),
      yield* f.connect(proof("x".repeat(43))),
      yield* f.connect(key, "&interactive=false"),
    ]) {
      expect(viewer.result).toBe(4404);
      expect(viewer.events).toEqual([]);
    }
    f.changeSession("another");
    expect((yield* f.connect(key)).result).toBe(4404);
    expect(f.attachments()).toBe(0);
    f.changeSession("owner");
    const temporary = { type: "takeControl", temporary: true };
    const viewer = yield* f.connect(key, "", [
      { type: "navigate", url: "https://example.invalid/other" },
      { type: "history", delta: -1 },
      { type: "reload" },
      { type: "takeControl" },
      { type: "upload" },
      { type: "download" },
      { type: "clipboard" },
      temporary,
      typed,
    ]);
    expect(viewer.result).toEqual(frame);
    expect(viewer.events).toEqual(["frameCapSupported"]);
    yield* f.accepted;
    expect(f.inputs).toEqual([temporary, typed]);
    expect((yield* f.download).status).toBe(404);
    expect((yield* f.upload).status).toBe(404);
  }),
);

it.effect.each(["download", "upload"] as const)(
  "blocks %s if the tab becomes private during authentication",
  (action) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.protectDuringAuth();
      expect((yield* f[action]).status).toBe(404);
      expect(f.signIns.protected("tab")).toBe(false);
    }),
);

it.effect("closes an active private viewer at expiry without waiting for another request", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const key = yield* (yield* f.claim).take;
    const viewer = yield* f.connect(key);
    expect(viewer.result).toEqual(frame);
    yield* TestClock.adjust("60 seconds");
    yield* viewer.closed;
    expect((yield* f.connect(key)).result).toBe(4404);
    expect(f.attachments()).toBe(1);
  }),
);

it.effect("revokes existing streams on protection, reconnect, release and Stop", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const ordinary = yield* f.connect();
    expect(ordinary.result).toEqual(frame);
    expect(ordinary.events).toEqual([
      "frameCapSupported",
      "clipboard",
      "fileChooser",
      "download",
      "popup",
    ]);
    const claim = yield* f.claim;
    yield* ordinary.closed;
    const key = yield* claim.take;
    const first = yield* f.connect(key);
    expect(first.result).toEqual(frame);
    const reconnected = yield* f.connect(key);
    expect(reconnected.result).toEqual(frame);
    yield* first.closed;
    yield* claim.release;
    yield* reconnected.closed;
    expect((yield* f.connect(key)).result).toBe(4404);
    const fresh = yield* claim.take;
    expect((yield* f.connect(key)).result).toBe(4404);
    const active = yield* f.connect(fresh);
    expect(active.result).toEqual(frame);
    f.signIns.jobs([]);
    yield* active.closed;
    expect((yield* f.connect(fresh)).result).toBe(4404);
    expect((yield* f.connect()).result).toBe(4404);
    expect(f.attachments()).toBe(4);
  }),
);
