import * as PendingSettleScripts from "../../orchestration-v2/PendingSettleScripts.ts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { CommandId, EventId, MessageId, NodeId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { makeLinkedWorktreeCleanupFixture } from "../../testUtils/linkedWorktreeCleanupFixture.ts";
import {
  threadCreated,
  THREAD_ID,
} from "../../../benchmarks/TransferBudgetV2Fixture.integration.ts";
import { ServerConfig } from "../../config.ts";
import { GitManager } from "../../git/GitManager.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import { layerMemory as SqlitePersistenceMemory } from "../../persistence/Sqlite.ts";
import * as Settings from "../../serverSettings.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { TerminalManager } from "../../terminal/Manager.ts";
import { GitVcsDriver } from "../../vcs/GitVcsDriver.ts";

// Real projection and shell reads; only Git and terminals are controlled.
const database = SqlitePersistenceMemory;
const testLayer = Layer.merge(
  database,
  makeOrchestratorV2ReplayLayerWithRegistry(
    { name: "queued-run-worktree-retention" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: database, runEffectWorker: false },
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");

function runCreated(input: {
  readonly ordinal: number;
  readonly status: "failed" | "queued";
  readonly queueHeld?: boolean;
}): OrchestrationV2DomainEvent {
  const at = DateTime.makeUnsafe(`2026-06-01T00:0${input.ordinal}:00Z`);
  const runId = RunId.make(`retention-run-${input.ordinal}`);
  const nodeId = NodeId.make(`retention-node-${input.ordinal}`);
  return {
    id: EventId.make(`retention-run-created-${input.ordinal}`),
    type: "run.created",
    threadId: THREAD_ID,
    runId,
    nodeId,
    driver,
    providerInstanceId,
    occurredAt: at,
    payload: {
      id: runId,
      threadId: THREAD_ID,
      ordinal: input.ordinal,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      providerThreadId: null,
      userMessageId: MessageId.make(`retention-user-${input.ordinal}`),
      rootNodeId: nodeId,
      activeAttemptId: null,
      status: input.status,
      ...(input.queueHeld === undefined ? {} : { queueHeld: input.queueHeld }),
      requestedAt: at,
      startedAt: input.status === "failed" ? at : null,
      completedAt: input.status === "failed" ? at : null,
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

const scenarios = {
  // Control: an old, failed, clean worktree is removed under the age rule.
  "a failed run with nothing queued": { runs: [{ ordinal: 1, status: "failed" }], kept: false },
  // A held queue after a failure: the shell reads "failed".
  "a held queue after a failed run": {
    runs: [
      { ordinal: 1, status: "failed" },
      { ordinal: 2, status: "queued", queueHeld: true },
    ],
    kept: true,
  },
} satisfies Record<
  string,
  { readonly runs: ReadonlyArray<Parameters<typeof runCreated>[0]>; readonly kept: boolean }
>;

describe("storage cleanup keeps worktrees of threads with queued runs", () => {
  it.effect.each(
    Object.entries(scenarios).map(([name, scenario]) => ({
      caseTitle: `${scenario.kept ? "keeps" : "removes"} the worktree for ${name}`,
      name,
      scenario,
    })),
  )("$caseTitle", ({ name: _name, scenario }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-07-01T00:00:00Z"));
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const worktreePath = path.join(yield* fs.realPath(config.worktreesDir), "feature");
      const {
        execute: executeWorktreeGit,
        moves,
        removals,
      } = yield* makeLinkedWorktreeCleanupFixture(config.baseDir, worktreePath);
      const created = threadCreated(driver);
      yield* sink.commitProjectCommand({
        commandId: CommandId.make("retention-project"),
        projectId: created.payload.projectId!,
        commandType: "project.create",
        acceptedAt: now,
        event: {
          eventId: EventId.make("retention-project-created"),
          aggregateKind: "project",
          aggregateId: created.payload.projectId!,
          occurredAt: DateTime.formatIso(now),
          commandId: CommandId.make("retention-project"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId: created.payload.projectId!,
            title: "Retention project",
            workspaceRoot: config.baseDir,
            defaultModelSelection: null,
            scripts: [],
            createdAt: DateTime.formatIso(now),
            updatedAt: DateTime.formatIso(now),
          },
        },
      });
      yield* sink.write({
        events: [
          { ...created, payload: { ...created.payload, branch: "feature", worktreePath } },
          ...scenario.runs.map(runCreated),
        ],
      });
      const settings = yield* Settings.ServerSettingsService.pipe(
        Effect.provide(
          Settings.layerTest({
            storageCleanup: {
              worktreeAfterDays: 7,
              worktreeOnDelete: false,
              worktreeOnMerge: false,
              worktreeUnchanged: false,
              browserArtifactsAfterDays: null,
              logsAfterDays: null,
            },
          }),
        ),
      );
      const cleanupLayer = StorageCleanup.layer.pipe(
        Layer.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
        Layer.provide(PendingSettleScripts.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Settings.ServerSettingsService, settings),
            Layer.mock(GitManager)({ invalidateStatus: () => Effect.void }),
            // The branch follow-up is a no-op without a current branch.
            Layer.mock(GitWorkflowService)({ currentBranch: () => Effect.succeed(null) }),
            Layer.mock(ThreadManagementService)({}),
            // No task folders: the worktree is a single checkout.
            Layer.mock(TaskFolders.TaskFolders)({ find: () => Effect.succeed(null) }),
            Layer.mock(TerminalManager)({
              listMetadata: Effect.succeed([]),
            }),
            Layer.mock(GitVcsDriver)({
              statusDetailsLocal: () =>
                Effect.succeed({
                  isRepo: true,
                  hasOriginRemote: false,
                  isDefaultBranch: false,
                  branch: "feature",
                  upstreamRef: null,
                  hasWorkingTreeChanges: false,
                  workingTree: { files: [], insertions: 0, deletions: 0 },
                  hasUpstream: false,
                  aheadCount: 0,
                  behindCount: 0,
                  aheadOfDefaultCount: 0,
                }),
              resolveCommit: () => Effect.succeed({ commitSha: "a".repeat(40) }),
              execute: (input) =>
                Effect.gen(function* () {
                  const gitPaths = [
                    "index",
                    "rebase-merge",
                    "rebase-apply",
                    "MERGE_HEAD",
                    "MERGE_AUTOSTASH",
                    "BISECT_LOG",
                  ];
                  if (input.operation === "StorageCleanup.branchChanged") {
                    assert.deepEqual(
                      input.args,
                      input.args[0] === "symbolic-ref"
                        ? ["symbolic-ref", "--quiet", "HEAD"]
                        : input.args[1] === "--verify"
                          ? ["rev-parse", "--verify", "--quiet", "refs/heads/feature"]
                          : ["rev-parse", ...gitPaths.flatMap((file) => ["--git-path", file])],
                    );
                  }
                  if (
                    input.operation === "StorageCleanup.cleanupGit" ||
                    input.operation === "StorageCleanup.worktreeAdminDir" ||
                    input.operation === "StorageCleanup.worktreeRepository"
                  ) {
                    return yield* executeWorktreeGit(input);
                  }
                  return {
                    exitCode: ChildProcessSpawner.ExitCode(0),
                    stdout:
                      input.operation === "StorageCleanup.branchChanged"
                        ? input.args[0] === "rev-parse"
                          ? input.args[1] === "--verify"
                            ? `${"a".repeat(40)}\n`
                            : gitPaths
                                .map((file) => path.join(config.baseDir, `fixture-${file}`))
                                .join("\n")
                          : "refs/heads/feature\n"
                        : "",
                    stderr: "",
                    stdoutTruncated: false,
                    stderrTruncated: false,
                  };
                }).pipe(Effect.orDie),
            }),
          ),
        ),
      );
      const cleanup = Context.get(yield* Layer.build(cleanupLayer), StorageCleanup.StorageCleanup);
      yield* cleanup.runNow;
      yield* cleanup.drain;
      if (scenario.kept) {
        assert.deepStrictEqual(moves, []);
        assert.deepStrictEqual(removals, []);
      } else {
        assert.lengthOf(moves, 1);
        const isolatedPath = moves[0]![3]!;
        assert.deepStrictEqual(moves, [["worktree", "move", worktreePath, isolatedPath]]);
        assert.equal(path.dirname(path.dirname(isolatedPath)), path.dirname(worktreePath));
        assert.match(path.basename(path.dirname(isolatedPath)), /^\.scient-cleanup-/);
        assert.equal(path.basename(isolatedPath), "checkout");
        assert.deepStrictEqual(removals, [isolatedPath]);
        assert.isFalse(yield* fs.exists(isolatedPath));
        assert.isFalse(yield* fs.exists(path.dirname(isolatedPath)));
      }
      assert.strictEqual(yield* fs.exists(worktreePath), scenario.kept);
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );
});
