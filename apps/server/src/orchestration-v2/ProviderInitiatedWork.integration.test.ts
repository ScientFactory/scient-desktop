import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { awaitThreadProjection } from "../../testkit/awaitThreadProjection.testkit.ts";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as ProviderInstances from "../provider/ProviderInstanceRegistry.ts";
import { CheckpointStore } from "../checkpointing/CheckpointStore.ts";
import {
  CommandReceiptStoreV2,
  type CommandReceiptStoreV2Error,
  CommandReceiptV2,
} from "./CommandReceiptStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import {
  OrchestratorProviderWorkDeferredError,
  OrchestratorV2,
  type OrchestratorV2Error,
} from "./Orchestrator.ts";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  ProviderAdapterProtocolError,
  type ProviderAdapterEvent,
  type ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { layerFromAdaptersEffect as makeLayerEffect } from "./ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const driver = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi-initiated-fixture");
const selection = { instanceId, model: "fixture-model" };
// Like Pi, a session of this provider serves one thread.
const capabilities = {
  ...CodexProviderCapabilities,
  sessions: {
    ...CodexProviderCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};
const threadId = ThreadId.make("thread:provider-initiated");
const projectId = ProjectId.make("project:provider-initiated");
// A run completes when its turn ends; its checkpoint capture commits afterwards.
const captured = (run: OrchestrationV2ThreadProjection["runs"][number] | undefined) =>
  run?.status === "completed" && run.checkpointId !== null;

// Ordinary prompts include the complete empty Scient scope on the native wire.
// Keep exact text and prompt-count assertions while native work adds no prompt.
const expectedNativePrompt = (text: string) =>
  `${text}\n\n[Scient skill scope for this turn is complete and empty (0 skills). No Scient-managed skills are available in this scope; no \`scient_skills_list\` call is needed. Provider-native skills are separate.]`;

type WorkOverrides = Omit<
  Partial<ProviderContinuationRequests.ProviderContinuationRequest>,
  "initiated"
> & {
  initiated?: Partial<
    NonNullable<ProviderContinuationRequests.ProviderContinuationRequest["initiated"]>
  >;
};

const isCommittedWork = Schema.is(
  Schema.Struct({
    committed: Schema.Literal(true),
    receipt: Schema.Struct({
      ...CommandReceiptV2.fields,
      commandType: Schema.Literal("provider-work.admit"),
    }),
  }),
);

type Offer = {
  input: ProviderAdapterTurnInput;
  /** The provider asks the user to approve a command, and waits. */
  ask: Effect.Effect<void>;
  finish: Effect.Effect<void>;
};
const withInitiatedWork = <A, E, R>(
  run: (h: {
    orchestrator: OrchestratorV2["Service"];
    workspaceA: string;
    otherWorkspace: ReturnType<typeof checkpointWorkspace>;
    relocateProject: (cwd: string) => Effect.Effect<void, ProjectStore.ProjectStoreV2Error>;
    emitWork: (workId: string, overrides?: WorkOverrides) => Effect.Effect<void>;
    takeOffer: Effect.Effect<Offer, Cause.TimeoutError>;
    takeDropped: Effect.Effect<string>;
    prompts: ReadonlyArray<string>;
    adopted: ReadonlyArray<string>;
    dropped: () => number;
    closes: () => number;
    opens: () => number;
    loads: () => number;
    markNativeRunning: Effect.Effect<void>;
    /** The manager has asked the native session to stop admitting work. */
    closeRequested: Effect.Effect<void, Cause.TimeoutError>;
    /** Parks the next checkpoint capture just before it writes its Git ref. */
    holdCapture: Effect.Effect<{
      readonly entered: Effect.Effect<void, Cause.TimeoutError>;
      readonly release: Effect.Effect<void>;
    }>;
    waitFor: (
      predicate: (p: OrchestrationV2ThreadProjection) => boolean,
    ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  }) => Effect.Effect<A, E, R>,
  options: {
    manualWorker?: boolean;
    restricted?: boolean;
    unknownNativeCwd?: boolean;
    withoutAdmission?: boolean;
    /** Runs inside the transaction that accepts native work, once it has written its rows. */
    beforeCommit?: (commandId: CommandId) => Effect.Effect<void, never, SqlClient.SqlClient>;
  } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("provider-initiated-work", {
        "native-answer.txt": "Initial A\n",
      });
      const otherWorkspace = checkpointWorkspace("provider-initiated-other", {
        "native-answer.txt": "Initial B\n",
      });
      const { beforeCommit } = options;
      const database =
        beforeCommit === undefined
          ? SqlitePersistenceMemory
          : Layer.effect(
              SqlClient.SqlClient,
              Effect.map(SqlClient.SqlClient, (client) => {
                const withTransaction: typeof client.withTransaction = (body) =>
                  client.withTransaction(
                    Effect.tap(body, (result) =>
                      isCommittedWork(result)
                        ? beforeCommit(result.receipt.commandId).pipe(
                            Effect.provideService(SqlClient.SqlClient, client),
                          )
                        : Effect.void,
                    ),
                  );
                return new Proxy(client, {
                  get: (target, property, receiver) =>
                    property === "withTransaction"
                      ? withTransaction
                      : Reflect.get(target, property, receiver),
                });
              }),
            ).pipe(Layer.provide(SqlitePersistenceMemory));
      const projectsLayer = ProjectStore.layer.pipe(Layer.provide(database));
      const policyLayer = RuntimePolicy.layerFromProjectStore.pipe(
        // SCIENT-FORK: these threads track no other folders.
        Layer.provide(
          Layer.mock(WorkspaceFolders.WorkspaceFolders)({
            forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest().pipe(Layer.orDie)),
        Layer.provide(AgentSourceControlEnvironment.layerNone),
        Layer.provide(
          Layer.mergeAll(
            projectsLayer,
            Layer.mock(ProviderInstances.ProviderInstanceRegistry)({
              getInstance: () => Effect.undefined,
            }),
          ),
        ),
      );
      const events = yield* Queue.unbounded<ProviderAdapterEvent>();
      const offers = yield* Queue.unbounded<Offer>();
      const buffered = new Map<string, string>();
      const prompts: string[] = [];
      const adopted: string[] = [];
      let closed = 0;
      let opened = 0;
      let dropped = 0;
      const dropReceipts = yield* Queue.unbounded<string>();
      const clearBufferedWork = Effect.fn("ProviderInitiatedWorkTest.clearBufferedWork")(function* (
        workId: string,
      ) {
        buffered.delete(workId);
        dropped++;
        yield* Queue.offer(dropReceipts, workId);
      });
      let loads = 0;
      const closeRequested = yield* Deferred.make<void>();
      let parkCapture: Effect.Effect<void> = Effect.void;
      const holdCapture = Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const released = yield* Deferred.make<void>();
        parkCapture = Effect.suspend(() => {
          parkCapture = Effect.void;
          return Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(released)),
          );
        });
        return {
          entered: Deferred.await(entered).pipe(Effect.timeout("10 seconds")),
          release: Effect.asVoid(Deferred.succeed(released, undefined)),
        };
      });
      const vcsProcessLayer = Layer.effect(
        VcsProcess.VcsProcess,
        Effect.map(VcsProcess.VcsProcess, (process) => ({
          run: (input: VcsProcess.VcsProcessInput) =>
            (input.operation === VcsProcess.CHECKPOINT_CAPTURE_OPERATION &&
            input.args.includes("update-ref")
              ? Effect.suspend(() => parkCapture)
              : Effect.void
            ).pipe(Effect.andThen(process.run(input))),
        })),
      ).pipe(Layer.provide(VcsProcess.layer), Layer.provide(NodeServices.layer));
      let markNativeRunning: Effect.Effect<void> = Effect.die("Native session must be open");
      let emitWork: (workId: string, overrides?: WorkOverrides) => Effect.Effect<void> = () =>
        Effect.die("Native session must be open");
      const unused = () =>
        Effect.fail(
          new ProviderAdapterProtocolError({ driver, detail: "Unused initiated-work operation" }),
        );
      const registry = makeLayerEffect(
        Effect.gen(function* () {
          const continuations = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
            instanceId,
            driver,
            mcpSessionInjection: true,
            getCapabilities: () => Effect.succeed(capabilities),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: (input) =>
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                const generationFence = yield* Semaphore.make(1);
                let live = true;
                opened++;
                let nativeThread = {
                  id: ProviderThreadId.make("native-provider-thread:initiated"),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver,
                    nativeId: "native:pi-session-file",
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  status: "idle" as const,
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                };
                const nativeSession = {
                  id: input.providerSessionId,
                  driver,
                  providerInstanceId: instanceId,
                  status: "ready" as const,
                  cwd,
                  model: selection.model,
                  capabilities,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                };
                markNativeRunning = Effect.gen(function* () {
                  yield* Queue.offer(events, {
                    type: "provider_session.updated",
                    driver,
                    providerSession: {
                      ...nativeSession,
                      status: "running",
                      updatedAt: yield* DateTime.now,
                    },
                  });
                });
                let lastRunOrdinal = 0;
                let applied = {
                  modelSelection: input.modelSelection,
                  runtimePolicy: input.runtimePolicy,
                };
                emitWork = (workId, overrides = {}) =>
                  Effect.gen(function* () {
                    if (!adopted.includes(workId))
                      buffered.set(workId, `Unsolicited answer ${workId}`);
                    yield* continuations.offer({
                      threadId,
                      providerThreadId: nativeThread.id,
                      driver,
                      detail: `Extension work ${workId}`,
                      dispatchIfCurrent: (dispatch) => dispatch.pipe(Effect.asSome),
                      ...overrides,
                      initiated: {
                        providerInstanceId: instanceId,
                        providerSessionId: input.providerSessionId,
                        workId,
                        ...applied,
                        ...(options.unknownNativeCwd
                          ? { runtimePolicy: { ...applied.runtimePolicy, cwd: null } }
                          : {}),
                        ...overrides.initiated,
                      },
                      clearIfCurrent: () => clearBufferedWork(workId),
                    });
                  });
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    live = false;
                    buffered.clear();
                    closed++;
                  }).pipe(generationFence.withPermits(1)),
                );
                return {
                  instanceId,
                  driver,
                  providerSessionId: input.providerSessionId,
                  mcpSessionInjection: true,
                  providerSession: nativeSession,
                  ...(options.withoutAdmission
                    ? {}
                    : {
                        withInitiatedWorkAdmission: <A, E, R>(
                          identity: ProviderAdapter.ProviderAdapterV2InitiatedWorkIdentity,
                          commit: Effect.Effect<A, E, R>,
                        ) =>
                          Effect.gen(function* () {
                            if (
                              !live ||
                              !buffered.has(identity.workId) ||
                              identity.threadId !== threadId ||
                              identity.providerThreadId !== nativeThread.id ||
                              identity.providerSessionId !== input.providerSessionId ||
                              identity.providerInstanceId !== instanceId ||
                              identity.driver !== driver
                            )
                              return Option.none<A>();
                            return Option.some(yield* commit);
                          }).pipe(generationFence.withPermits(1)),
                      }),
                  invalidateInitiatedWork: (reserve = Effect.succeed(true)) =>
                    Effect.gen(function* () {
                      if (!(yield* reserve)) return false;
                      live = false;
                      buffered.clear();
                      return true;
                    }).pipe(generationFence.withPermits(1), (invalidated) =>
                      Deferred.succeed(closeRequested, undefined).pipe(Effect.andThen(invalidated)),
                    ),
                  events: Stream.fromQueue(events),
                  ensureThread: (thread) =>
                    Effect.sync(() => {
                      loads++;
                      nativeThread = {
                        ...nativeThread,
                        id: thread.existingProviderThread?.id ?? nativeThread.id,
                      };
                      return nativeThread;
                    }),
                  resumeThread: ({ providerThread }) =>
                    Effect.sync(() => {
                      loads++;
                      return providerThread;
                    }),
                  startTurn: (turn) =>
                    Effect.gen(function* () {
                      lastRunOrdinal = turn.runOrdinal;
                      const source = turn.message.notification?.source;
                      let answer = "User answer";
                      if (source?.kind === "provider_work") {
                        const owned = buffered.get(source.workId);
                        if (owned === undefined) return yield* unused();
                        answer = owned;
                        buffered.delete(source.workId);
                        adopted.push(source.workId);
                        assert.deepEqual(turn.modelSelection, applied.modelSelection);
                        assert.deepEqual(turn.runtimePolicy, applied.runtimePolicy);
                      } else {
                        prompts.push(turn.message.text);
                        applied = {
                          modelSelection: turn.modelSelection,
                          runtimePolicy: turn.runtimePolicy,
                        };
                      }
                      const stamp = yield* DateTime.now;
                      const providerTurnId = ProviderTurnId.make(`native-turn:${turn.attemptId}`);
                      yield* Queue.offer(events, {
                        type: "provider_turn.updated",
                        driver,
                        providerTurn: {
                          id: providerTurnId,
                          providerThreadId: nativeThread.id,
                          nodeId: turn.rootNodeId,
                          runAttemptId: turn.attemptId,
                          nativeTurnRef: {
                            driver,
                            nativeId: `native:${turn.runOrdinal}`,
                            strength: "strong",
                          },
                          ordinal: turn.providerTurnOrdinal,
                          status: "running",
                          startedAt: stamp,
                          completedAt: null,
                          nativeAcceptance: "accepted",
                          acceptedAt: stamp,
                        },
                      });
                      const ask = Effect.gen(function* () {
                        const requestId = RuntimeRequestId.make(`approval:${turn.runId}`);
                        const nodeId = NodeId.make(`approval:${turn.runId}`);
                        const createdAt = yield* DateTime.now;
                        const owner = { threadId, runId: turn.runId, nodeId };
                        const native = { providerThreadId: nativeThread.id, providerTurnId };
                        yield* Queue.offer(events, {
                          type: "node.updated",
                          driver,
                          node: {
                            id: nodeId,
                            threadId,
                            runId: turn.runId,
                            parentNodeId: turn.rootNodeId,
                            rootNodeId: turn.rootNodeId,
                            kind: "approval_request",
                            status: "waiting",
                            countsForRun: false,
                            ...native,
                            nativeItemRef: null,
                            runtimeRequestId: requestId,
                            checkpointScopeId: null,
                            startedAt: createdAt,
                            completedAt: null,
                          },
                        });
                        yield* Queue.offer(events, {
                          type: "turn_item.updated",
                          driver,
                          turnItem: {
                            id: TurnItemId.make(`approval:${turn.runId}`),
                            ...owner,
                            ...native,
                            nativeItemRef: null,
                            parentItemId: null,
                            ordinal: 1,
                            status: "waiting",
                            title: "Allow bash?",
                            startedAt: createdAt,
                            completedAt: null,
                            updatedAt: createdAt,
                            type: "approval_request",
                            requestId,
                            requestKind: "command",
                            prompt: "Allow bash?",
                          },
                        });
                        yield* Queue.offer(events, {
                          type: "runtime_request.updated",
                          driver,
                          threadId,
                          runtimeRequest: {
                            id: requestId,
                            nodeId,
                            providerTurnId,
                            nativeRequestRef: null,
                            kind: "command",
                            status: "pending",
                            responseCapability: {
                              type: "live",
                              providerSessionId: input.providerSessionId,
                            },
                            createdAt,
                            resolvedAt: null,
                          },
                        });
                      });
                      const finish = Effect.gen(function* () {
                        const completedAt = yield* DateTime.now;
                        yield* Queue.offer(events, {
                          type: "message.updated",
                          driver,
                          message: {
                            id: MessageId.make(`answer:${turn.runId}`),
                            threadId,
                            runId: turn.runId,
                            nodeId: turn.rootNodeId,
                            role: "assistant",
                            text: answer,
                            attachments: [],
                            streaming: false,
                            createdBy: "agent",
                            creationSource: "provider",
                            createdAt: completedAt,
                            updatedAt: completedAt,
                          },
                        });
                        yield* Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: nativeThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "completed",
                          failure: null,
                          threadDisposition: "reusable",
                        });
                      });
                      yield* Queue.offer(offers, { input: turn, ask, finish });
                    }),
                  steerTurn: unused,
                  interruptTurn: (turn) =>
                    Queue.offer(events, {
                      type: "turn.terminal",
                      driver,
                      providerThreadId: nativeThread.id,
                      providerTurnId: turn.providerTurnId,
                      runOrdinal: lastRunOrdinal,
                      status: "interrupted",
                      failure: null,
                      threadDisposition: "reusable",
                    }).pipe(Effect.asVoid),
                  respondToRuntimeRequest: unused,
                  readThreadSnapshot: unused,
                  rollbackThread: unused,
                  forkThread: unused,
                };
              }),
          };
          return [adapter];
        }),
      );
      const runtimePolicyLayer = policyLayer.pipe(Layer.orDie);
      const layer = makeOrchestratorV2ReplayLayerWithRegistry(
        { name: "provider-initiated-work" },
        registry,
        {
          databaseLayer: database,
          runtimePolicyLayer,
          configureMcp: true,
          vcsProcessLayer,
          runEffectWorker: !options.manualWorker,
        },
      );
      return yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const now = DateTime.formatIso(yield* DateTime.now);
        let projectSequence = 1;
        yield* projects.apply({
          sequence: projectSequence,
          eventId: EventId.make("initiated-project:1"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Native project",
            workspaceRoot: cwd,
            defaultModelSelection: selection,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          },
        });
        const relocateProject = (workspaceRoot: string) =>
          projects.apply({
            sequence: ++projectSequence,
            eventId: EventId.make(`initiated-project:${projectSequence}`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: now,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.meta-updated",
            payload: { projectId, workspaceRoot, updatedAt: now },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:initiated"),
          threadId,
          projectId,
          title: "Native work",
          modelSelection: selection,
          runtimeMode: options.restricted ? "approval-required" : "full-access",
          interactionMode: options.restricted ? "plan" : "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const waitFor = (predicate: (p: OrchestrationV2ThreadProjection) => boolean) =>
          awaitThreadProjection(threadId, predicate).pipe(
            Effect.provideService(OrchestratorV2, orchestrator),
          );
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("first:initiated"),
          threadId,
          messageId: MessageId.make("first-message:initiated"),
          text: "First user message",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const worker = yield* OrchestrationEffectWorkerV2;
        if (options.manualWorker) yield* worker.drain(12);
        const first = yield* Queue.take(offers).pipe(Effect.timeout("10 seconds"));
        yield* first.finish;
        if (options.manualWorker) {
          yield* waitFor((p) => p.runs[0]?.status === "completed");
          yield* worker.drain(12);
        }
        yield* waitFor((p) => captured(p.runs[0]));
        return yield* run({
          orchestrator,
          workspaceA: cwd,
          otherWorkspace,
          relocateProject,
          emitWork: (id, override) => emitWork(id, override),
          takeOffer: Queue.take(offers).pipe(Effect.timeout("10 seconds")),
          takeDropped: Queue.take(dropReceipts),
          prompts,
          adopted,
          closes: () => closed,
          opens: () => opened,
          loads: () => loads,
          markNativeRunning: Effect.suspend(() => markNativeRunning),
          dropped: () => dropped,
          closeRequested: Deferred.await(closeRequested).pipe(Effect.timeout("10 seconds")),
          holdCapture,
          waitFor,
        });
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(runtimePolicyLayer))));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

