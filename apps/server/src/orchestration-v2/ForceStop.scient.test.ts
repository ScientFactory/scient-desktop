import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeScriptedProviderAdapter,
  type ScriptedStartedTurn,
} from "../../testkit/McpToolkitSupport.ts";
import { type EventRow, eventsFor } from "../../testkit/EventRows.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const otherInstanceId = ProviderInstanceId.make("codex-other");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const threadId = ThreadId.make("thread:force-stop");
const layerDatabase = SqlitePersistence.layerMemory;

const layerServices = (adapters: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]>) =>
  Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "force-stop" },
      ProviderAdapterRegistry.layerFromAdapters(adapters),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  ).pipe(
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );

// Runs in the tests on this layer never reach a provider.
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    layerServices([
      makeScriptedProviderAdapter({
        instanceId,
        driver,
        model: modelSelection.model,
        cwd: "/unused",
        capabilities: CodexProviderCapabilities,
        turns: [],
      }),
    ]),
  ),
);

const createThread = (worktreePath: string | null = null) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project:force-stop"),
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath,
      createdBy: "user",
      creationSource: "web",
    }),
  );

const send = (
  text: string,
  type: "start_immediately" | "queue_after_active",
  options: { readonly modelSelection?: typeof modelSelection; readonly freshContext?: true } = {},
) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${text}`),
      threadId,
      messageId: MessageId.make(`message:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      ...options,
      createdBy: "user",
      creationSource: "web",
    }),
  );

const apply = (row: EventRow) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    for (const event of eventsFor([row], yield* DateTime.now, threadId)) {
      yield* projections.apply(event);
    }
  });

/** A run the provider reports as running, whose turn is in `turnStatus`. */
const runningRun = (turnStatus: "running" | "completed") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* createThread();
    yield* send("work", "start_immediately");
    const now = yield* DateTime.now;
    const completedAt = turnStatus === "completed" ? now : null;
    const started = yield* orchestrator.getThreadProjection(threadId);
    const run = started.runs[0]!;
    const attempt = started.attempts[0]!;
    const providerThreadId = run.providerThreadId!;
    const providerTurnId = ProviderTurnId.make("provider-turn:force-stop");
    yield* apply({
      type: "run.updated",
      payload: { ...run, status: "running", startedAt: now, activeAttemptId: attempt.id },
    });
    yield* apply({
      type: "run-attempt.updated",
      payload: { ...attempt, status: turnStatus, startedAt: now, completedAt },
    });
    yield* apply({
      type: "provider-turn.updated",
      payload: {
        id: providerTurnId,
        providerThreadId,
        nodeId: run.rootNodeId!,
        runAttemptId: attempt.id,
        nativeTurnRef: null,
        ordinal: 1,
        status: turnStatus,
        startedAt: now,
        completedAt,
      },
    });
    return { orchestrator, started, run, providerThreadId, providerTurnId, now };
  });

const interruptResult = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.find((item) => item.type === "run_interrupt_result");

it.effect("succeeds when its target finishes before the interrupt", () =>
  Effect.gen(function* () {
    const preflightFinished = yield* Deferred.make<void>();
    const resumeForceStop = yield* Deferred.make<void>();
    const layerRace = layerTest.pipe(
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () =>
            Deferred.succeed(preflightFinished, undefined).pipe(
              Effect.andThen(Deferred.await(resumeForceStop)),
              Effect.as(false),
            ),
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { orchestrator, run, now } = yield* runningRun("running");
      const stopping = yield* threads
        .forceStopThread({ threadId, runId: run.id })
        .pipe(Effect.forkChild);
      yield* Deferred.await(preflightFinished);
      yield* apply({
        type: "run.updated",
        payload: { ...run, status: "completed", startedAt: now, completedAt: now },
      });
      yield* Deferred.succeed(resumeForceStop, undefined);

      assert.equal((yield* Fiber.join(stopping)).outcome, "released");
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(runs[0]?.status, "completed");
    }).pipe(Effect.provide(layerRace));
  }),
);

