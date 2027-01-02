import type { NonNullableUsage, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import { EventSinkV2 } from "../src/orchestration-v2/EventSink.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../src/config.ts";
import { layerFromMigratedPath as makeSqlitePersistenceLive } from "../src/testUtils/migratedDatabaseFile.ts";
import {
  makeClaudeAdapter,
  type ClaudeAgentSdkQueryOpenInput,
} from "../src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import {
  IdAllocatorV2,
  layer as idAllocatorLayer,
} from "@t3tools/provider-core/server/IdAllocator";
import { OrchestratorV2 } from "../src/orchestration-v2/Orchestrator.ts";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import { layerFromAdapters as makeLayer } from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ProjectionStoreV2,
  layer as projectionStoreLayer,
} from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

const threadId = ThreadId.make("thread:native-reading-identity");
const instanceId = ProviderInstanceId.make("claude-native-reading");
const modelSelection = { instanceId, model: "claude-sonnet-4-6" };
const nativeId = "00000000-0000-4000-8000-000000000001";
const outer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  idAllocatorLayer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
);

const waitFor = Effect.fn("nativeReading.waitFor")(function* (
  predicate: (projection: OrchestrationV2ThreadProjection) => boolean,
) {
  const orchestrator = yield* OrchestratorV2;
  const cursor = yield* orchestrator.getThreadEventSequence(threadId);
  const pull = yield* Stream.toPull(
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
  );
  const first = yield* orchestrator.getThreadProjection(threadId);
  const found = yield* Stream.concat(
    Stream.succeed(first),
    Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    ),
  ).pipe(Stream.filter(predicate), Stream.runHead, Effect.timeout("15 seconds"));
  assert.isTrue(Option.isSome(found));
  return Option.getOrThrow(found);
}, Effect.scoped);

const send = Effect.fn("nativeReading.send")(function* (ordinal: number) {
  return yield* (yield* OrchestratorV2).dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`reading:send:${ordinal}`),
    messageId: MessageId.make(`reading:user:${ordinal}`),
    threadId,
    text: `Read turn ${ordinal}`,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

// Controlled SDK frames enter the real Claude decoder; no normalized events or
// ready/checkpoint rows are injected into orchestration.
const usage = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  inference_geo: "not_available",
  iterations: [],
  server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
  service_tier: "standard",
  speed: "standard",
  fallback_credit: null,
  output_tokens_details: { thinking_tokens: 0 },
} satisfies NonNullableUsage;
const assistantFrame = (text: string): SDKMessage => ({
  type: "assistant",
  uuid: "00000000-0000-4000-8000-000000000002",
  session_id: nativeId,
  parent_tool_use_id: null,
  message: {
    id: "msg_partial_scientific_reply",
    type: "message",
    role: "assistant",
    model: modelSelection.model,
    content: [{ type: "text", text, citations: null }],
    stop_reason: null,
    stop_sequence: null,
    container: null,
    context_management: null,
    diagnostics: null,
    stop_details: null,
    usage,
  },
});
const resultFrame = (message: SDKUserMessage): SDKMessage => ({
  type: "result",
  subtype: "error_during_execution",
  duration_ms: 10,
  duration_api_ms: 10,
  is_error: true,
  num_turns: 1,
  stop_reason: "end_turn",
  total_cost_usd: 0,
  usage,
  modelUsage: {},
  permission_denials: [],
  uuid: "00000000-0000-4000-8000-000000000003",
  session_id: nativeId,
  ...(message.uuid === undefined ? {} : { user_message_uuid: message.uuid }),
  terminal_reason: "aborted_streaming",
  errors: ["Error: Request was aborted."],
});