it.live(
  "admits unsolicited native work as its own turn without a user prompt or session teardown",
  () =>
    withInitiatedWork(({ orchestrator, emitWork, takeOffer, prompts, adopted, closes, waitFor }) =>
      Effect.gen(function* () {
        yield* emitWork("extension-work-1");
        const background = yield* takeOffer;
        assert.equal(background.input.message.createdBy, "agent");
        assert.equal(background.input.message.creationSource, "provider");
        assert.equal(background.input.message.notification?.source.kind, "provider_work");
        const source = background.input.message.notification!.source;
        assert.isTrue(source.kind === "provider_work" && source.workId === "extension-work-1");
        assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
        assert.deepEqual(adopted, ["extension-work-1"]);
        yield* background.finish;
        const settled = yield* waitFor(
          (p) => p.runs.length === 2 && p.runs[1]?.status === "completed",
        );
        const anchor = settled.messages.find((m) => m.id === background.input.message.messageId)!;
        assert.equal(anchor.role, "system");
        assert.equal(anchor.createdBy, "agent");
        assert.lengthOf(
          settled.messages.filter((m) => m.createdBy === "user"),
          1,
        );
        assert.equal(
          settled.messages.find((m) => m.runId === background.input.runId && m.role === "assistant")
            ?.text,
          "Unsolicited answer extension-work-1",
        );
        assert.isTrue(
          settled.turnItems.some(
            (item) => item.runId === background.input.runId && item.type === "notification",
          ),
        );
        assert.isFalse(
          settled.turnItems.some(
            (item) => item.runId === background.input.runId && item.type === "user_message",
          ),
        );
        assert.equal(closes(), 0);
        yield* emitWork("extension-work-1");
        yield* (yield* OrchestrationEffectWorkerV2).drain();
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("next:initiated"),
          threadId,
          messageId: MessageId.make("next-message:initiated"),
          text: "Next user message",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const next = yield* takeOffer;
        assert.equal(next.input.message.text, expectedNativePrompt("Next user message"));
        yield* next.finish;
        yield* waitFor((p) => p.runs.length === 3 && p.runs.every((r) => r.status === "completed"));
        assert.deepEqual(adopted, ["extension-work-1"]);
        assert.deepEqual(prompts, [
          expectedNativePrompt("First user message"),
          expectedNativePrompt("Next user message"),
        ]);
        assert.equal(closes(), 0);
        // Later work of the same session is a turn of its own.
        yield* emitWork("extension-work-2");
        const second = yield* takeOffer;
        assert.notEqual(second.input.message.messageId, background.input.message.messageId);
        yield* second.finish;
        yield* waitFor((p) => p.runs[3]?.status === "completed");
        assert.deepEqual(adopted, ["extension-work-1", "extension-work-2"]);
      }),
    ),
);

