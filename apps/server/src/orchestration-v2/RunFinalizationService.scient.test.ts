import { assert, it } from "@effect/vitest";
import { CheckpointScopeId, CommandId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as CheckpointCapture from "./CheckpointCaptureService.ts";
import * as CheckpointRollback from "./CheckpointRollbackService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessions from "./ProviderSessionManager.ts";
import * as ProviderTurnControl from "./ProviderTurnControlService.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunFinalization from "./RunFinalizationService.ts";
import * as RuntimeRequests from "./RuntimeRequestService.ts";
import { ConversationForkService } from "./scient-fork/ConversationForkService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadTitles from "./ThreadTitleRegenerationService.ts";

const ended = {
  threadId: ThreadId.make("thread-ended"),
  runId: RunId.make("run-ended"),
  scopeId: CheckpointScopeId.make("scope-ended"),
};
const captureEffect = {
  id: "capture",
  commandId: CommandId.make("command-capture"),
  threadId: ended.threadId,
  request: { type: "checkpoint.capture" as const, runId: ended.runId, scopeId: ended.scopeId },
};
const nextStartEffect = {
  id: "start",
  commandId: CommandId.make("command-start"),
  threadId: ended.threadId,
  request: { type: "provider-turn.start" as const, runId: RunId.make("run-next") },
};

/** The real effect worker and queue. Git's status is always too slow after a capture. */
const queueLayer = (
  calls: Array<string>,
  capture: Effect.Effect<void, CheckpointCapture.CheckpointCaptureExecutionError>,
) => {
  const projections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getCheckpointRefresh: () =>
      Effect.succeed({ scopes: [{ id: ended.scopeId, cwd: "/repo", hasCheckpointForRun: false }] }),
    getThreadShell: () => Effect.succeed(null),
  });
  const observer = RunFinalization.layerObserver.pipe(
    Layer.provide(
      Layer.mergeAll(
        projections,
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
        Layer.mock(WorkspaceEntries.WorkspaceEntries)({ refresh: () => Effect.void }),
        Layer.mock(PullRequestService.PullRequestService)({
          refreshAfterTurn: () => Effect.void,
          pollsChecks: () => false,
        }),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshLocalStatus: () =>
            Effect.suspend(() => {
              calls.push("refresh");
              return Effect.fail(
                new GitCommandError({
                  operation: "statusDetailsLocal",
                  command: "git",
                  cwd: "/repo",
                  detail: "VCS process timed out after 30000ms",
                }),
              );
            }),
        }),
      ),
    ),
  );
  const finalization = RunFinalization.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        projections,
        observer,
        Layer.succeed(CheckpointCapture.CheckpointCaptureServiceV2, {
          execute: () =>
            Effect.suspend(() => {
              calls.push("capture");
              return capture;
            }),
        }),
      ),
    ),
  );
  const executor = EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        finalization,
        projections,
        ServerSettings.layerTest(),
        Layer.mock(ProviderTurnStart.ProviderTurnStartServiceV2)({
          start: () => Effect.sync(() => void calls.push("start")),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          recoverDelegatedTask: () => Effect.void,
        }),
        Layer.mock(ProviderSessions.ProviderSessionManagerV2)({}),
        Layer.mock(ProviderTurnControl.ProviderTurnControlServiceV2)({}),
        Layer.mock(CheckpointRollback.CheckpointRollbackServiceV2)({}),
        Layer.mock(RuntimeRequests.RuntimeRequestServiceV2)({}),
        Layer.mock(ThreadTitles.ThreadTitleRegenerationService)({}),
        Layer.mock(ConversationForkService)({}),
        Layer.mock(ProjectionMaintenance.ProjectionMaintenanceV2)({}),
      ),
    ),
  );
  return EffectWorker.layer.pipe(
    Layer.provideMerge(Layer.merge(executor, makePersistenceLayers().layerEffectOutbox)),
  );
};

it.effect.each([
  {
    name: "starts after a capture whose status refresh failed",
    drained: 2,
    calls: ["capture", "refresh", "start"],
    capture: ["succeeded", 1],
    start: ["succeeded", 1],
  },
  {
    name: "stays queued behind a capture that failed",
    failure: new CheckpointCapture.CheckpointCaptureExecutionError({
      ...ended,
      cause: "checkpoint storage unavailable",
    }),
    drained: 1,
    calls: ["capture"],
    capture: ["pending", 1],
    start: ["pending", 0],
  },
])("the next turn $name", (row) => {
  const calls: Array<string> = [];
  return Effect.gen(function* () {
    const queue = yield* EffectOutbox.EffectOutboxV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* queue.enqueue([captureEffect, nextStartEffect]);

    assert.equal(yield* worker.drain(2), row.drained);
    const stored = (id: string) => queue.get(id).pipe(Effect.map(Option.getOrThrow));
    const captured = yield* stored("capture");
    const started = yield* stored("start");
    assert.deepEqual([captured.status, captured.attemptCount], row.capture);
    assert.deepEqual([started.status, started.attemptCount], row.start);
    if (row.failure) assert.include(captured.lastError, "checkpoint storage unavailable");
    else assert.isNull(captured.lastError);
    assert.deepEqual(calls, row.calls);
  }).pipe(Effect.provide(queueLayer(calls, row.failure ? Effect.fail(row.failure) : Effect.void)));
});