it.effect("an unanswered Stop is flagged until Force stop ends the run with its own reason", () =>
  Effect.gen(function* () {
    const { orchestrator, run, providerThreadId, providerTurnId, now } =
      yield* runningRun("running");
    yield* apply({
      type: "turn-item.updated",
      payload: {
        id: TurnItemId.make("turn-item:force-stop:interrupt-request"),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId!,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1_000,
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: "Stopped by user",
      },
    });
    const target = { threadId, providerThreadId, providerTurnId };

    yield* orchestrator.dispatch({
      ...target,
      type: "thread.interrupt.unresponsive",
      commandId: CommandId.make("force-stop:unresponsive"),
    });
    const flagged = yield* orchestrator.getThreadProjection(threadId);
    const request = flagged.turnItems.find((item) => item.type === "run_interrupt_request");
    assert.isDefined(request?.unresponsiveAt);
    assert.equal(flagged.runs[0]?.status, "running");

    yield* orchestrator.dispatch({
      ...target,
      type: "thread.background-work.settle",
      commandId: CommandId.make("force-stop:settle"),
      reason: "Force stopped by user",
    });
    const settled = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(settled.runs[0]?.status, "interrupted");
    assert.equal(interruptResult(settled)?.message, "Force stopped by user");

    // A provider confirming late changes nothing once the run has ended.
    const late = yield* orchestrator.dispatch({
      ...target,
      type: "thread.interrupt.unresponsive",
      commandId: CommandId.make("force-stop:late-unresponsive"),
    });
    assert.lengthOf(late.storedEvents, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["Stop", "Force stop"] as const)(
  "%s ends a running run whose provider turn completed and whose session is gone",
  (action) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { orchestrator, started, providerThreadId, now } = yield* runningRun("completed");
      yield* apply({
        type: "provider-thread.updated",
        payload: {
          ...started.providerThreads.find((thread) => thread.id === providerThreadId)!,
          providerSessionId: ProviderSessionId.make("session:gone"),
        },
      });
      yield* send("follow", "queue_after_active");
      yield* action === "Stop"
        ? orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("stop"),
            threadId,
          })
        : threads.forceStopThread({ threadId });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs[0]?.status, "interrupted");
      assert.deepInclude(stopped.attempts[0], { status: "completed", completedAt: now });
      assert.equal(
        interruptResult(stopped)?.message,
        action === "Stop" ? "Stopped by user" : "Force stopped by user",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { followUp: "started its turn", startedBeforeRelease: true },
  { followUp: "was promoted", startedBeforeRelease: false },
  { followUp: "switched provider instance", startedBeforeRelease: true, switchesInstance: true },
  { followUp: "has fresh context", startedBeforeRelease: true, freshContext: true },
  { followUp: "is sent after a Stop hung", startedBeforeRelease: false, afterHungStop: true },
])(
  "keeps only the session of a follow-up that $followUp",
  ({
    startedBeforeRelease,
    switchesInstance = false,
    freshContext = false,
    afterHungStop = false,
  }) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("force-stop-follow-up");
      const started: ScriptedStartedTurn[] = [];
      const interrupted: ProviderAdapter.ProviderAdapterInterruptInput[] = [];
      const interruptStarted = yield* Deferred.make<void>();
      let opened = 0;
      const liveAdapter = (
        instanceId: ProviderInstanceId,
      ): ProviderAdapter.ProviderAdapter["Service"] => {
        const scripted = makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: CodexProviderCapabilities,
          turns: started,
          onInterrupt: (interrupt) => {
            interrupted.push(interrupt);
            return afterHungStop
              ? Deferred.succeed(interruptStarted, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.void;
          },
        });
        return {
          ...scripted,
          // Fresh context on a one-thread-per-session provider puts the follow-up on its own
          // session. The session itself reports shared threads so fresh-context cleanup leaves
          // the stopped run's session to Force stop, as pending background work would.
          getCapabilities: () =>
            Effect.succeed({
              ...CodexProviderCapabilities,
              sessions: {
                ...CodexProviderCapabilities.sessions,
                ...(freshContext ? { supportsMultipleProviderThreadsPerSession: false } : {}),
              },
            }),
          openSession: (input) =>
            Effect.map(scripted.openSession(input), (session) => {
              opened += 1;
              return {
                ...session,
                ensureThread: (thread) =>
                  Effect.map(session.ensureThread(thread), (providerThread) => ({
                    ...providerThread,
                    id: ProviderThreadId.make(
                      `provider-thread:${input.providerSessionId}:${thread.threadId}`,
                    ),
                  })),
              };
            }),
        };
      };
      // The user resumes the held queue during cleanup; optionally the follow-up's turn starts
      // before Force stop releases the session.
      const layerSessionsStartingFollowUpFirst = Layer.effect(
        ProviderSessionManager.ProviderSessionManagerV2,
        Effect.gen(function* () {
          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const resume = orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("resume"),
            threadId,
          });
          return ProviderSessionManager.ProviderSessionManagerV2.of({
            ...sessions,
            releaseUnlessBusy: (input) =>
              resume.pipe(
                Effect.andThen(startedBeforeRelease ? worker.drain() : Effect.void),
                Effect.orDie,
                Effect.andThen(sessions.releaseUnlessBusy(input)),
              ),
          });
        }),
      );
      // Fresh, so it builds against the wrapped session manager.
      const layerLive = Layer.fresh(ThreadManagementService.layer).pipe(
        Layer.provide(layerSessionsStartingFollowUpFirst),
        Layer.provideMerge(layerServices([liveAdapter(instanceId), liveAdapter(otherInstanceId)])),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const nextEvent = (matches: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(matches),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        const runs = Effect.map(orchestrator.getThreadProjection(threadId), (p) => p.runs);
        yield* createThread(cwd);
        const firstRunning = yield* nextEvent(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* send("first", "start_immediately");
        yield* worker.drain();
        yield* Fiber.join(firstRunning);
        const firstSessionId = started[0]!.turn.providerThread.providerSessionId!;
        const released = { outcome: "released", sharedWithThreadIds: [] } as const;

        if (afterHungStop) {
          const runId = (yield* runs)[0]!.id;
          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("hung-stop"),
            threadId,
          });
          const stopWorker = yield* worker.drain().pipe(Effect.forkScoped);
          yield* Deferred.await(interruptStarted);
          yield* TestClock.adjust(ProviderSessionManager.PROVIDER_INTERRUPT_TIMEOUT_MS);
          yield* Fiber.join(stopWorker);
          assert.lengthOf(interrupted, 1);
          assert.equal((yield* runs)[0]?.status, "running");

          assert.deepEqual(yield* threads.forceStopThread({ threadId, runId }), released);
          assert.equal((yield* runs)[0]?.status, "interrupted");
          assert.isFalse(yield* sessions.isLive(firstSessionId));

          yield* send("follow-up", "start_immediately");
          yield* worker.drain();
          const retry = yield* Effect.flip(threads.forceStopThread({ threadId, runId }));
          assert.equal(retry.reason, "superseded");
        } else {
          yield* send("follow-up", "queue_after_active", {
            ...(switchesInstance
              ? { modelSelection: { ...modelSelection, instanceId: otherInstanceId } }
              : {}),
            ...(freshContext ? { freshContext } : {}),
          });
          assert.deepEqual(
            yield* threads.forceStopThread({ threadId }),
            released,
            "the follow-up's thread was detached as if its session were shared",
          );
        }
        yield* worker.drain();

        assert.deepEqual(
          started.map(({ turn }) => turn.runOrdinal),
          [1, 2],
          "the follow-up did not start its turn",
        );
        const ownSession = switchesInstance || freshContext || afterHungStop;
        assert.equal(opened, ownSession ? 2 : 1, "unexpected number of provider sessions");
        const { turn: followUp, events } = started[1]!;
        const providerSessionId = followUp.providerThread.providerSessionId!;
        assert.equal(
          yield* sessions.isLive(firstSessionId),
          !ownSession,
          "the stopped run's session was kept for a follow-up on another session",
        );
        assert.isFalse(
          interrupted.some((interrupt) => interrupt.providerTurnId.includes(followUp.attemptId)),
          "the follow-up's turn was interrupted",
        );
        assert.isTrue(
          yield* sessions.isLive(providerSessionId),
          "the session the follow-up's turn runs on was released",
        );

        // The first run's provider never confirms the stop; the follow-up's turn ends normally.
        // Its run settles on its own ingestion fiber, after the stopped run's stream ends.
        const followUpCompleted = yield* nextEvent(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === followUp.runId &&
            event.payload.status === "completed",
        );
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: followUp.providerThread.id,
          providerTurnId: ProviderTurnId.make(`provider-turn:${followUp.attemptId}`),
          runOrdinal: followUp.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* worker.drain();
        yield* Fiber.join(followUpCompleted);
        yield* TestClock.adjust("31 minutes");
        assert.isFalse(
          yield* sessions.isLive(providerSessionId),
          "the stopped run's unconfirmed turn kept the session from going idle",
        );
      }).pipe(Effect.provide(layerLive));
    }),
);