it.live.each(["foreign-session", "archived"] as const)(
  "refuses premature unsolicited work without a current idle owner: %s",
  (scenario) =>
    withInitiatedWork(({ orchestrator, emitWork, takeDropped, dropped, adopted, prompts }) =>
      Effect.gen(function* () {
        if (scenario === "archived")
          yield* orchestrator.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("archive:initiated"),
            threadId,
          });
        const overrides: WorkOverrides =
          scenario === "foreign-session"
            ? {
                initiated: {
                  providerInstanceId: instanceId,
                  providerSessionId: ProviderSessionId.make("foreign-session"),
                  workId: scenario,
                },
              }
            : {};
        // A producer acknowledges the dropped generation explicitly; no arbitrary sleep
        // stands in for continuation processing.
        const observed = yield* Queue.unbounded<void>();
        yield* emitWork(scenario, {
          ...overrides,
          dispatchIfCurrent: (dispatch) =>
            dispatch.pipe(Effect.asSome, Effect.ensuring(Queue.offer(observed, undefined))),
        });
        if (scenario !== "archived") yield* Queue.take(observed).pipe(Effect.timeout("10 seconds"));
        else {
          assert.equal(yield* takeDropped, scenario);
          assert.equal(dropped(), 1);
        }
        assert.deepEqual(adopted, []);
        assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
      }),
    ),
);

