import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings as ContractServerSettings,
} from "@t3tools/contracts/settings";
import { EventId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitManager from "../git/GitManager.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { OrchestrationThreadSettleBlockedError } from "./Errors.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const NOW = "2026-08-28T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("settlement-project");
const THREAD_ID = ThreadId.make("branch-thread");
const WORKSPACE_ROOT = "/workspace/project";

type AutoSettleCommand = Extract<OrchestrationV2Command, { readonly type: "thread.auto-settle" }>;

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: WORKSPACE_ROOT,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: NOW,
};

// A branch thread whose user finished before the pull request merged.
const branchThread: ProjectionStore.ProjectionSettlementCandidate = {
  id: THREAD_ID,
  projectId: PROJECT_ID,
  branch: "saved-feature",
  worktreePath: null,
  lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
  pullRequests: [],
  linkedPullRequest: null,
  branchPullRequest: null,
  createdAt: DateTime.makeUnsafe("2026-08-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
  archivedAt: null,
  settledOverride: null,
  pinnedAt: null,
  autoSettleDisabledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  latestRunId: null,
  latestRunRequestedAt: null,
  latestRunStartedAt: null,
  latestRunCompletedAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
  latestUserMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
  latestResumingMessageAt: DateTime.makeUnsafe("2026-08-27T00:00:00.000Z"),
  status: "idle",
  activityRunStartedAt: null,
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  pendingGuestMessageCount: 0,
  lastSnoozeWakeAt: null,
};

const branchPullRequest = (state: "open" | "merged") =>
  ({
    number: 42,
    title: "Pull request",
    url: "https://example.test/owner/repository/pull/42",
    baseRef: "main",
    headRef: "saved-feature",
    state,
    repositoryKey: "example.test/owner/repository",
    updatedAt: NOW,
    closedAt: null,
    mergedAt: state === "merged" ? NOW : null,
  }) satisfies GitManager.GitBranchPullRequest;

const mergeEvent = (number: number): PullRequestService.PullRequestMergeEvent => ({
  projectId: PROJECT_ID,
  repository: "owner/repository",
  number,
  mergedAt: NOW,
});

const makeHarness = Effect.fn("makeScientSettlementHarness")(function* (
  settings: ContractServerSettings,
) {
  const commands = yield* Ref.make<ReadonlyArray<AutoSettleCommand>>([]);
  const dispatched = yield* Deferred.make<void>();
  const pullRequestState = yield* Ref.make<"open" | "merged">("open");
  const merges = yield* PubSub.unbounded<PullRequestService.PullRequestMergeEvent>();
  const firstCandidateRead = yield* Deferred.make<void>();
  const invalidations = yield* Ref.make(0);
  const secondMergeSweepStarted = yield* Deferred.make<void>();

  const dependencies = Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamReactorEvents: () => Stream.never,
      dispatch: (command) =>
        command.type === "thread.auto-settle"
          ? Ref.update(commands, (recorded) => [...recorded, command]).pipe(
              Effect.andThen(Deferred.succeed(dispatched, undefined)),
              Effect.as({ sequence: 1, storedEvents: [] }),
            )
          : Effect.die(new Error(`Unexpected command: ${command.type}`)),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getSettlementCandidates: (threadId) =>
        Deferred.succeed(firstCandidateRead, undefined).pipe(
          Effect.as(threadId === undefined || threadId === THREAD_ID ? [branchThread] : []),
        ),
      getThreadsWithPullRequests: () => Effect.succeed([]),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () => Effect.succeed([project]),
      getShell: () => Effect.succeedSome(project),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(settings),
      subscribeChanges: Effect.succeed(Stream.never),
    }),
    Layer.mock(GitManager.GitManager)({
      branchPullRequest: () => Ref.get(pullRequestState).pipe(Effect.map(branchPullRequest)),
      // A merge sweep invalidates the checkout first; the second merge's sweep stops here, so
      // the first sweep has finished by the time the test reads the commands.
      invalidateStatus: () =>
        Ref.updateAndGet(invalidations, (count) => count + 1).pipe(
          Effect.flatMap((count) =>
            count === 2
              ? Deferred.succeed(secondMergeSweepStarted, undefined).pipe(
                  Effect.andThen(Effect.never),
                )
              : Effect.void,
          ),
        ),
    }),
    Layer.mock(PullRequestService.PullRequestService)({
      subscribeMerges: PubSub.subscribe(merges).pipe(Effect.map(Stream.fromSubscription)),
      subscribeRefreshes: Stream.never,
      pollsChecks: () => false,
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () => Effect.succeed(null),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      hasActiveSubprocess: () => Effect.succeed(false),
      closeOnSettle: () => Effect.void,
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
    Layer.mock(ThreadCommandExecutor.ThreadCommandExecutor)({}),
    Layer.mock(PendingSettleScripts.PendingSettleScripts)({
      unstarted: [],
      has: () => false,
      isQueued: () => false,
      track: () => (effect) => effect,
    }),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(1)),
    ),
    FileSystem.layerNoop({ exists: () => Effect.succeed(false) }),
    Path.layer,
  );

  return {
    commands,
    dispatched,
    pullRequestState,
    firstCandidateRead,
    secondMergeSweepStarted,
    publishMerge: (number: number) => PubSub.publish(merges, mergeEvent(number)),
    dependencies,
  };
});

