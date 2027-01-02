import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
// SCIENT-FORK:START — Scient's replay session opener.
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
// SCIENT-FORK:END
import {
  ProviderReplayEntry,
  type ProviderReplayTranscript,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";

import * as OpenCode2Client from "@t3tools/provider-opencode/server/v2/OpenCode2Client";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { canReadThreadAttachment, resolveAttachmentPath } from "../../attachmentStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import type { OrchestratorV2ProviderReplayHarness } from "../../../testkit/ProviderReplayHarness.ts";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { OPENCODE_PROVIDER } from "@t3tools/provider-opencode/testing";
import { buildOpenCodeRuntimeGuidance } from "../../provider/OpenCodeDriverComposition.ts";
import { buildScientOrchestrationSystemPrompt } from "../../provider/ScientProviderInstructions.ts";
import { buildScientRuntimeInstructions } from "../../provider/ScientRuntimeInstructions.ts";
import { scientAgentCopy } from "../../provider/ScientAgentCopy.ts";
import {
  OpenCodeReplayController,
  OpenCodeReplayTranscriptDecodeError,
} from "./OpenCodeAdapter.testkit.ts";
import * as OpenCode2Adapter from "@t3tools/provider-opencode/server/v2/adapter";

export const OPENCODE2_HTTP_PROTOCOL = "opencode2-http.sse" as const;
const BASE_URL = "http://opencode2.replay";
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const OpenCode2ReplayTranscript = Schema.Struct({
  provider: Schema.Literal(OPENCODE_PROVIDER),
  protocol: Schema.Literal(OPENCODE2_HTTP_PROTOCOL),
  version: Schema.String,
  scenario: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  entries: Schema.Array(ProviderReplayEntry),
});
type OpenCode2ReplayTranscript = typeof OpenCode2ReplayTranscript.Type;
const decodeOpenCode2ReplayTranscript = Schema.decodeUnknownEffect(OpenCode2ReplayTranscript);

const operationOf = (
  method: string,
  path: string,
  query: Record<string, unknown>,
  body: unknown,
) => {
  if (method === "GET" && path === "/api/experimental/job" && query.kind === "image")
    return { type: "imageJobs", input: query };
  if (method === "GET" && path.startsWith("/api/fs/read/"))
    return { type: "image.read", input: { path, ...query } };
  const rpc = /^\/api\/rpc\/([^/]+)\/([^/]+)$/.exec(path);
  if (method === "POST" && rpc !== null)
    return {
      type: "rpc.call",
      input: { rpcID: rpc[1], method: rpc[2], ...query, ...(body as object) },
    };
  if (method === "GET" && path === "/api/experimental/job")
    return { type: "job.list", input: query };
  const cancelJob = /^\/api\/experimental\/job\/([^/]+)\/cancel$/.exec(path);
  if (method === "POST" && cancelJob !== null)
    return { type: "job.cancel", input: { id: decodeURIComponent(cancelJob[1]!) } };
  const shell = /^\/api\/shell(?:\/([^/]+)(\/output)?)?$/.exec(path);
  if (shell !== null) {
    const input = { ...(shell[1] === undefined ? {} : { id: shell[1] }), ...query };
    return {
      type: `shell.${method === "DELETE" ? "remove" : shell[2] ? "output" : shell[1] ? "get" : "list"}`,
      input,
    };
  }
  const session = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(path);
  if (method === "GET" && path === "/api/event") return { type: "event.subscribe" };
  if (method === "GET" && path === "/api/model") return { type: "model.list", input: query };
  if (method === "GET" && path === "/api/agent") return { type: "agent.list", input: query };
  if (method === "POST" && path === "/api/session") return { type: "session.create", input: body };
  if (method === "GET" && path === "/api/session/active") return { type: "session.active" };
  if (method === "GET" && path === "/api/command") return { type: "command.list", input: query };
  if (method === "GET" && path === "/api/mcp") return { type: "mcp.list", input: query };
  const connectMcp = /^\/api\/experimental\/mcp\/([^/]+)\/connect$/.exec(path);
  if (method === "POST" && connectMcp !== null) {
    return { type: "mcp.connect", input: { server: connectMcp[1], ...query } };
  }
  const mcp = /^\/api\/experimental\/mcp\/([^/]+)$/.exec(path);
  if (mcp !== null && method === "PUT") {
    return { type: "mcp.add", input: { server: mcp[1], ...query, ...(body as object) } };
  }
  if (mcp !== null && method === "DELETE") {
    return { type: "mcp.remove", input: { server: mcp[1], ...query } };
  }
  const entry = /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/([^/]+)$/.exec(
    path,
  );
  if (entry !== null && method === "PUT") {
    return {
      type: "session.instructions.entry.put",
      input: { sessionID: entry[1], key: entry[2], ...(body as object) },
    };
  }
  if (method === "GET" && path === "/api/skill") return { type: "skill.list", input: query };
  if (session !== null) {
    const [, sessionID, rest = ""] = session;
    // The client sends absent optional fields as `null`; recordings omit them.
    const fields = Object.entries((body ?? {}) as Record<string, unknown>).filter(
      ([, value]) => value !== null,
    );
    const input = { sessionID, ...query, ...Object.fromEntries(fields) };
    if (method === "GET" && rest === "") return { type: "session.get", input };
    if (method === "DELETE" && rest === "") return { type: "session.remove", input };
    if (method === "PATCH" && rest === "") return { type: "session.update", input };
    if (method === "POST" && rest === "/prompt") return { type: "session.prompt", input };
    if (method === "POST" && rest === "/background") return { type: "session.background", input };
    if (method === "POST" && rest === "/command") return { type: "session.command", input };
    if (method === "POST" && rest === "/compact") return { type: "session.compact", input };
    if (method === "POST" && rest === "/interrupt") return { type: "session.interrupt", input };
    if (method === "POST" && rest === "/model") return { type: "session.switchModel", input };
    if (method === "POST" && rest === "/agent") return { type: "session.switchAgent", input };
    if (method === "POST" && rest === "/move") return { type: "session.move", input };
    if (method === "POST" && rest === "/synthetic") return { type: "session.synthetic", input };
    if (method === "POST" && rest === "/fork") return { type: "session.fork", input };
    if (method === "POST" && rest === "/revert/stage") {
      return { type: "session.revert.stage", input };
    }
    if (method === "POST" && rest === "/revert/commit") {
      return { type: "session.revert.commit", input };
    }
    if (method === "DELETE" && rest === "/revert") return { type: "session.revert.clear", input };
    if (method === "GET" && rest === "/inbox") return { type: "session.inbox.list", input };
    const inbox = /^\/inbox\/([^/]+)$/.exec(rest);
    if (method === "DELETE" && inbox !== null) {
      const inboxID = decodeURIComponent(inbox[1] ?? "");
      return { type: "session.inbox.cancel", input: { ...input, inboxID } };
    }
    if (method === "GET" && rest === "/message") return { type: "message.list", input };
    const message = /^\/message\/([^/]+)$/.exec(rest);
    if (method === "GET" && message !== null) {
      const messageID = decodeURIComponent(message[1] ?? "");
      return { type: "session.message.get", input: { ...input, messageID } };
    }
    if (method === "GET" && rest === "/permission") return { type: "permission.list", input };
    if (method === "GET" && rest === "/form") return { type: "session.form.list", input };
    const form = /^\/form\/([^/]+)(\/reply)?$/.exec(rest);
    if (form !== null) {
      const formInput = { ...input, formID: form[1] };
      if (method === "POST" && form[2] !== undefined) {
        return { type: "session.form.reply", input: formInput };
      }
      if (method === "DELETE") return { type: "session.form.cancel", input: formInput };
    }
    const permission = /^\/permission\/([^/]+)\/reply$/.exec(rest);
    if (method === "POST" && permission !== null) {
      return { type: "permission.reply", input: { ...input, requestID: permission[1] } };
    }
  }
  return { type: `${method} ${path}`, input: { ...query, body } };
};

const replayHttpClient = (
  controller: OpenCodeReplayController,
  replayGate: ProviderReplayGate | undefined,
  onPrompt: ((input: unknown) => void) | undefined,
  beforeResponse: ((path: string) => Effect.Effect<void>) | undefined,
) => {
  // OpenCode's global SSE endpoint broadcasts to every live runtime. One
  // transcript cursor feeds all subscribers, including pooled predecessors.
  interface Subscriber {
    detach: () => void;
    /** A frame has been queued for it. */
    sent: boolean;
    /** It has read a frame, so the feed now waits for it. */
    reading: boolean;
  }
  interface Feed {
    lifetime: AbortController;
    subscribers: Map<ReadableStreamDefaultController<Uint8Array>, Subscriber>;
    /** Resumes the broadcast once a subscriber reads, leaves or the feed ends. */
    wake: () => void;
  }
  let feed: Feed | undefined;
  const encoder = new TextEncoder();
  const subscribe = (signal: AbortSignal) => {
    let subscriber: ReadableStreamDefaultController<Uint8Array>;
    let ownedFeed: Feed;
    const abort = () => {
      signal.removeEventListener("abort", abort);
      if (ownedFeed.subscribers.delete(subscriber)) subscriber.close();
      if (ownedFeed.subscribers.size === 0) {
        ownedFeed.lifetime.abort();
        if (feed === ownedFeed) feed = undefined;
      }
      ownedFeed.wake();
    };
    return new ReadableStream<Uint8Array>({
      start(stream) {
        subscriber = stream;
        const startsFeed = feed === undefined;
        if (feed === undefined) {
          const created: Feed = {
            lifetime: new AbortController(),
            subscribers: new Map(),
            wake: () => {},
          };
          created.lifetime.signal.addEventListener("abort", () => created.wake(), { once: true });
          feed = created;
        }
        ownedFeed = feed;
        ownedFeed.subscribers.set(stream, {
          detach: () => signal.removeEventListener("abort", abort),
          sent: false,
          reading: false,
        });
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        if (!startsFeed) return;
        const broadcast = async () => {
          try {
            for await (const event of controller.events(
              ownedFeed.lifetime.signal,
              replayGate?.beforeEmit,
            )) {
              const bytes = encoder.encode(`data: ${encodeJson(event)}\n\n`);
              for (const [reader, subscriber] of ownedFeed.subscribers) {
                subscriber.sent = true;
                reader.enqueue(bytes);
              }
              // Like upstream's pull-based body, wait until this frame is read, or a later reply can
              // overtake events the adapter has not handled. Wait only for subscribers already
              // reading: a recovering runtime needs a reply before it starts, so its frames queue.
              while (
                !ownedFeed.lifetime.signal.aborted &&
                [...ownedFeed.subscribers].some(
                  ([reader, subscriber]) => subscriber.reading && (reader.desiredSize ?? 1) <= 0,
                )
              ) {
                await new Promise<void>((resolve) => {
                  ownedFeed.wake = resolve;
                });
              }
            }
            for (const reader of ownedFeed.subscribers.keys()) reader.close();
          } catch (error) {
            for (const reader of ownedFeed.subscribers.keys()) reader.error(error);
          } finally {
            for (const { detach } of ownedFeed.subscribers.values()) detach();
            ownedFeed.subscribers.clear();
            if (feed === ownedFeed) feed = undefined;
            signal.removeEventListener("abort", abort);
          }
        };
        void broadcast();
      },
      pull(stream) {
        // The stream also pulls once on opening; only a pull after a frame means it was read.
        const self = ownedFeed.subscribers.get(stream);
        if (self?.sent === true) self.reading = true;
        ownedFeed.wake();
      },
      cancel() {
        signal.removeEventListener("abort", abort);
        ownedFeed.subscribers.delete(subscriber);
        if (ownedFeed.subscribers.size === 0) {
          ownedFeed.lifetime.abort();
          if (feed === ownedFeed) feed = undefined;
        }
        ownedFeed.wake();
      },
    });
  };
  const client = HttpClient.make((request, url, signal) =>
    Effect.tryPromise({
      try: async () => {
        if (controller.exited && controller.finished) {
          throw new Error("The replayed OpenCode server has exited.");
        }
        const raw =
          request.body._tag === "Uint8Array"
            ? new TextDecoder().decode(request.body.body)
            : undefined;
        const query = UrlParams.toRecord(UrlParams.fromInput(url.searchParams));
        const operation = operationOf(
          request.method,
          url.pathname,
          query,
          raw === undefined ? undefined : decodeJson(raw),
        );
        // HTTP streams and requests use separate connections; deliver prior recorded inbound data before matching requests.
        if (operation.type === "session.prompt") {
          await controller.untilInboundDelivered();
          onPrompt?.(operation.input);
        }
        await controller.expectOutbound(operation, {
          waitForInbound: operation.type !== "event.subscribe",
        });
        if (operation.type === "event.subscribe") {
          controller.exited = false;
          const body = subscribe(signal);
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        // Recorded responses are the raw HTTP bodies; `null` is an empty 204.
        const body = await controller.response(operation.type);
        if (typeof body === "object" && body !== null && "imageBase64" in body) {
          return new Response(Buffer.from(String(body.imageBase64), "base64"), {
            headers: { "content-type": "image/png" },
          });
        }
        if (body === "<hang>") return new Promise<Response>(() => {});
        if (typeof body === "object" && body !== null && "status" in body && "body" in body) {
          return new Response(encodeJson(body.body), {
            status: Number(body.status),
            headers: { "content-type": "application/json" },
          });
        }
        return body === null
          ? new Response(null, { status: 204 })
          : new Response(encodeJson(body), { headers: { "content-type": "application/json" } });
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    }).pipe(
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      Effect.tap(() => beforeResponse?.(url.pathname) ?? Effect.void),
    ),
  );
  return {
    client,
    close: () => {
      if (feed === undefined) return;
      feed.lifetime.abort();
      for (const [reader, { detach }] of feed.subscribers) {
        detach();
        reader.close();
      }
      feed.subscribers.clear();
      feed = undefined;
    },
  };
};

export const replayServer = (
  transcript: ProviderReplayTranscript,
  options?: {
    readonly external?: boolean;
    readonly processExit?: Effect.Effect<void>;
    readonly beforeResponse?: (path: string) => Effect.Effect<void>;
    readonly onPrompt?: (input: unknown) => void;
    readonly replayGate?: ProviderReplayGate;
    readonly borrowers?: { current: number };
    readonly beforeLend?: Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    const controller = new OpenCodeReplayController(transcript);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        options?.replayGate?.releaseAll();
        controller.assertComplete();
      }),
    );
    const replay = replayHttpClient(
      controller,
      options?.replayGate,
      options?.onPrompt,
      options?.beforeResponse,
    );
    yield* Effect.addFinalizer(() => Effect.sync(replay.close));
    const opencode = yield* OpenCode2Client.make.pipe(
      Effect.provideService(HttpClient.HttpClient, replay.client),
    );
    const connection = {
      ...(yield* opencode.connect({ baseUrl: BASE_URL, password: "replay" })),
      url: BASE_URL,
      version: transcript.version,
      external: options?.external ?? false,
      environment: {},
    };
    const lend = () => {
      const exits = controller.exits;
      const exited = Effect.suspend(() => (controller.exits > exits ? Effect.void : Effect.never));
      return {
        ...connection,
        ...(options?.external ? {} : { processExit: options?.processExit ?? exited }),
      };
    };
    const borrowers = options?.borrowers;
    return OpenCode2Server.OpenCode2Server.of({
      withConnection: (use) =>
        borrowers === undefined
          ? Effect.andThen(
              options?.beforeLend ?? Effect.void,
              Effect.suspend(() => use(lend())),
            )
          : Effect.acquireUseRelease(
              Effect.sync(() => {
                borrowers.current += 1;
              }),
              () => use(lend()),
              () =>
                Effect.sync(() => {
                  borrowers.current -= 1;
                }),
            ),
      forget: Effect.void,
      closeIdle: Effect.void,
      isRunning: Effect.succeed(true),
      connections: Stream.never,
    });
  });