it.live(
  "adopts captured native settings after defaults change before offer and before execution",
  () =>
    withInitiatedWork(
      ({
        orchestrator,
        emitWork,
        takeOffer,
        prompts,
        adopted,
        closes,
        loads,
        markNativeRunning,
        waitFor,
        workspaceA,
        otherWorkspace,
        relocateProject,
      }) =>
        Effect.gen(function* () {
          const original = yield* orchestrator.getThreadProjection(threadId);
          const nativeOwner = original.providerThreads.find(
            (row) => row.id === original.thread.activeProviderThreadId,
          )!;
          const initialLoads = loads();
          const fs = yield* FileSystem.FileSystem;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const git = (cwd: string, args: ReadonlyArray<string>) =>
            spawner.string(ChildProcess.make("git", args, { cwd }));
          const workspaceB = yield* otherWorkspace;
          const otherRefs = yield* git(workspaceB, ["for-each-ref"]);
          const otherObjects = yield* git(workspaceB, ["count-objects", "-v"]);
          const otherIndex = yield* fs.readFile(`${workspaceB}/.git/index`);
          const nextSelection = { ...selection, model: "next-user-model" };
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make("defaults:model"),
            threadId,
            modelSelection: nextSelection,
          });
          yield* orchestrator.dispatch({
            type: "thread.interaction-mode.set",
            commandId: CommandId.make("defaults:interaction"),
            threadId,
            interactionMode: "default",
          });
          yield* orchestrator.dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make("defaults:runtime"),
            threadId,
            runtimeMode: "full-access",
          });
          yield* markNativeRunning;
          yield* waitFor((p) =>
            p.providerSessions.some(
              (row) => row.id === nativeOwner.providerSessionId && row.status === "running",
            ),
          );
          yield* relocateProject(workspaceB);
          assert.equal(
            (yield* (yield* RuntimePolicy.RuntimePolicyV2).resolve({
              thread: original.thread,
              modelSelection: selection,
            })).cwd,
            workspaceB,
          );
          yield* emitWork("captured-generation");
          const admitted = yield* waitFor((p) => p.runs.length === 2);
          const run = admitted.runs[1]!;
          assert.equal(run.status, "starting");
          const scope = admitted.checkpointScopes.find(
            (scope) =>
              scope.id ===
              admitted.nodes.find((node) => node.id === run.rootNodeId)?.checkpointScopeId,
          )!;
          assert.equal(scope.cwd, workspaceA);
          assert.equal(admitted.thread.worktreePath, null);
          assert.deepEqual(run.modelSelection, selection);
          assert.equal(run.runtimeMode, "approval-required");
          assert.equal(run.interactionMode, "plan");
          assert.equal(run.providerThreadId, nativeOwner.id);
          assert.deepEqual(admitted.thread.modelSelection, nextSelection);
          assert.equal(admitted.thread.runtimeMode, "full-access");
          assert.equal(admitted.thread.interactionMode, "default");
          const laterSelection = { ...selection, model: "later-user-model" };
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make("defaults:later-model"),
            threadId,
            modelSelection: laterSelection,
          });
          // Relocate again while the durable start effect is parked; execution
          // must follow the captured scope even when current authority ends at B.
          yield* relocateProject(workspaceA);
          yield* relocateProject(workspaceB);
          yield* fs.writeFileString(
            `${workspaceA}/native-answer.txt`,
            "Captured native work in A\n",
          );
          const worker = yield* OrchestrationEffectWorkerV2;
          yield* worker.drain(12);
          const adoptedWork = yield* takeOffer;
          assert.deepEqual(adoptedWork.input.modelSelection, selection);
          assert.equal(adoptedWork.input.runtimePolicy.runtimeMode, "approval-required");
          assert.equal(adoptedWork.input.runtimePolicy.interactionMode, "plan");
          assert.equal(
            adoptedWork.input.runtimePolicy.cwd,
            original.providerSessions.find((row) => row.id === nativeOwner.providerSessionId)!.cwd,
          );
          assert.equal(adoptedWork.input.providerThread.id, nativeOwner.id);
          assert.equal(
            adoptedWork.input.providerThread.providerSessionId,
            nativeOwner.providerSessionId,
          );
          const executing = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(executing.thread.modelSelection, laterSelection);
          assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
          assert.deepEqual(adopted, ["captured-generation"]);
          assert.equal(loads(), initialLoads);
          assert.equal(closes(), 0);
          yield* adoptedWork.finish;
          yield* waitFor((p) => p.runs[1]?.status === "completed");
          yield* worker.drain(12);
          const completed = yield* waitFor((p) => captured(p.runs[1]));
          const checkpoint = completed.checkpoints.find(
            (row) => row.id === completed.runs[1]!.checkpointId,
          )!;
          assert.equal(checkpoint.status, "ready");
          assert.equal(checkpoint.scopeId, scope.id);
          assert.equal(
            completed.checkpointScopes.find((row) => row.id === scope.id)!.cwd,
            workspaceA,
          );
          const store = yield* CheckpointStore;
          assert.isTrue(
            yield* store.hasCheckpointRef({ cwd: workspaceA, checkpointRef: checkpoint.ref }),
          );
          assert.isFalse(
            yield* store.hasCheckpointRef({ cwd: workspaceB, checkpointRef: checkpoint.ref }),
          );
          assert.equal(
            yield* git(workspaceA, ["show", `${checkpoint.ref}:native-answer.txt`]),
            "Captured native work in A\n",
          );
          assert.equal(yield* fs.readFileString(`${workspaceB}/native-answer.txt`), "Initial B\n");
          assert.equal(yield* git(workspaceB, ["for-each-ref"]), otherRefs);
          assert.equal(yield* git(workspaceB, ["count-objects", "-v"]), otherObjects);
          assert.deepEqual(yield* fs.readFile(`${workspaceB}/.git/index`), otherIndex);
          assert.equal(yield* git(workspaceB, ["status", "--porcelain"]), "");
          assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
          assert.equal(loads(), initialLoads);
          assert.equal(closes(), 0);
        }),
      { manualWorker: true, restricted: true },
    ),
);