// A run completes before its capture, so the next turn's start is queued while the capture runs.
it.effect("the next turn waits for a capture that is already running", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const capturing = yield* Deferred.make<void>();
    const captured = yield* Deferred.make<void>();
    const capture = Deferred.succeed(capturing, undefined).pipe(
      Effect.andThen(Deferred.await(captured)),
    );
    yield* Effect.gen(function* () {
      const queue = yield* EffectOutbox.EffectOutboxV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* queue.enqueue([captureEffect]);
      const draining = yield* Effect.forkChild(worker.drain(2));
      yield* Deferred.await(capturing);

      yield* queue.enqueue([nextStartEffect]);
      assert.isTrue(Option.isNone(yield* queue.claimNext({ workerId: "second-slot" })));
      assert.deepEqual(calls, ["capture"]);

      yield* Deferred.succeed(captured, undefined);
      assert.equal(yield* Fiber.join(draining), 2);
      assert.deepEqual(calls, ["capture", "refresh", "start"]);
    }).pipe(Effect.provide(queueLayer(calls, capture)));
  }),
);

// The worker retries a failed capture and holds the thread's next turn behind it, but only when it
// hears about the failure.
it.effect("reports a failed capture instead of finishing the run's finalization", () => {
  const run = {
    threadId: ThreadId.make("thread-failed-capture"),
    runId: RunId.make("run-failed-capture"),
    scopeId: CheckpointScopeId.make("scope-failed-capture"),
  };
  const failure = new CheckpointCapture.CheckpointCaptureExecutionError(run);
  return Effect.gen(function* () {
    const finalization = yield* RunFinalization.RunFinalizationService;
    const error = yield* Effect.flip(finalization.finalize(run));
    assert.equal(error.operation, "capture-checkpoint");
    assert.strictEqual(error.cause, failure);
  }).pipe(
    Effect.provide(
      RunFinalization.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(CheckpointCapture.CheckpointCaptureServiceV2, {
              execute: () => Effect.fail(failure),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getCheckpointRefresh: () => Effect.succeed({ scopes: [] }),
            }),
            Layer.mock(RunFinalization.RunFinalizationObserver)({}),
          ),
        ),
      ),
    ),
  );
});

// A rewind re-reads the root with every repository; a later turn re-reads only what it changed.
it.effect("a newer repository refresh never drops a pending folder it does not re-read", () => {
  const threadId = ThreadId.make("thread-overlapping-refreshes");
  const rewound = ["/repo", "/api", "/web", "/docs", "/lib", "/site"];
  const gate = Deferred.makeUnsafe<void>();
  const saturated = Deferred.makeUnsafe<void>();
  const settled = Deferred.makeUnsafe<void>();
  const completed = new Set<string>();
  let inFlight = 0;
  const layer = RunFinalization.layerObserver.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
        Layer.mock(WorkspaceEntries.WorkspaceEntries)({ refresh: () => Effect.void }),
        Layer.mock(PullRequestService.PullRequestService)({
          refreshAfterTurn: () => Effect.void,
          pollsChecks: () => false,
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshLocalStatus: (cwd) =>
            Effect.gen(function* () {
              inFlight++;
              if (inFlight === 4) yield* Deferred.succeed(saturated, undefined);
              yield* Deferred.await(gate);
              completed.add(cwd);
              if (completed.size === rewound.length) yield* Deferred.succeed(settled, undefined);
              return {
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: true,
                refName: "main",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              };
            }).pipe(
              Effect.onInterrupt(() =>
                cwd === "/api" ? Effect.void : Deferred.succeed(settled, undefined),
              ),
              Effect.ensuring(Effect.sync(() => inFlight--)),
            ),
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const observer = yield* RunFinalization.RunFinalizationObserver;
    yield* observer.refreshRepositories({ threadId, cwds: rewound });
    yield* Deferred.await(saturated);
    yield* observer.refreshRepositories({ threadId, cwds: ["/api"] });
    yield* Deferred.succeed(gate, undefined);
    yield* Deferred.await(settled);
    assert.deepEqual([...completed].toSorted(), rewound.toSorted());
  }).pipe(Effect.provide(layer));
});