// Scient settles on a merged pull request only when the user opts in.
it.effect.each([
  { label: "keeps the thread open under the default", onMerge: undefined, settles: false },
  { label: "settles the thread once the user opts in", onMerge: true, settles: true },
] as const)("a published pull request merge $label", ({ onMerge, settles }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    assert.isFalse(DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge);
    const harness = yield* makeHarness(
      onMerge === undefined
        ? DEFAULT_SERVER_SETTINGS
        : { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleOnMerge: onMerge },
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadSettlementService.make;
      yield* service.start();
      yield* Deferred.await(harness.firstCandidateRead);
      yield* service.drain;
      // The open pull request settles nothing before the merge.
      assert.deepStrictEqual(yield* Ref.get(harness.commands), []);

      yield* Ref.set(harness.pullRequestState, "merged");
      yield* harness.publishMerge(42);
      if (settles) yield* Deferred.await(harness.dispatched);
      yield* harness.publishMerge(43);
      yield* Deferred.await(harness.secondMergeSweepStarted);

      const commands = yield* Ref.get(harness.commands);
      assert.deepStrictEqual(
        commands.map((command) => command.threadId),
        settles ? [THREAD_ID] : [],
      );
      if (settles) {
        assert.deepStrictEqual(commands[0]?.settledAt, branchThread.latestUserMessageAt);
      }
    }).pipe(Effect.provide(harness.dependencies));
  }).pipe(Effect.scoped),
);

const DELEGATED_THREAD_ID = ThreadId.make("delegated-thread");