it.live("refuses unknown captured cwd without assigning the relocated project workspace", () =>
  withInitiatedWork(
    ({
      orchestrator,
      emitWork,
      adopted,
      dropped,
      takeDropped,
      prompts,
      relocateProject,
      otherWorkspace,
      loads,
      closes,
    }) =>
      Effect.gen(function* () {
        const before = yield* orchestrator.getThreadProjection(threadId);
        const initialLoads = loads();
        yield* relocateProject(yield* otherWorkspace);
        const observed = yield* Queue.unbounded<void>();
        const refusals: string[] = [];
        yield* emitWork("unknown-workspace", {
          dispatchIfCurrent: (dispatch) =>
            dispatch.pipe(
              Effect.tapCause((cause) =>
                Effect.sync(() => {
                  refusals.push(Cause.pretty(cause));
                }),
              ),
              Effect.asSome,
              Effect.ensuring(Queue.offer(observed, undefined)),
            ),
        });
        yield* Queue.take(observed).pipe(Effect.timeout("10 seconds"));
        assert.equal(yield* takeDropped, "unknown-workspace");
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(after.runs, 1);
        assert.deepEqual(after.checkpointScopes, before.checkpointScopes);
        assert.deepEqual(adopted, []);
        assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
        assert.equal(dropped(), 1);
        assert.lengthOf(refusals, 1);
        assert.include(refusals[0]!, "known absolute execution directory");
        assert.equal(loads(), initialLoads);
        assert.equal(closes(), 0);
      }),
    { unknownNativeCwd: true },
  ),
);

