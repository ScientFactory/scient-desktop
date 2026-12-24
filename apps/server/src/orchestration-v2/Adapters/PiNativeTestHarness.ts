// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../../config.ts";
import * as ScientTestProviderHost from "../../../testkit/ScientTestProviderHost.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { PiAdapterOptions } from "@t3tools/provider-pi/server";
import { makeScientPiAdapterV2 } from "./ScientPiAdapter.testkit.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";

export const binary = process.env.SCIENT_PI_TEST_BINARY;
export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const decodeRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const fixtureServices = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-pi-real-v2-" }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);
export const layer = ScientTestProviderHost.layer.pipe(Layer.provideMerge(fixtureServices));

export const fixture = Effect.fnUntraced(function* (suffix: string, workspace?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const root = workspace ?? (yield* fs.makeTempDirectoryScoped({ prefix: "scient-pi-real-v2-" }));
  const profile = path.join(root, "profile");
  yield* fs.makeDirectory(profile);
  const instanceId = ProviderInstanceId.make(`pi-real-${suffix}`);
  const threadId = ThreadId.make(`pi-real-${suffix}`);
  const modelSelection = { instanceId, model: "scient-test/synthetic" };
  const policy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: root,
  });
  const adapterOptions: PiAdapterOptions = {
    instanceId,
    settings: { enabled: true, binaryPath: binary!, launchArgs: "", customModels: [] },
    environment: {
      PATH: (yield* HostProcess.Environment).PATH,
      HOME: root,
      PI_CODING_AGENT_DIR: profile,
      PI_TELEMETRY: "0",
      PI_SKIP_VERSION_CHECK: "1",
      PI_OFFLINE: "1",
    },
  };
  const adapter = yield* makeScientPiAdapterV2(adapterOptions);
  const open = (initialNativeThreadId?: string) =>
    adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make(`pi-real-${suffix}`),
      modelSelection,
      runtimePolicy: policy,
      ...(initialNativeThreadId === undefined ? {} : { initialNativeThreadId }),
    });
  const cwd = root;
  const send = Effect.fnUntraced(function* (
    session: ProviderAdapter.ProviderAdapterSessionRuntime,
    providerThread: Parameters<
      ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"]
    >[0]["providerThread"],
    ordinal = 1,
    text = "Reply with one short line.",
  ) {
    const now = yield* DateTime.now;
    yield* session.startTurn({
      appThread: {
        id: threadId,
        projectId: ProjectId.make("pi-real-project"),
        title: "Native lifecycle",
        createdBy: "user",
        creationSource: "web",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make(`pi-real-run-${suffix}-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`pi-real-attempt-${suffix}-${ordinal}`),
      rootNodeId: NodeId.make(`pi-real-node-${suffix}-${ordinal}`),
      providerThread,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`pi-real-message-${suffix}-${ordinal}`),
        text,
        attachments: [],
      },
      modelSelection,
      runtimePolicy: policy,
    });
  });

  const models = (
    baseUrl: string,
    reasoning = false,
    contextWindow = 32000,
    maxTokens = 1024,
    ids: ReadonlyArray<string> = ["synthetic"],
  ) =>
    fs.writeFileString(
      path.join(profile, "models.json"),
      json({
        providers: {
          "scient-test": {
            baseUrl,
            api: "openai-completions",
            apiKey: "synthetic-not-a-secret",
            models: ids.map((id) => ({
              id,
              name: "Synthetic test model",
              reasoning,
              input: ["text"],
              contextWindow,
              maxTokens,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            })),
          },
        },
      }),
    );
  return {
    fs,
    path,
    root,
    profile,
    instanceId,
    threadId,
    modelSelection,
    policy,
    adapter,
    adapterOptions,
    serverConfig,
    idAllocator,
    open,
    send,
    models,
  };
});
export const collect = Effect.fnUntraced(function* (
  runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
) {
  const events: ProviderAdapter.ProviderAdapterEvent[] = [];
  const queue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => events.push(event)).pipe(Effect.andThen(Queue.offer(queue, event))),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  const take = (predicate: (event: ProviderAdapter.ProviderAdapterEvent) => boolean) =>
    Queue.take(queue).pipe(Effect.repeat({ until: predicate }));
  return { events, take };
});
export const serve = Effect.fnUntraced(function* (handler: NodeHttp.RequestListener) {
  const server = NodeHttp.createServer((request, response) => {
    if (request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    handler(request, response);
  });
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    return yield* Effect.die("Missing synthetic endpoint");
  return `http://127.0.0.1:${address.port}`;
});
export const ensure = (
  h: Effect.Success<ReturnType<typeof fixture>>,
  runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
) =>
  runtime.ensureThread({
    threadId: h.threadId,
    modelSelection: h.modelSelection,
    runtimePolicy: h.policy,
  });
