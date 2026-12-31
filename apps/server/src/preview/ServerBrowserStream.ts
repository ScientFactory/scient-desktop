import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { AuthOrchestrationReadScope, AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import {
  PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE,
  PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
  PreviewStreamHostSetup,
} from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Multipart from "effect/http/Multipart";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
// SCIENT-FORK:START — A private sign-in is visible only to its claimed viewer.
import { guestSignInHttp, sameHost } from "../scient/accounts/agent/guestSignInHttp.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as NodeOS from "node:os";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import type { PrivateSignIns } from "../scient/accounts/agent/PrivateSignIns.ts";
import {
  privateInput,
  privateOutput,
  privateViewerKey,
} from "../scient/accounts/agent/privateViewer.ts";
// SCIENT-FORK:END
import { assetResponseHeaders } from "../http.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import { makePreviewFrameWindow } from "./PreviewFrameWindow.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import { requestUrl } from "../requestUrl.ts";

const PREVIEW_STREAM_ROUTE_PREFIX = "/api/preview-stream";
const TAB_GONE_CODE = 4404;

const DEFAULT_QUALITY = 70;
const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const LATENCY_PROBE = new Uint8Array(0);
const textDecoder = new TextDecoder();

const MAX_FRAME_WIDTH = 7680;
const MAX_FRAME_HEIGHT = 4320;
const FRAME_CAP_SUPPORTED = JSON.stringify({ type: "frameCapSupported" });

const intValue = (raw: unknown, fallback: number, max: number) => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), max) : fallback;
};

const intParam = (params: URLSearchParams, name: string, fallback: number, max: number) =>
  intValue(params.get(name), fallback, max);

type Frame = Extract<ServerBrowser.ServerBrowserViewerOutput, { readonly _tag: "frame" }>;

const isAck = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "ack";

const isPause = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "pause";

const isResume = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "resume";

const asFrameCap = (message: unknown) =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "frameCap" &&
  "maxWidth" in message &&
  "maxHeight" in message
    ? {
        maxWidth: intValue(message.maxWidth, 0, MAX_FRAME_WIDTH),
        maxHeight: intValue(message.maxHeight, 0, MAX_FRAME_HEIGHT),
      }
    : null;

const parseMessage = (chunk: Uint8Array | string): unknown => {
  try {
    return JSON.parse(typeof chunk === "string" ? chunk : textDecoder.decode(chunk));
  } catch {
    return null;
  }
};