const isDeferred = Schema.is(OrchestratorProviderWorkDeferredError);

/** A second user turn has ended and its checkpoint is not saved, with native work offered twice. */
const withWorkHeldForCheckpoint = <A, E, R>(
  run: (
    h: Parameters<Parameters<typeof withInitiatedWork>[0]>[0] & {
      readonly saveCheckpoint: Effect.Effect<void>;
      readonly held: OrchestratorProviderWorkDeferredError;
      readonly receipt: Effect.Effect<
        Option.Option<CommandReceiptV2>,
        CommandReceiptStoreV2Error,
        CommandReceiptStoreV2
      >;
    },
  ) => Effect.Effect<A, E, R>,
) =>
  withInitiatedWork((h) =>
    Effect.gen(function* () {
      const capture = yield* h.holdCapture;
      yield* h.orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("second:initiated"),
        threadId,
        messageId: MessageId.make("second-message:initiated"),
        text: "Second user message",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* (yield* h.takeOffer).finish;
      yield* capture.entered;
      const waiting = yield* Queue.unbounded<OrchestratorProviderWorkDeferredError>();
      yield* h.emitWork("held-work", {
        dispatchIfCurrent: (dispatch) =>
          dispatch.pipe(
            Effect.tapError((error) =>
              isDeferred(error) ? Queue.offer(waiting, error) : Effect.void,
            ),
            Effect.asSome,
          ),
      });
      const deferred = yield* Queue.take(waiting).pipe(Effect.timeout("10 seconds"));
      assert.equal(deferred.workId, "held-work");
      // Every new look offers the same command.
      assert.deepEqual(yield* Queue.take(waiting).pipe(Effect.timeout("10 seconds")), deferred);
      const held = yield* h.orchestrator.getThreadProjection(threadId);
      assert.lengthOf(held.runs, 2);
      assert.equal(held.runs[1]?.status, "completed");
      assert.isNull(held.runs[1]?.checkpointId);
      assert.deepEqual(h.adopted, []);
      assert.equal(h.dropped(), 0);
      // Held, not refused: its command has no receipt, so the same command can still be accepted.
      const receipt = Effect.flatMap(CommandReceiptStoreV2, (receipts) =>
        receipts.getByCommandId(deferred.commandId),
      );
      assert.isTrue(Option.isNone(yield* receipt));
      return yield* run({ ...h, saveCheckpoint: capture.release, held: deferred, receipt });
    }),
  );

it.live("holds native work until the turn before it has its checkpoint, then runs it once", () =>
  withWorkHeldForCheckpoint(
    ({
      saveCheckpoint,
      held,
      receipt,
      orchestrator,
      takeOffer,
      waitFor,
      workspaceA,
      adopted,
      dropped,
      prompts,
      closes,
    }) =>
      Effect.gen(function* () {
        yield* saveCheckpoint;
        const work = yield* takeOffer;
        const source = work.input.message.notification?.source;
        assert.equal(source?.kind === "provider_work" ? source.workId : undefined, "held-work");
        const started = yield* waitFor((p) => p.runs.length === 3);
        const before = started.checkpoints.find((row) => row.id === started.runs[1]?.checkpointId);
        assert.equal(before?.status, "ready");
        assert.isTrue(
          yield* (yield* CheckpointStore).hasCheckpointRef({
            cwd: workspaceA,
            checkpointRef: before!.ref,
          }),
        );
        assert.equal(started.runs[2]?.id, work.input.runId);
        const accepted = Option.getOrThrow(yield* receipt);
        assert.equal(accepted.status, "accepted");
        // A replay of the accepted command answers with its first result and starts nothing.
        const origin = source?.kind === "provider_work" ? source : undefined;
        const replay = yield* orchestrator.dispatch({
          type: "provider-work.admit",
          commandId: held.commandId,
          messageId: work.input.message.messageId,
          threadId,
          driver,
          providerInstanceId: instanceId,
          providerThreadId: origin!.providerThreadId,
          providerSessionId: origin!.providerSessionId,
          workId: held.workId,
          modelSelection: origin!.modelSelection,
          runtimePolicy: origin!.runtimePolicy,
          detail: "Extension work held-work",
        });
        assert.equal(replay.sequence, accepted.resultSequence);
        yield* work.finish;
        const settled = yield* waitFor((p) => captured(p.runs[2]));
        assert.lengthOf(settled.runs, 3);
        assert.lengthOf(
          settled.messages.filter((m) => m.notification?.source.kind === "provider_work"),
          1,
        );
        assert.deepEqual(adopted, ["held-work"]);
        assert.equal(dropped(), 0);
        assert.deepEqual(prompts, [
          expectedNativePrompt("First user message"),
          expectedNativePrompt("Second user message"),
        ]);
        assert.equal(closes(), 0);
      }),
  ),
);

