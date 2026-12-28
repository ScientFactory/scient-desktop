import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { assert, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type { BackgroundScope } from "@t3tools/contracts/background";
import type { VcsStatusLocalResult, VcsStatusRemoteResult } from "@t3tools/contracts/git";
import { GitCommandError, GitManagerError } from "@t3tools/contracts/git";

import * as VcsAutomaticFetchInterval from "./VcsAutomaticFetchInterval.ts";
import * as VcsStatusBroadcaster from "./VcsStatusBroadcaster.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const baseLocalStatus: VcsStatusLocalResult = {
  isRepo: true,
  sourceControlProvider: {
    kind: SourceControlProviderKind.make("github"),
    name: "GitHub",
    baseUrl: "https://github.com",
  },
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature/status-broadcast",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

const baseRemoteStatus: VcsStatusRemoteResult = {
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

function layerTestFor(state: {
  currentLocalStatus: VcsStatusLocalResult;
  currentRemoteStatus: VcsStatusRemoteResult | null;
  currentDivergence?: Pick<VcsStatusRemoteResult, "aheadCount" | "behindCount">;
  localStatusCalls: number;
  remoteStatusCalls: number;
  localInvalidationCalls: number;
  remoteInvalidationCalls: number;
  remoteStatusRefreshUpstreamValues?: Array<boolean | undefined>;
  remoteStatusReusedDetails?: Array<boolean>;
  localStatusBranchChanges?: Array<boolean>;
  refSnapshot?: string | null;
  worktreeStamp?: string | null;
  recheckPollStamp?: Effect.Effect<string | null>;
  refsGeneration?: number;
  digestReads?: Array<string | undefined>;
  remoteStatusError?: GitManagerError;
  backgroundWorkEnabled?: boolean;
  automaticFetchInterval?: Effect.Effect<Duration.Duration>;
  beforeRemoteStatus?: Effect.Effect<void, GitManagerError>;
  beforeLocalStatus?: Effect.Effect<void>;
  beforeCurrentBranch?: Effect.Effect<void>;
  beforeInvalidate?: Effect.Effect<void>;
  branchRead?: () => Effect.Effect<string | null, GitCommandError>;
  fileSystem?: FileSystem.FileSystem;
  pullCurrentBranch?: GitWorkflowService.GitWorkflowService["Service"]["pullCurrentBranch"];
  headPath?: string;
  headPathCalls?: number;
  beforeHeadPath?: Effect.Effect<void>;
  failLocalStatus?: boolean;
  onLocalStatusFailure?: Effect.Effect<void>;
}) {
  return VcsStatusBroadcaster.layer.pipe(
    Layer.provideMerge(
      state.fileSystem
        ? Layer.merge(Layer.succeed(FileSystem.FileSystem, state.fileSystem), Path.layer)
        : NodeServices.layer,
    ),
    Layer.provide(layerBackgroundPolicy(() => state.backgroundWorkEnabled !== false)),
    Layer.provide(
      Layer.succeed(
        VcsAutomaticFetchInterval.VcsAutomaticFetchInterval,
        state.automaticFetchInterval ?? Effect.succeed(Duration.seconds(30)),
      ),
    ),
    Layer.provide(
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        localStatus: (_input, options) =>
          Effect.suspend(() => {
            state.localStatusCalls += 1;
            const includeBranchChanges = options?.includeBranchChanges !== false;
            state.localStatusBranchChanges?.push(includeBranchChanges);
            const { branchChanges: _branchChanges, ...withoutBranchChanges } =
              state.currentLocalStatus;
            if (state.failLocalStatus) {
              return (state.onLocalStatusFailure ?? Effect.void).pipe(
                Effect.andThen(
                  Effect.fail(
                    new GitManagerError({
                      operation: "VcsStatusBroadcaster.test",
                      cwd: "/repo",
                      detail: "index.lock is held",
                    }),
                  ),
                ),
              );
            }
            return (state.beforeLocalStatus ?? Effect.void).pipe(
              Effect.as(includeBranchChanges ? state.currentLocalStatus : withoutBranchChanges),
            );
          }),
        repositoryRoot: () => Effect.sync(() => (state.currentLocalStatus.isRepo ? "/repo" : null)),
        currentBranch: () =>
          state.branchRead
            ? state.branchRead()
            : (state.beforeCurrentBranch ?? Effect.void).pipe(
                Effect.andThen(Effect.sync(() => state.currentLocalStatus.refName)),
              ),
        readStatusRefreshRefs: () =>
          Effect.sync(() => (state.refSnapshot === undefined ? "refs" : state.refSnapshot)),
        readStatusPoll: (_cwd, branch) =>
          Effect.sync(() =>
            state.refSnapshot === null
              ? null
              : {
                  inputStamp: state.refSnapshot ?? "refs",
                  inputStampAfterLookup:
                    state.recheckPollStamp ?? Effect.succeed(state.refSnapshot ?? "refs"),
                  refsGeneration: state.refsGeneration ?? 1,
                  details: {
                    isRepo: state.currentLocalStatus.isRepo,
                    branch,
                    hasPrimaryRemote: state.currentLocalStatus.hasPrimaryRemote,
                    defaultBranch: null,
                    isDefaultBranch: state.currentLocalStatus.isDefaultRef,
                    upstreamRef: null,
                    hasUpstream: false,
                    aheadCount: 0,
                    behindCount: 0,
                    aheadOfDefaultCount: 0,
                  },
                },
          ),
        readRefSnapshot: (_cwd, refs) =>
          Effect.sync(() => {
            state.digestReads?.push(refs);
            const localRefs =
              refs ?? (state.refSnapshot === undefined ? "refs" : state.refSnapshot);
            return localRefs === null || state.worktreeStamp === null
              ? null
              : `${localRefs}\0${state.worktreeStamp ?? ""}`;
          }),
        upstreamDivergence: () =>
          Effect.sync(() => {
            const refName = state.currentLocalStatus.refName;
            if (!state.currentRemoteStatus?.hasUpstream || refName === null) return null;
            const { aheadCount, behindCount } =
              state.currentDivergence ?? state.currentRemoteStatus;
            return {
              refName,
              aheadCount,
              behindCount,
              details: {
                isRepo: true,
                hasPrimaryRemote: true,
                defaultBranch: "main",
                isDefaultBranch: false,
                branch: refName,
                upstreamRef: `origin/${refName}`,
                hasUpstream: true,
                aheadCount,
                behindCount,
                aheadOfDefaultCount: aheadCount,
              },
            };
          }),
        remoteStatus: (_input, options) =>
          Effect.suspend(() => {
            return (state.beforeRemoteStatus ?? Effect.void).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  state.remoteStatusCalls += 1;
                  state.remoteStatusRefreshUpstreamValues?.push(options?.refreshUpstream);
                  state.remoteStatusReusedDetails?.push(options?.statusDetails !== undefined);
                  return state.currentRemoteStatus;
                }),
              ),
              Effect.tap(() =>
                state.remoteStatusError ? Effect.fail(state.remoteStatusError) : Effect.void,
              ),
            );
          }),
        invalidateLocalStatus: () =>
          Effect.sync(() => {
            state.localInvalidationCalls += 1;
          }).pipe(Effect.andThen(state.beforeInvalidate ?? Effect.void)),
        invalidateRemoteStatus: () =>
          Effect.sync(() => {
            state.remoteInvalidationCalls += 1;
          }),
        invalidateStatus: () =>
          Effect.sync(() => {
            state.localInvalidationCalls += 1;
            state.remoteInvalidationCalls += 1;
          }),
        ...(state.pullCurrentBranch ? { pullCurrentBranch: state.pullCurrentBranch } : {}),
        headPath: () =>
          (state.beforeHeadPath ?? Effect.void).pipe(
            Effect.andThen(
              Effect.sync(() => {
                state.headPathCalls = (state.headPathCalls ?? 0) + 1;
                return state.headPath ?? null;
              }),
            ),
          ),
      }),
    ),
  );
}