// Request middleware owns tracing, including long-lived WebSocket sessions.
// SCIENT-FORK:START — Use the same live claims as Accounts.
const makeHandler = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  signIns: PrivateSignIns,
) {
  // SCIENT-FORK:END
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
  // SCIENT-FORK:START — Never expose a sign-in page's files through a media link.
  const fileRequest = <A, E, R>(operation: (signal: AbortSignal) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      signIns.view(
        url.value.searchParams.get("threadId") ?? "",
        url.value.searchParams.get("tabId") ?? "",
      ),
      (access): Effect.Effect<A | HttpServerResponse.HttpServerResponse, E, R> =>
        access
          ? operation(access.signal)
          : Effect.succeed(HttpServerResponse.text("Not Found", { status: 404 })),
      (access) => Effect.sync(() => access?.close()),
    );
  if (url.value.pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/download`) {
    return yield* fileRequest((signal) => serveDownload(browser, url.value.searchParams, signal));
  }
  if (url.value.pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`) {
    return request.method === "POST"
      ? yield* fileRequest((signal) => receiveUpload(browser, url.value.searchParams, signal))
      : HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  // SCIENT-FORK:END
  if (
    url.value.pathname !== `${PREVIEW_STREAM_ROUTE_PREFIX}/ws` ||
    request.headers.upgrade?.toLowerCase() !== "websocket"
  ) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  // SCIENT-FORK: An unpaired recipient can only attach to a private claim on this host.
  const params = url.value.searchParams;
  const guest = params.get("guestSignIn") === "1";
  if (guest && (params.get("privateSignIn") !== "1" || !sameHost(request)))
    return HttpServerResponse.empty({ status: 403 });
  const session = guest ? undefined : yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  const canOperate =
    (guest || session?.scopes.includes(AuthPreviewOperateScope) === true) &&
    params.get("interactive") !== "false";
  // SCIENT-FORK:END
  const paused = params.get("paused") === "true";
  const threadId = params.get("threadId") ?? "";
  const tabId = params.get("tabId") ?? "";
  if (threadId.length === 0 || tabId.length === 0) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const sessions = yield* SessionStore.SessionStore;
  const stream = Effect.scoped(
    Effect.gen(function* () {
      // SCIENT-FORK:START — Authenticate the phone before attaching a viewer. A media
      // ticket by itself never grants access, including after a claim has expired.
      const incoming = NodeHttpServerRequest.toIncomingMessage(request);
      // JPEGs are already compressed. Disabling deflate also keeps all
      // pending writes in the socket buffer we bound below, not a zlib queue.
      delete incoming.headers["sec-websocket-extensions"];
      const transport = incoming.socket;
      const socket = yield* request.upgrade;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      // A refused upgrade reads as an auth failure to ticket clients, so a
      // missing tab is a close code they stop on.
      const gone = writer.write(new Socket.CloseEvent(TAB_GONE_CODE, "tab closed"));
      const privatePage = params.get("privateSignIn") === "1";
      let viewerKey: string | undefined;
      let remaining: ReadonlyArray<Uint8Array | string> = [];
      if (privatePage && canOperate && signIns.protected(tabId)) {
        const first = yield* reader.pull.pipe(
          Effect.timeoutOption("5 seconds"),
          Effect.orElseSucceed(() => Option.none()),
        );
        if (Option.isSome(first)) {
          viewerKey = privateViewerKey(parseMessage(first.value[0]));
          remaining = first.value.slice(1);
        }
      }
      const permit = yield* Effect.acquireRelease(
        privatePage && !viewerKey
          ? Effect.undefined
          : !session
            ? viewerKey
              ? signIns.guestView(threadId, tabId, viewerKey)
              : Effect.undefined
            : signIns.view(
                threadId,
                tabId,
                viewerKey ? { sessionId: session.sessionId, viewerKey } : undefined,
              ),
        (current) => Effect.sync(() => current?.close()),
      );
      if (!permit || permit.signal.aborted) {
        yield* gone;
        return HttpServerResponse.empty();
      }
      const disconnect = () => {
        transport.destroy();
      };
      permit.signal.addEventListener("abort", disconnect, { once: true });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => permit.signal.removeEventListener("abort", disconnect)),
      );
      if (permit.expiresAt !== undefined) {
        const ms = permit.expiresAt - (yield* Clock.currentTimeMillis);
        if (ms <= 0) {
          yield* gone;
          return HttpServerResponse.empty();
        }
        yield* Effect.sleep(ms).pipe(Effect.andThen(Effect.sync(disconnect)), Effect.forkScoped);
      }
      // SCIENT-FORK:END
      const attached = yield* browser
        .attachViewer({
          threadId,
          tabId,
          // SCIENT-FORK:START — Recheck permission when a queued gesture reaches the page.
          signal: permit.signal,
          ...(permit.private ? { privateSignIn: () => signIns.protected(tabId) } : {}),
          // SCIENT-FORK:END
          canOperate,
          maxWidth: intParam(params, "maxWidth", 1280, MAX_FRAME_WIDTH),
          maxHeight: intParam(params, "maxHeight", 800, MAX_FRAME_HEIGHT),
          quality: intParam(params, "quality", DEFAULT_QUALITY, 100),
          ...(paused ? { paused: true } : {}),
        })
        .pipe(
          Effect.map((viewer) => ({ _tag: "attached" as const, viewer })),
          Effect.catchTags({
            ServerBrowserTabNotFoundError: () => Effect.succeed({ _tag: "gone" as const }),
            ServerBrowserLaunchError: (error) => {
              const setup = hostSetup(error.cause);
              if (setup !== undefined) return Effect.succeed({ _tag: "hostSetup" as const, setup });
              return isBrowserUnavailable(error.cause)
                ? Effect.succeed({ _tag: "unavailable" as const, message: error.cause.message })
                : Effect.fail(error);
            },
          }),
        );
      if (attached._tag === "gone") {
        yield* gone;
        return HttpServerResponse.empty();
      }
      if (attached._tag === "hostSetup") {
        yield* writer.write(encodeJson({ type: "hostSetup", ...attached.setup }));
        yield* writer.write(
          new Socket.CloseEvent(PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE, closeReason(attached.setup)),
        );
        return HttpServerResponse.empty();
      }
      if (attached._tag === "unavailable") {
        yield* writer.write(encodeJson({ type: "unavailable", message: attached.message }));
        yield* writer.write(
          new Socket.CloseEvent(
            PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
            Buffer.byteLength(attached.message) <= 123
              ? attached.message
              : "Scient's headless browser is not available.",
          ),
        );
        return HttpServerResponse.empty();
      }
      const viewer = attached.viewer;
      // `write` returns once the frame is queued, so the viewer's `ack` messages say when
      // the link is done with it. One frame is on the wire and only the newest waits behind
      // it, so replies never queue behind stale images on a slow link. Only a link measured
      // as fast carries several unacked frames.
      const window = makePreviewFrameWindow();
      let streamPaused = paused;
      let pending: Frame | null = null;
      // Each unacked frame, with Chromium's ack unless it has been released.
      const held: Array<{ readonly frame: Frame; readonly ack: Effect.Effect<void> | null }> = [];
      const disconnectSlowViewer = Effect.sync(() => transport.destroy()).pipe(
        Effect.andThen(Effect.interrupt),
      );
      const writeAll = (messages: Parameters<typeof writer.writeAll>[0]) =>
        Effect.suspend(() => {
          // SCIENT-FORK: Ignore queued frames after a sign-in claim ends.
          if (permit.signal.aborted) return disconnectSlowViewer;
          let bytes = 0;
          for (const data of messages) {
            bytes += (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength) + 14;
          }
          if (transport.writableLength + bytes > MAX_SOCKET_BUFFER_BYTES) {
            return disconnectSlowViewer;
          }
          return writer.writeAll(messages);
        });
      const write = (data: Uint8Array | string) => writeAll([data]);
      // Clients older servers never told this keep reconnecting to change the cap.
      yield* write(FRAME_CAP_SUPPORTED);
      // Frames are frequent and share the session span.
      const sendFrame = Effect.fnUntraced(function* (frame: Frame, now: number) {
        // Viewers ack every binary message and cannot decode an empty one, so it paints
        // nothing and its ack times the link without an image on it.
        const probing = window.idle();
        if (probing) window.sent(now, true);
        window.sent(now, false);
        // On a fast link Chromium is released at once: waiting for the viewer would cap
        // capture at the frames Chromium leaves unacked per round trip.
        const release = window.fast();
        held.push({ frame, ack: release ? null : frame.ack });
        // One write, so no other frame can come between the empty message and its image.
        yield* writeAll(probing ? [LATENCY_PROBE, frame.data] : [frame.data]);
        if (release) yield* Effect.forkScoped(frame.ack);
      });
      const sendOutput = Effect.zip(Queue.take(viewer.output), Clock.currentTimeMillis).pipe(
        Effect.flatMap(([output, now]) => {
          // SCIENT-FORK: A private viewer gets the challenge, without popup and download events.
          if (permit.private && !privateOutput(output._tag)) return Effect.void;
          switch (output._tag) {
            case "frame": {
              if (streamPaused) {
                return Effect.forkScoped(output.ack).pipe(Effect.asVoid);
              }
              // A waiting frame is older, so a newer one replaces it and never follows it.
              const superseded = pending;
              const sending = window.canSend(now);
              pending = sending ? null : output;
              // Never sent, but Chromium still waits for its ack.
              return Effect.andThen(
                superseded ? Effect.forkScoped(superseded.ack) : Effect.void,
                sending ? sendFrame(output, now) : Effect.void,
              );
            }
            case "viewport":
            case "control":
            case "clipboard":
            case "download":
            case "fileChooser":
            case "fileChooserClosed":
            case "selectMenu":
            case "selectMenuClosed":
            case "popup":
            case "pointer":
            case "probe": {
              const { _tag: type, ...data } = output;
              return write(JSON.stringify({ type, ...data }));
            }
            case "gone":
              return gone.pipe(Effect.andThen(Effect.interrupt));
            case "reconnect":
              return writer
                .write(new Socket.CloseEvent(1012, "reconnect"))
                .pipe(Effect.andThen(Effect.interrupt));
          }
        }),
      );
      // Incoming messages share the session span; frame acknowledgements are frequent.
      const receive = Effect.fnUntraced(function* (chunk: Uint8Array | string) {
        // SCIENT-FORK: Discard stale input before it can be queued for the browser.
        if (permit.signal.aborted) return yield* disconnectSlowViewer;
        const message = parseMessage(chunk);
        if (isPause(message) || isResume(message)) {
          const nextPaused = isPause(message);
          streamPaused = nextPaused;
          const dropped = nextPaused ? pending : null;
          if (nextPaused) pending = null;
          return yield* Effect.andThen(
            dropped ? Effect.forkScoped(dropped.ack) : Effect.void,
            viewer.setPaused(nextPaused).pipe(Effect.forkScoped, Effect.asVoid),
          );
        }
        const frameCap = asFrameCap(message);
        if (frameCap !== null) {
          if (frameCap.maxWidth === 0 || frameCap.maxHeight === 0) return;
          return yield* viewer
            .setFrameCap(frameCap.maxWidth, frameCap.maxHeight)
            .pipe(Effect.forkScoped, Effect.asVoid);
        }
        // Ownership serializes actions in the service. Keep reading so dialog
        // replies and takeover can unblock an action already waiting on the page.
        if (!isAck(message))
          // SCIENT-FORK: The private viewer can only interact with the page.
          return yield* canOperate && (!permit.private || privateInput(message))
            ? viewer.input(message).pipe(Effect.forkScoped, Effect.asVoid)
            : Effect.void;
        const now = yield* Clock.currentTimeMillis;
        const received = window.acked(now) === "frame" ? held.shift() : undefined;
        received?.frame.onReceived?.();
        const next = !streamPaused && window.canSend(now) ? pending : null;
        if (next !== null) pending = null;
        // Forked: Chromium acks are paced and must not hold up input.
        return yield* Effect.andThen(
          received?.ack ? Effect.forkScoped(received.ack) : Effect.void,
          next ? sendFrame(next, now) : Effect.void,
        );
      });
      // SCIENT-FORK: The first gesture may have arrived with the viewer proof.
      yield* Effect.forEach(remaining, receive, { discard: true });
      const receiveInput = reader.pull.pipe(
        Effect.flatMap((chunks) => Effect.forEach(chunks, receive, { discard: true })),
      );
      return yield* Effect.raceFirst(Effect.forever(sendOutput), Effect.forever(receiveInput)).pipe(
        Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
      );
    }),
  ).pipe(
    Effect.catchTags({
      ServerBrowserLaunchError: (error) =>
        Effect.logWarning("server preview browser failed to start", { cause: error.cause }).pipe(
          Effect.as(HttpServerResponse.text("Service Unavailable", { status: 503 })),
        ),
    }),
    Effect.orElseSucceed(() => HttpServerResponse.empty()),
  );
  // SCIENT-FORK: The private claim owns guest socket expiry and revocation.
  if (!session) return yield* stream;
  return yield* Effect.raceFirst(
    stream,
    sessions.awaitInvalidation(session.sessionId).pipe(
      Effect.as(HttpServerResponse.empty()),
      Effect.catchTags({
        SessionCredentialVerificationError: (error) =>
          failEnvironmentInternal("internal_error", error),
      }),
    ),
  );
});