it.live.each(["its session closes", "another native thread takes over"] as const)(
  "drops held native work once when %s",
  (loss) =>
    withWorkHeldForCheckpoint(
      ({ orchestrator, saveCheckpoint, receipt, takeDropped, waitFor, adopted, dropped }) =>
        Effect.gen(function* () {
          const { thread, providerThreads } = yield* orchestrator.getThreadProjection(threadId);
          if (loss === "its session closes")
            yield* (yield* ProviderSessionManagerV2).close(providerThreads[0]!.providerSessionId!);
          else
            yield* (yield* EventSinkV2).write({
              events: [
                {
                  id: EventId.make("initiated:other-owner"),
                  type: "thread.metadata-updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: {
                    ...thread,
                    activeProviderThreadId: ProviderThreadId.make("initiated:other-owner"),
                    updatedAt: yield* DateTime.now,
                  },
                },
              ],
            });
          assert.equal(yield* takeDropped.pipe(Effect.timeout("10 seconds")), "held-work");
          assert.equal(Option.getOrThrow(yield* receipt).status, "rejected");
          yield* saveCheckpoint;
          const settled = yield* waitFor((p) => captured(p.runs[1]));
          assert.lengthOf(settled.runs, 2);
          assert.isFalse(
            settled.messages.some((m) => m.notification?.source.kind === "provider_work"),
          );
          assert.deepEqual(adopted, []);
          assert.equal(dropped(), 1);
        }),
    ),
);

it.live("refuses native work from a session that cannot guard its admission", () =>
  withInitiatedWork(
    ({ orchestrator, emitWork, takeDropped, adopted }) =>
      Effect.gen(function* () {
        yield* emitWork("unguarded-work");
        assert.equal(yield* takeDropped.pipe(Effect.timeout("10 seconds")), "unguarded-work");
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
        assert.deepEqual(adopted, []);
      }),
    { withoutAdmission: true },
  ),
);