const makeFixture = Effect.fn("nativeReading.makeFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const allocator = yield* IdAllocatorV2;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const config = yield* Effect.acquireRelease(
    ProviderReplayHarness.makeReplayServerConfig("native-reading"),
    (config) => fs.remove(config.baseDir, { recursive: true, force: true }).pipe(Effect.orDie),
  );
  const cwd = yield* checkpointWorkspace("native-reading");
  const databaseLayer = makeSqlitePersistenceLive(config.dbPath).pipe(
    Layer.provide(NodeServices.layer),
  );
  const sdkMessages = yield* Queue.unbounded<SDKMessage>();
  const offers = yield* Queue.unbounded<SDKUserMessage>();
  const interruptEntered = yield* Deferred.make<void>();
  const releaseAcknowledgement = yield* Deferred.make<void>();
  const processed = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
  const events: ProviderAdapterEvent[] = [];
  const opened: ClaudeAgentSdkQueryOpenInput[] = [];
  const offered: SDKUserMessage[] = [];
  let interruptions = 0;
  let closes = 0;
  let processedFrames = 0;
  const offerAndWait = Effect.fnUntraced(function* (message: SDKMessage) {
    const receipt = yield* Deferred.make<void>();
    processed.set(message, receipt);
    yield* Queue.offer(sdkMessages, message);
    yield* Deferred.await(receipt);
  });
  const nativeAdapter = yield* makeClaudeAdapter({
    random: yield* SecureRandom.SecureRandom,
    instanceId,
    settings: yield* decodeClaudeSettings({}),
    environment: {},
    attachmentsDir: config.attachmentsDir,
    fileSystem: fs,
    path,
    idAllocator: allocator,
    queryRunner: {
      allocateSessionId: Effect.succeed(nativeId),
      open: (input) =>
        Effect.sync(() => {
          opened.push(input);
          return {
            renameSession: () => Effect.void,
            stopTask: () => Effect.die("Unexpected workflow task stop in this fixture."),
            backgroundTasks: () => Effect.succeed(false),
            hasListeningServer: Effect.succeed(false),
            mcpServerStatus: Effect.succeed([]),
            readMcpResource: () => Effect.die("unexpected MCP resource read"),
            mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
            mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
            reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
            callMcpTool: () => Effect.die("unexpected MCP tool call"),
            listPermissionRules: Effect.die("unexpected permission rules read"),
            setPermissionMode: () =>
              Effect.die("Permission-mode mutation is outside this fixture."),
            messages: Stream.fromQueue(sdkMessages).pipe(
              Stream.flatMap((message) =>
                Stream.make(message).pipe(
                  Stream.concat(
                    Stream.fromEffect(
                      Effect.suspend(() => {
                        processedFrames++;
                        const receipt = processed.get(message);
                        return receipt === undefined
                          ? Effect.void
                          : Deferred.succeed(receipt, undefined);
                      }),
                    ).pipe(Stream.drain),
                  ),
                ),
              ),
            ),
            offer: (message) =>
              Effect.gen(function* () {
                offered.push(message);
                yield* Queue.offer(offers, message);
              }),
            setModel: () => Effect.die("No model change in reading preservation"),
            applyFlagSettings: () => Effect.die("No flag settings change in reading preservation"),
            interrupt: Effect.gen(function* () {
              interruptions++;
              assert.equal(closes, 0);
              yield* Deferred.succeed(interruptEntered, undefined);
              yield* Deferred.await(releaseAcknowledgement);
              yield* offerAndWait(resultFrame(offered.at(-1)!));
            }),
            close: Effect.gen(function* () {
              closes++;
              yield* Queue.shutdown(sdkMessages);
            }),
          };
        }),
      forkSession: () => Effect.die("No fork in reading preservation"),
      subagentLaunchToolUseId: () => Effect.succeed(null),
      subagentModel: () => Effect.succeed(null),
      assertComplete: Effect.void,
    },
  });
  const adapter = {
    ...nativeAdapter,
    openSession: (input: Parameters<typeof nativeAdapter.openSession>[0]) =>
      nativeAdapter.openSession(input).pipe(
        Effect.map((runtime) => ({
          ...runtime,
          events: runtime.events.pipe(
            Stream.tap((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
          ),
        })),
      ),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: "native-reading", runtimePolicyOverride: { cwd } },
    makeLayer([adapter]),
    {
      mcpProviderSessionsLayer: Layer.succeed(McpProviderSessions.McpProviderSessions, mcpSessions),
      databaseLayer,
      configureMcp: false,
      responseStreamingMode: "paragraph",
      layerServerConfig: Layer.succeed(ServerConfig, config),
    },
  );
  const create = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectId = ProjectId.make("reading-project");
    yield* (yield* EventSinkV2).commitProjectCommand({
      commandId: CommandId.make("reading:project"),
      projectId,
      commandType: "project.create",
      acceptedAt: yield* DateTime.now,
      event: {
        eventId: EventId.make("reading:project:event"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Native reading",
          workspaceRoot: cwd,
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    yield* (yield* OrchestratorV2).dispatch({
      type: "thread.create",
      commandId: CommandId.make("reading:create"),
      threadId,
      projectId: ProjectId.make("reading-project"),
      title: "Native reading",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });
  const reopen = Effect.scoped(
    projectionStoreLayer.pipe(Layer.provide(databaseLayer), (reader) =>
      Effect.flatMap(ProjectionStoreV2, (store) => store.getThreadSnapshot(threadId)).pipe(
        Effect.provide(reader),
      ),
    ),
  );
  return {
    layer,
    cwd,
    create,
    reopen,
    offers,
    offerAndWait,
    events,
    opened,
    offered,
    interruptEntered: Deferred.await(interruptEntered),
    acknowledge: Deferred.succeed(releaseAcknowledgement, undefined),
    counts: () => ({ interruptions, closes, processedFrames }),
  };
});

it.live("partial native Claude reply survives acknowledged Stop, own close and SQLite reopen", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeFixture();
      const partial = "A partial scientific answer.\n\nIts exact unfinished continuation…\n\n";
      const saved = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* h.create;
          yield* send(1);
          const offered = yield* Queue.take(h.offers);
          assert.equal(offered.message.content, "Read turn 1");
          yield* h.offerAndWait(assistantFrame(partial));
          const running = yield* waitFor(
            (p) =>
              p.messages.some(
                (message) => message.role === "assistant" && message.text === partial,
              ) && p.runs[0]?.status === "running",
          );
          const reply = running.messages.find((message) => message.role === "assistant")!;
          const run = running.runs[0]!;
          yield* (yield* OrchestratorV2).dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("reading:stop"),
            threadId,
            runId: run.id,
          });
          yield* h.interruptEntered.pipe(Effect.timeout("10 seconds"));
          const pending = yield* (yield* OrchestratorV2).getThreadProjection(threadId);
          assert.equal(pending.runs[0]?.status, "running");
          assert.equal(h.counts().closes, 0);
          assert.lengthOf(
            h.events.filter((event) => event.type === "turn.terminal"),
            0,
          );
          yield* h.acknowledge;
          const settled = yield* waitFor(
            (p) => p.runs[0]?.status === "interrupted" && p.runs[0]?.checkpointId !== null,
          );
          assert.equal(h.counts().interruptions, 1);
          assert.equal(h.counts().closes, 1);
          assert.equal(h.counts().processedFrames, 2);
          assert.lengthOf(h.opened, 1);
          assert.lengthOf(h.offered, 1);
          assert.isTrue(settled.providerSessions.every((session) => session.status !== "error"));
          const terminals = h.events.filter((event) => event.type === "turn.terminal");
          assert.lengthOf(terminals, 1);
          assert.equal(terminals[0]?.status, "interrupted");
          assert.equal(terminals[0]?.providerTurnId, settled.providerTurns[0]?.id);
          assert.isFalse(settled.turnItems.some((item) => item.type === "error"));
          assert.isTrue(settled.messages.every((message) => !message.streaming));
          assert.equal(settled.messages.find((message) => message.id === reply.id)?.text, partial);
          const snapshot = yield* (yield* ProjectionStoreV2).getThreadSnapshot(threadId);
          assert.deepEqual(
            snapshot.projection.messages.find((message) => message.id === reply.id),
            settled.messages.find((message) => message.id === reply.id),
          );
          assert.equal(reply.runId, run.id);
          return { id: reply.id, runId: run.id, text: partial };
        }).pipe(Effect.provide(h.layer)),
      );
      const reopened = yield* h.reopen;
      const reply = reopened.projection.messages.find((message) => message.id === saved.id)!;
      assert.deepEqual(
        { id: reply.id, runId: reply.runId, text: reply.text },
        { id: saved.id, runId: saved.runId, text: saved.text },
      );
      assert.isFalse(reply.streaming);
      assert.equal(
        reopened.projection.runs.find((run) => run.id === saved.runId)?.status,
        "interrupted",
      );
      assert.isFalse(reopened.projection.turnItems.some((item) => item.type === "error"));
    }).pipe(Effect.provide(outer)),
  ),
);