// thread.settle refuses a delegated thread while it holds a queued message or background work.
const makeRefusingHarness = Effect.fn("makeRefusingSettlementHarness")(function* () {
  const thread = yield* Ref.make<ProjectionStore.ProjectionSettlementCandidate>({
    ...branchThread,
    id: DELEGATED_THREAD_ID,
    branch: null,
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: THREAD_ID,
      relationshipToParent: "subagent",
    },
  });
  const attempts = yield* Ref.make(0);
  const sweeps = yield* Ref.make(0);
  const threadSweepStarted = yield* Deferred.make<void>();
  const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const harness = yield* makeHarness(DEFAULT_SERVER_SETTINGS);
  const dependencies = Layer.mergeAll(
    harness.dependencies,
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamReactorEvents: () => Stream.fromPubSub(events),
      dispatch: (command) =>
        command.type === "thread.auto-settle"
          ? Ref.update(attempts, (count) => count + 1).pipe(
              Effect.andThen(
                Effect.fail(
                  new Orchestrator.OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: "thread.settle",
                    cause: new OrchestrationThreadSettleBlockedError({
                      threadId: command.threadId,
                      detail: `Thread ${command.threadId} has a queued message.`,
                    }),
                  }),
                ),
              ),
            )
          : Effect.die(new Error(`Unexpected command: ${command.type}`)),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getSettlementCandidates: (threadId) =>
        Ref.update(sweeps, (count) => count + 1).pipe(
          Effect.andThen(
            threadId === undefined ? Effect.void : Deferred.succeed(threadSweepStarted, undefined),
          ),
          Effect.andThen(Ref.get(thread)),
          Effect.map((candidate) =>
            threadId === undefined || threadId === DELEGATED_THREAD_ID ? [candidate] : [],
          ),
        ),
      getThreadsWithPullRequests: () => Effect.succeed([]),
    }),
  );
  return { thread, attempts, sweeps, threadSweepStarted, events, dependencies };
});

const scheduledSweeps = (service: Effect.Success<typeof ThreadSettlementService.make>) =>
  Effect.fn(function* (minutes: number) {
    for (let minute = 0; minute < minutes; minute++) {
      yield* TestClock.adjust("1 minute");
      yield* service.drain;
    }
  });

it.effect("a refused delegated thread is not offered again on every scheduled sweep", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const harness = yield* makeRefusingHarness();
    yield* Effect.gen(function* () {
      const service = yield* ThreadSettlementService.make;
      yield* service.start();
      const sweepFor = scheduledSweeps(service);
      yield* sweepFor(10);
      assert.isAtLeast(yield* Ref.get(harness.sweeps), 10);
      assert.strictEqual(yield* Ref.get(harness.attempts), 1);

      // Still refused, the thread is offered again only after a long wait.
      yield* sweepFor(25);
      assert.strictEqual(yield* Ref.get(harness.attempts), 2);
    }).pipe(Effect.provide(harness.dependencies));
  }).pipe(Effect.scoped),
);

it.effect("a refused thread that changed is offered again on the next scheduled sweep", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const harness = yield* makeRefusingHarness();
    yield* Effect.gen(function* () {
      const service = yield* ThreadSettlementService.make;
      yield* service.start();
      const sweepFor = scheduledSweeps(service);
      yield* sweepFor(2);
      assert.strictEqual(yield* Ref.get(harness.attempts), 1);

      yield* Ref.update(harness.thread, (thread) => ({
        ...thread,
        updatedAt: DateTime.makeUnsafe(NOW),
      }));
      yield* sweepFor(1);
      assert.strictEqual(yield* Ref.get(harness.attempts), 2);
    }).pipe(Effect.provide(harness.dependencies));
  }).pipe(Effect.scoped),
);

it.effect("a refused thread's own work ending rechecks it at once", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const harness = yield* makeRefusingHarness();
    yield* Effect.gen(function* () {
      const service = yield* ThreadSettlementService.make;
      yield* service.start();
      yield* scheduledSweeps(service)(2);
      assert.strictEqual(yield* Ref.get(harness.attempts), 1);

      const runId = RunId.make("delegated-run");
      yield* PubSub.publish(harness.events, {
        id: EventId.make("delegated-work-cancelled"),
        type: "run.background-work-cancelled",
        threadId: DELEGATED_THREAD_ID,
        runId,
        occurredAt: DateTime.makeUnsafe(NOW),
        payload: { runId, restartCancelledBackgroundWork: [] },
      });
      // The event stream forks the thread's sweep; drain once it has started.
      yield* Deferred.await(harness.threadSweepStarted);
      yield* service.drain;
      assert.strictEqual(yield* Ref.get(harness.attempts), 2);
    }).pipe(Effect.provide(harness.dependencies));
  }).pipe(Effect.scoped),
);