it.live("admits native work only for its live session, which closes after the commit", () =>
  withInitiatedWork(({ orchestrator, emitWork, closes, opens, closeRequested }) =>
    Effect.gen(function* () {
      const manager = yield* ProviderSessionManagerV2;
      const offered = yield* Deferred.make<void>();
      // The work stays with the provider, so this test alone decides when it is admitted.
      yield* emitWork("guarded-work", {
        dispatchIfCurrent: () =>
          Deferred.succeed(offered, undefined).pipe(Effect.andThen(Effect.succeedNone)),
      });
      yield* Deferred.await(offered).pipe(Effect.timeout("10 seconds"));
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const { id: providerThreadId, providerSessionId } = projection.providerThreads[0]!;
      const identity: ProviderAdapter.ProviderAdapterV2InitiatedWorkIdentity = {
        threadId,
        providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: providerSessionId!,
        workId: "guarded-work",
        modelSelection: selection,
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: projection.providerSessions[0]!.cwd,
        },
      };
      const session = Option.getOrThrow(yield* manager.get(identity.providerSessionId));
      const refused = Effect.die("Refused native work was committed");
      for (const other of [
        { threadId: ThreadId.make("thread:other") },
        { driver: ProviderDriverKind.make("codex") },
        { providerInstanceId: ProviderInstanceId.make("other-instance") },
        { providerSessionId: ProviderSessionId.make("other-session") },
      ])
        assert.isTrue(
          Option.isNone(
            yield* manager.withProviderWorkAdmission({ ...identity, ...other }, session, refused),
          ),
        );
      assert.isTrue(
        Option.isNone(yield* manager.withProviderWorkAdmission(identity, { ...session }, refused)),
      );

      // Nor can another thread or instance open the session that holds the work.
      const open = {
        threadId,
        providerSessionId: identity.providerSessionId,
        modelSelection: selection,
        runtimePolicy: identity.runtimePolicy,
      };
      for (const [other, reason] of [
        [{ threadId: ThreadId.make("thread:other") }, "does not support attaching"],
        [
          { modelSelection: { ...selection, instanceId: ProviderInstanceId.make("other") } },
          "another configured instance",
        ],
      ] as const) {
        const refusal = yield* manager.open({ ...open, ...other }).pipe(Effect.flip);
        assert.include(Cause.pretty(Cause.fail(refusal)), reason);
      }
      assert.strictEqual(
        Option.getOrThrow(yield* manager.get(identity.providerSessionId)),
        session,
      );
      assert.equal(opens(), 1);

      const committing = yield* Deferred.make<void>();
      const commit = yield* Deferred.make<void>();
      const admitting = yield* manager
        .withProviderWorkAdmission(
          identity,
          session,
          Deferred.succeed(committing, undefined).pipe(
            Effect.andThen(Deferred.await(commit)),
            Effect.as("committed"),
          ),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(committing).pipe(Effect.timeout("10 seconds"));
      const closing = yield* manager
        .close(identity.providerSessionId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* closeRequested;
      assert.isUndefined(closing.pollUnsafe());
      assert.isTrue(Option.isSome(yield* manager.get(identity.providerSessionId)));
      assert.equal(closes(), 0);
      yield* Deferred.succeed(commit, undefined);
      assert.deepEqual(yield* Fiber.join(admitting), Option.some("committed"));
      yield* Fiber.join(closing);
      assert.equal(closes(), 1);
      assert.isTrue(
        Option.isNone(yield* manager.withProviderWorkAdmission(identity, session, refused)),
      );
      // A replacement session inherits none of the old one's work.
      const replacement = yield* manager.open(open);
      assert.equal(opens(), 2);
      for (const owner of [session, replacement])
        assert.isTrue(
          Option.isNone(yield* manager.withProviderWorkAdmission(identity, owner, refused)),
        );
      assert.strictEqual(
        Option.getOrThrow(yield* manager.get(identity.providerSessionId)),
        replacement,
      );
    }),
  ),
);

it.live.each([
  { end: "Stop", status: "interrupted" },
  { end: "the end of its session", status: "failed" },
] as const)(
  "ends adopted native work waiting for approval on $end, and the next message runs",
  ({ end, status }) =>
    withInitiatedWork(({ orchestrator, emitWork, takeOffer, waitFor, adopted, dropped, prompts }) =>
      Effect.gen(function* () {
        yield* emitWork("ended-work");
        const { input, ask } = yield* takeOffer;
        yield* ask;
        const running = yield* waitFor((p) => p.runtimeRequests[0]?.status === "pending");
        const turnId = running.runtimeRequests[0]!.providerTurnId;
        const turnOf = (p: OrchestrationV2ThreadProjection) =>
          p.providerTurns.find((turn) => turn.id === turnId);
        const acceptedAt = turnOf(running)?.acceptedAt;
        assert.isDefined(acceptedAt);
        if (end === "Stop")
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop:initiated"),
            threadId,
            runId: input.runId,
            holdQueue: true,
          });
        else
          yield* (yield* ProviderSessionManagerV2).close(
            running.providerThreads[0]!.providerSessionId!,
          );
        const ended = yield* waitFor(
          (p) => p.runs[1]?.status === status && turnOf(p)?.status === status,
        );
        assert.equal(ended.runs[1]?.id, input.runId);
        // Nobody can answer the approval any more; that Pi had accepted the work stays true.
        assert.equal(ended.runtimeRequests[0]?.status, "cancelled");
        assert.equal(
          ended.turnItems.find((item) => item.type === "approval_request")?.status,
          "cancelled",
        );
        assert.equal(turnOf(ended)?.nativeAcceptance, "accepted");
        assert.deepEqual(turnOf(ended)?.acceptedAt, acceptedAt);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("after:initiated"),
          threadId,
          messageId: MessageId.make("after-message:initiated"),
          text: "Message after the work",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* (yield* takeOffer).finish;
        const settled = yield* waitFor((p) => p.runs[2]?.status === "completed");
        assert.equal(settled.runs[1]?.status, status);
        assert.equal(turnOf(settled)?.status, status);
        assert.equal(turnOf(settled)?.nativeAcceptance, "accepted");
        assert.deepEqual(turnOf(settled)?.acceptedAt, acceptedAt);
        assert.lengthOf(settled.runs, 3);
        assert.deepEqual(adopted, ["ended-work"]);
        assert.equal(dropped(), 0);
        assert.deepEqual(prompts, [
          expectedNativePrompt("First user message"),
          expectedNativePrompt("Message after the work"),
        ]);
      }),
    ),
);

it.live("leaves nothing of native work whose commit is interrupted, and drops it once", () =>
  Effect.gen(function* () {
    const rows = (commandId: CommandId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return {
          receipts:
            yield* sql`SELECT status FROM orchestration_command_receipts WHERE command_id = ${commandId}`,
          events:
            yield* sql`SELECT sequence FROM orchestration_events WHERE command_id = ${commandId}`,
          effects:
            yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox WHERE command_id = ${commandId}`,
          runs: yield* sql`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} AND ordinal > 1`,
        };
      }).pipe(Effect.orDie);
    const interrupted = yield* Deferred.make<{
      readonly commandId: CommandId;
      readonly sql: SqlClient.SqlClient;
    }>();
    yield* withInitiatedWork(
      ({ orchestrator, emitWork, takeDropped, adopted, dropped, prompts }) =>
        Effect.gen(function* () {
          yield* emitWork("interrupted-work");
          const { commandId, sql } = yield* Deferred.await(interrupted).pipe(
            Effect.timeout("10 seconds"),
          );
          assert.equal(yield* takeDropped.pipe(Effect.timeout("10 seconds")), "interrupted-work");
          assert.deepEqual(
            yield* rows(commandId).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
            {
              receipts: [],
              events: [],
              effects: [],
              runs: [],
            },
          );
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.lengthOf(after.runs, 1);
          assert.lengthOf(after.providerTurns, 1);
          assert.isFalse(
            after.messages.some((m) => m.notification?.source.kind === "provider_work"),
          );
          assert.deepEqual(adopted, []);
          assert.equal(dropped(), 1);
          assert.deepEqual(prompts, [expectedNativePrompt("First user message")]);
        }),
      {
        beforeCommit: (commandId) =>
          Effect.gen(function* () {
            const written = yield* rows(commandId);
            assert.deepEqual(written.receipts, [{ status: "accepted" }]);
            assert.isNotEmpty(written.events);
            assert.isNotEmpty(written.effects);
            assert.lengthOf(written.runs, 1);
            yield* Deferred.succeed(interrupted, {
              commandId,
              sql: yield* SqlClient.SqlClient,
            });
            return yield* Effect.interrupt;
          }),
      },
    );
  }),
);