const makeReplayAdapter = (
  transcript: ProviderReplayTranscript,
  options?: {
    readonly external?: boolean;
    readonly processExit?: Effect.Effect<void>;
    readonly beforeResponse?: (path: string) => Effect.Effect<void>;
    readonly onPrompt?: (input: unknown) => void;
    readonly replayGate?: ProviderReplayGate;
    readonly borrowers?: { current: number };
    readonly beforeLend?: Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    const server = yield* replayServer(transcript, options);
    return yield* OpenCode2Adapter.make(ProviderInstanceId.make("opencode"), {
      runtimeGuidance: buildOpenCodeRuntimeGuidance,
      orchestrationSystemPrompt: buildScientOrchestrationSystemPrompt,
      runtimeInstructions: buildScientRuntimeInstructions,
      agentCopy: scientAgentCopy,
    }).pipe(Effect.provideService(OpenCode2Server.OpenCode2Server, server));
  });

const layerReplayHost = TestProviderHost.layer().pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerReplayHostWithAttachments = (
  attachmentsDir: string,
  resolveExtractedTextPath?: (path: string) => Effect.Effect<string | undefined>,
) =>
  Layer.effect(
    ProviderHost.ProviderHost,
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      return ProviderHost.ProviderHost.of({
        ...host,
        paths: { ...host.paths, attachmentsDir },
        resolveAttachmentPath: (attachment) =>
          resolveAttachmentPath({ attachmentsDir, attachment }),
        canReadThreadAttachment: canReadThreadAttachment(
          yield* FileSystem.FileSystem,
          attachmentsDir,
        ),
        ...(resolveExtractedTextPath === undefined ? {} : { resolveExtractedTextPath }),
      });
    }),
  ).pipe(Layer.provide(layerReplayHost));