const hostSetup = (cause: unknown): PreviewStreamHostSetup | undefined =>
  isSandboxError(cause) && cause.setupCommand !== undefined
    ? { need: "sandbox", command: cause.setupCommand }
    : isLibrariesError(cause)
      ? { need: "libraries", command: cause.setupCommand }
      : undefined;
const isSandboxError = Schema.is(PreviewBrowserHost.PreviewBrowserSandboxError);
const isLibrariesError = Schema.is(PreviewBrowserHost.PreviewBrowserLibrariesError);
const isBrowserUnavailable = Schema.is(
  Schema.Union([
    PreviewBrowserHost.PreviewBrowserSandboxError,
    PreviewBrowserHost.PreviewBrowserRootError,
    PreviewBrowser.PreviewBrowserInstallError,
    PreviewBrowser.PreviewBrowserInstallingError,
    PreviewBrowser.PreviewBrowserUnsupportedError,
  ]),
);
const encodeHostSetup = Schema.encodeSync(Schema.fromJsonString(PreviewStreamHostSetup));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
// ws throws on a close reason over 123 bytes; the full command goes ahead as a message.
const closeReason = (setup: PreviewStreamHostSetup) => {
  const reason = encodeHostSetup(setup);
  return Buffer.byteLength(reason) <= 123
    ? reason
    : // SCIENT-FORK: the short hint names Scient's command; the full one follows as a message.
      encodeHostSetup({ need: setup.need, command: "sudo scient browser setup" });
};

