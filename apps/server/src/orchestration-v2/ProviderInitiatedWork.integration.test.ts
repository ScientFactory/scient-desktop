import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { awaitThreadProjection } from "../../testkit/awaitThreadProjection.testkit.ts";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as ProviderInstances from "../provider/ProviderInstanceRegistry.ts";
import { CheckpointStore } from "../checkpointing/CheckpointStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { OrchestratorV2, type OrchestratorV2Error } from "./Orchestrator.ts";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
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

type Offer = { input: ProviderAdapterTurnInput; finish: Effect.Effect<void> };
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
    loads: () => number;
    markNativeRunning: Effect.Effect<void>;
    waitFor: (
      predicate: (p: OrchestrationV2ThreadProjection) => boolean,
    ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  }) => Effect.Effect<A, E, R>,
  options: {
    manualWorker?: boolean;
    restricted?: boolean;
    unknownNativeCwd?: boolean;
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
      const database = SqlitePersistenceMemory;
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
            getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
            planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
            openSession: (input) =>
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                const generationFence = yield* Semaphore.make(1);
                let live = true;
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
                  capabilities: CodexProviderCapabilities,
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
                  withInitiatedWorkAdmission: (identity, commit) =>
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
                        return Option.none();
                      return Option.some(yield* commit);
                    }).pipe(generationFence.withPermits(1)),
                  invalidateInitiatedWork: (reserve = Effect.succeed(true)) =>
                    Effect.gen(function* () {
                      if (!(yield* reserve)) return false;
                      live = false;
                      buffered.clear();
                      return true;
                    }).pipe(generationFence.withPermits(1)),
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
                        },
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
                      yield* Queue.offer(offers, { input: turn, finish });
                    }),
                  steerTurn: unused,
                  interruptTurn: unused,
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
          loads: () => loads,
          markNativeRunning: Effect.suspend(() => markNativeRunning),
          dropped: () => dropped,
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