function layerRegistry(
  transcript: OpenCode2ReplayTranscript,
  options?: { readonly replayGate?: ProviderReplayGate },
) {
  return Layer.unwrap(
    makeReplayAdapter(transcript, { external: true, ...options }).pipe(
      Effect.map((adapter) => ProviderAdapterRegistry.layerFromAdapters([adapter])),
    ),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(layerReplayHost, IdAllocator.layer).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
}

export const openCode2ReplayAdapter = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options?: {
    readonly external?: boolean;
    readonly processExit?: Effect.Effect<void>;
    readonly beforeResponse?: (path: string) => Effect.Effect<void>;
    readonly version?: string;
    readonly onPrompt?: (input: unknown) => void;
    readonly borrowers?: { current: number };
    readonly beforeLend?: Effect.Effect<void>;
    readonly replayGate?: ProviderReplayGate;
    readonly attachmentsDir?: string;
    readonly resolveExtractedTextPath?: (path: string) => Effect.Effect<string | undefined>;
    readonly fileSystem?: FileSystem.FileSystem;
  },
) =>
  Effect.gen(function* () {
    const fileSystem = options?.fileSystem ?? (yield* FileSystem.FileSystem);
    return yield* makeReplayAdapter(
      {
        provider: OPENCODE_PROVIDER,
        protocol: OPENCODE2_HTTP_PROTOCOL,
        version: options?.version ?? "2.0.18",
        scenario: "opencode2_adapter",
        entries,
      },
      options,
    ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        options?.attachmentsDir === undefined
          ? layerReplayHost
          : layerReplayHostWithAttachments(
              options.attachmentsDir,
              options.resolveExtractedTextPath,
            ),
        IdAllocator.layer,
        McpProviderSessions.layer,
      ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
    ),
  );

// SCIENT-FORK:START — Scient's prompt-acknowledgement integration test drives a replay session.
export const openCode2ReplayRuntime = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options?: Parameters<typeof openCode2ReplayAdapter>[1],
) =>
  openCode2ReplayAdapter(entries, options).pipe(
    Effect.flatMap((adapter) =>
      adapter.openSession({
        threadId: ThreadId.make("thread:opencode2-adapter"),
        providerSessionId: ProviderSessionId.make("provider-session:opencode2-adapter"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "opencode/big-pickle",
        },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work/opencode2",
        },
      }),
    ),
  );
// SCIENT-FORK:END

export const OpenCode2OrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  OpenCode2ReplayTranscript,
  OpenCodeReplayTranscriptDecodeError | Effect.Error<ReturnType<typeof replayServer>>
> = {
  driver: OPENCODE_PROVIDER,
  decodeTranscript: (transcript: ProviderReplayTranscript) =>
    decodeOpenCode2ReplayTranscript(transcript).pipe(
      Effect.mapError(
        (cause) =>
          new OpenCodeReplayTranscriptDecodeError({
            driver: transcript.provider,
            protocol: transcript.protocol,
            scenario: transcript.scenario,
            cause,
          }),
      ),
    ),
  makeProviderAdapterRegistryLayer: layerRegistry,
};