// The request span already covers this download route.
const serveDownload = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  params: URLSearchParams,
  // SCIENT-FORK: A private handoff cancels file requests already in progress.
  signal: AbortSignal,
) {
  yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  // SCIENT-FORK: Refuse a tab protected while authentication was pending.
  if (signal.aborted) return HttpServerResponse.text("Not Found", { status: 404 });
  const download = yield* browser.openDownload({
    threadId: params.get("threadId") ?? "",
    tabId: params.get("tabId") ?? "",
    downloadId: params.get("id") ?? "",
  });
  // SCIENT-FORK: No file from a tab that has since become private.
  if (signal.aborted || Option.isNone(download))
    return HttpServerResponse.text("Not Found", { status: 404 });
  return yield* HttpServerResponse.file(download.value.path, {
    headers: assetResponseHeaders(download.value.path, {
      download: true,
      fileName: download.value.fileName,
    }),
  }).pipe(
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed(HttpServerResponse.text("Not Found", { status: 404 })),
    ),
  );
});

const UPLOAD_MAX_FILE_BYTES = 100 * 1024 * 1024;
const UPLOAD_MAX_FILES = 20;

// The request span already covers this upload route.
const receiveUpload = Effect.fnUntraced(
  // SCIENT-FORK: No file-picker response during a private handoff.
  function* (
    browser: ServerBrowser.ServerBrowser["Service"],
    params: URLSearchParams,
    signal: AbortSignal,
  ) {
    yield* authenticateMediaRequest(AuthPreviewOperateScope);
    // SCIENT-FORK: Check before accepting the request body.
    if (signal.aborted) return HttpServerResponse.text("Not Found", { status: 404 });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const fs = yield* FileSystem.FileSystem;
    const parts = yield* request.multipart.pipe(
      Effect.provideContext(
        Multipart.limitsServices({
          maxParts: UPLOAD_MAX_FILES,
          maxFileSize: UPLOAD_MAX_FILE_BYTES,
          maxTotalSize: UPLOAD_MAX_FILE_BYTES,
          // By default a JSON part is read as a field, which would drop an uploaded `.json` file.
          fieldMimeTypes: [],
        }),
      ),
    );
    const files = yield* Effect.forEach(
      Object.values(parts).flatMap((value) =>
        Array.isArray(value) ? value.filter(Multipart.isPersistedFile) : [],
      ),
      (file) =>
        fs.readFile(file.path).pipe(
          Effect.map((bytes) => ({
            name: file.name,
            mimeType: file.contentType,
            buffer: Buffer.from(bytes),
          })),
        ),
    );
    // SCIENT-FORK: The tab may have changed while reading the files.
    if (signal.aborted) return HttpServerResponse.text("Not Found", { status: 404 });
    const answered = yield* browser.answerFileChooser({
      threadId: params.get("threadId") ?? "",
      tabId: params.get("tabId") ?? "",
      chooserId: params.get("chooser") ?? "",
      files,
    });
    return answered
      ? HttpServerResponse.empty({ status: 204 })
      : HttpServerResponse.text("The page's file picker is no longer open.", { status: 409 });
  },
  (effect, _browser, _params) => effect.pipe(Effect.scoped),
);

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const browser = yield* ServerBrowser.ServerBrowser;
    const platform = yield* Effect.context<
      HttpPlatform.HttpPlatform | FileSystem.FileSystem | Path.Path
    >();
    // SCIENT-FORK:START — Same lifetime as Accounts and the authenticated RPC.
    const { privateSignIns } = yield* (yield* AccountsService).signInAttempts;
    const endpoint = yield* Effect.serviceOption(CloudManagedEndpointRuntime);
    if (Option.isSome(endpoint))
      privateSignIns.configure(
        endpoint.value.inspectConnector.pipe(
          Effect.map((facts) => facts?.hostname ?? null),
          Effect.orElseSucceed(() => null),
        ),
        NodeOS.hostname(),
      );
    yield* router.add(
      "POST",
      `${PREVIEW_STREAM_ROUTE_PREFIX}/sign-in`,
      guestSignInHttp(privateSignIns),
    );
    const handler = makeHandler(browser, privateSignIns).pipe(Effect.provideContext(platform));
    // SCIENT-FORK:END
    yield* router.add("GET", `${PREVIEW_STREAM_ROUTE_PREFIX}/*`, handler);
    yield* router.add("POST", `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`, handler);
  }),
);