function layerBackgroundPolicy(shouldRunScopeWork: (scope: BackgroundScope) => boolean) {
  return Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    snapshot: Effect.succeed({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: true,
        updatedAt: TEST_EPOCH,
      },
      leases: [],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: false,
      updatedAt: TEST_EPOCH,
    }),
    shouldRunScopeWork: (scope) => Effect.sync(() => shouldRunScopeWork(scope)),
    shouldRunOpportunisticWork: Effect.succeed(true),
  });
}

it.effect("does not probe remote Git status while Git is unavailable", () => {
  const state = {
    currentLocalStatus: {
      ...baseLocalStatus,
      gitAvailability: "missing" as const,
      isRepo: false,
    } as VcsStatusLocalResult,
    currentRemoteStatus: baseRemoteStatus,
    localStatusCalls: 0,
    remoteStatusCalls: 0,
    localInvalidationCalls: 0,
    remoteInvalidationCalls: 0,
  };

  return Effect.gen(function* () {
    const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

    const initial = yield* broadcaster.getStatus({ cwd: "/workspace" });
    const refreshed = yield* broadcaster.refreshStatus("/workspace");

    expect(initial).toMatchObject({ gitAvailability: "missing", isRepo: false });
    expect(refreshed).toMatchObject({ gitAvailability: "missing", isRepo: false });
    assert.equal(state.remoteStatusCalls, 0);

    state.currentLocalStatus = { ...baseLocalStatus, gitAvailability: "available" };
    const available = yield* broadcaster.refreshStatus("/workspace");

    expect(available).toMatchObject({ gitAvailability: "available", isRepo: true });
    assert.equal(state.remoteStatusCalls, 1);
  }).pipe(Effect.provide(layerTestFor(state)));
});
