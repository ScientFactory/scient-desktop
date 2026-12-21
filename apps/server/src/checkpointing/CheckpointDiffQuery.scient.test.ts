import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import { CheckpointRef, CheckpointScopeId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  checkpointRefForScopeOrdinal,
  turnStartRef,
} from "../orchestration-v2/CheckpointService.ts";
import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import type { ProjectionCheckpointContext } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
// SCIENT-FORK: the diff cap the workspace-baseline cases expect.
import { CHECKPOINT_DIFF_MAX_OUTPUT_BYTES } from "../vcs/VcsDriver.ts";
import * as CheckpointDiffQuery from "./CheckpointDiffQuery.ts";
import * as CheckpointStore from "./CheckpointStore.ts";
import { CheckpointRefUnavailableError } from "./Errors.ts";

const threadId = ThreadId.make("thread:checkpoint-diff-v2");
const firstRunId = RunId.make("run:checkpoint-diff-v2:1");
const secondRunId = RunId.make("run:checkpoint-diff-v2:2");
const firstScopeId = CheckpointScopeId.make("scope:checkpoint-diff-v2:1");
const secondScopeId = CheckpointScopeId.make("scope:checkpoint-diff-v2:2");
const secondRef = CheckpointRef.make("refs/t3/test/second");

function makeProjection(): ProjectionCheckpointContext {
  return {
    runs: [
      { id: firstRunId, ordinal: 1, status: "completed" },
      { id: secondRunId, ordinal: 2, status: "completed" },
    ],
    checkpointScopes: [
      { id: firstScopeId, runId: firstRunId, kind: "root_run", cwd: "/repo" },
      { id: secondScopeId, runId: secondRunId, kind: "root_run", cwd: "/repo" },
    ],
    checkpoints: [
      {
        scopeId: secondScopeId,
        runId: secondRunId,
        ordinalWithinScope: 1,
        appRunOrdinal: 2,
        status: "ready",
        ref: secondRef,
      },
    ],
  };
}

function layerFor(input: {
  readonly projection: Effect.Effect<ProjectionCheckpointContext, OrchestratorProjectionError>;
  readonly diffCheckpoints?: CheckpointStore.CheckpointStore["Service"]["diffCheckpoints"];
  // SCIENT-FORK: Scient reads a turn's baseline only once its ref exists.
  readonly hasCheckpointRef?: CheckpointStore.CheckpointStore["Service"]["hasCheckpointRef"];
  readonly authoredPaths?: ReadonlySet<string>;
}) {
  return CheckpointDiffQuery.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getCheckpointContext: () => input.projection,
        }),
        Layer.mock(CheckpointStore.CheckpointStore)({
          diffCheckpoints: input.diffCheckpoints ?? (() => Effect.succeed("diff")),
          // SCIENT-FORK: Scient reads a turn's baseline only once its ref exists.
          hasCheckpointRef: input.hasCheckpointRef ?? (() => Effect.succeed(true)),
          listAuthoredPaths: () => Effect.succeed(input.authoredPaths ?? null),
        }),
      ),
    ),
    Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
  );
}

// SCIENT-FORK:START — Scient's workspace-bound baselines and legacy zero refs.
const workspaceScopeId = CheckpointScopeId.make(
  "checkpoint-scope:thread:test:name:root-workspace-v1-test",
);
const baselineRef = CheckpointRef.make("refs/t3/test/baseline");
const missingZero = CheckpointRef.make("refs/t3/test/missing-zero");
// These workspaces predate per-turn start snapshots. Keep every other ref discoverable
// so using a foreign ref or deriving an implicit zero would still fail the tests.
const hasWorkspaceRef = (ref: CheckpointRef) =>
  ref !== turnStartRef(secondRef) && ref !== missingZero;
function workspaceProjection(): ProjectionCheckpointContext {
  const projection = makeProjection();
  return {
    ...projection,
    checkpointScopes: [
      { ...projection.checkpointScopes[0]!, cwd: "/other" },
      { ...projection.checkpointScopes[1]!, id: workspaceScopeId },
    ],
    checkpoints: [
      {
        ...projection.checkpoints[0]!,
        scopeId: firstScopeId,
        runId: firstRunId,
        appRunOrdinal: 1,
        ordinalWithinScope: 1,
        ref: CheckpointRef.make("refs/t3/test/foreign"),
      },
      {
        scopeId: workspaceScopeId,
        runId: null,
        appRunOrdinal: null,
        ordinalWithinScope: 0,
        status: "missing",
        ref: missingZero,
      },
      {
        scopeId: workspaceScopeId,
        runId: null,
        appRunOrdinal: null,
        ordinalWithinScope: 1,
        status: "ready",
        ref: baselineRef,
      },
      { ...projection.checkpoints[0]!, scopeId: workspaceScopeId },
    ],
  };
}

it.effect(
  "uses the ready nonzero workspace baseline for full and adjacent foreign-workspace reads",
  () => {
    const diff = vi.fn((_input: CheckpointStore.DiffCheckpointsInput) => Effect.succeed("diff"));
    const hasRef = vi.fn(
      (input: Parameters<CheckpointStore.CheckpointStore["Service"]["hasCheckpointRef"]>[0]) =>
        Effect.succeed(hasWorkspaceRef(input.checkpointRef)),
    );
    return Effect.gen(function* () {
      const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
      yield* query.getFullThreadDiff({ threadId, toTurnCount: 2 });
      yield* query.getTurnDiff({ threadId, fromTurnCount: 1, toTurnCount: 2 });
      assert.lengthOf(diff.mock.calls, 2);
      for (const [input] of diff.mock.calls)
        assert.deepEqual(input, {
          cwd: "/repo",
          fromCheckpointRef: baselineRef,
          toCheckpointRef: secondRef,
          fallbackFromToHead: false,
          ignoreWhitespace: true,
          maxOutputBytes: CHECKPOINT_DIFF_MAX_OUTPUT_BYTES + 1,
        });
      assert.deepEqual(
        hasRef.mock.calls.map(([input]) => input),
        [
          { cwd: "/repo", checkpointRef: baselineRef },
          { cwd: "/repo", checkpointRef: turnStartRef(secondRef) },
          { cwd: "/repo", checkpointRef: missingZero },
          { cwd: "/repo", checkpointRef: baselineRef },
        ],
      );
    }).pipe(
      Effect.provide(
        layerFor({
          projection: Effect.succeed(workspaceProjection()),
          diffCheckpoints: diff,
          hasCheckpointRef: hasRef,
        }),
      ),
    );
  },
);

// A baseline whose capture was recorded as missing is still used once its ref exists,
// like the materialized checkpoints a mid-thread Git init recovers.
it.effect(
  "uses a materialized workspace baseline with missing metadata, never a new-namespace zero or a foreign ref",
  () => {
    const projection = workspaceProjection();
    const diff = vi.fn((_input: CheckpointStore.DiffCheckpointsInput) => Effect.succeed("diff"));
    const checkpoints = projection.checkpoints.map((checkpoint) =>
      checkpoint.ref === baselineRef ? { ...checkpoint, status: "missing" as const } : checkpoint,
    );
    return Effect.gen(function* () {
      const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
      yield* query.getTurnDiff({ threadId, fromTurnCount: 0, toTurnCount: 2 });
      assert.deepEqual(
        diff.mock.calls.map(([input]) => [input.fromCheckpointRef, input.toCheckpointRef]),
        [[baselineRef, secondRef]],
      );
      // The adjacent read has no run checkpoint for turn 1 in this workspace.
      const error = yield* query
        .getTurnDiff({ threadId, fromTurnCount: 1, toTurnCount: 2 })
        .pipe(Effect.flip);
      assert.instanceOf(error, CheckpointRefUnavailableError);
      assert.equal(error.checkpoint, "from");
      assert.equal(error.turnCount, 1);
      assert.lengthOf(diff.mock.calls, 1);
    }).pipe(
      Effect.provide(
        layerFor({
          projection: Effect.succeed({ ...projection, checkpoints }),
          diffCheckpoints: diff,
          hasCheckpointRef: ({ checkpointRef }) => Effect.succeed(hasWorkspaceRef(checkpointRef)),
        }),
      ),
    );
  },
);

it.effect.each(
  (["foreign baseline", "missing physical ref"] as const).map((scenario) => ({
    caseTitle: `refuses ${scenario} without deriving a new-namespace zero or reading a foreign ref`,
    scenario,
  })),
)("$caseTitle", ({ scenario }) => {
  const projection = workspaceProjection();
  const diff = vi.fn((_input: CheckpointStore.DiffCheckpointsInput) =>
    Effect.succeed("unexpected"),
  );
  const checkpoints = projection.checkpoints.map((checkpoint) =>
    checkpoint.ref === baselineRef && scenario === "foreign baseline"
      ? { ...checkpoint, scopeId: firstScopeId }
      : checkpoint,
  );
  return Effect.gen(function* () {
    const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
    for (const fromTurnCount of [0, 1]) {
      const error = yield* query
        .getTurnDiff({ threadId, fromTurnCount, toTurnCount: 2 })
        .pipe(Effect.flip);
      assert.instanceOf(error, CheckpointRefUnavailableError);
      assert.equal(error.checkpoint, "from");
      assert.equal(error.turnCount, fromTurnCount);
    }
    assert.lengthOf(diff.mock.calls, 0);
  }).pipe(
    Effect.provide(
      layerFor({
        projection: Effect.succeed({ ...projection, checkpoints }),
        diffCheckpoints: diff,
        hasCheckpointRef: ({ checkpointRef }) =>
          Effect.succeed(
            hasWorkspaceRef(checkpointRef) &&
              (scenario !== "missing physical ref" || checkpointRef !== baselineRef),
          ),
      }),
    ),
  );
});

it.effect.each(["historical", "workspace-bound"] as const)(
  "keeps an implicit historical zero before newer explicit baseline metadata: %s",
  (laterKind) =>
    Effect.gen(function* () {
      const projection = makeProjection();
      const laterScopeId = laterKind === "historical" ? secondScopeId : workspaceScopeId;
      const legacyRef = yield* checkpointRefForScopeOrdinal({
        scopeId: firstScopeId,
        ordinalWithinScope: 0,
      });
      const diff = vi.fn((_input: CheckpointStore.DiffCheckpointsInput) =>
        Effect.succeed("full historical diff"),
      );
      const hasRef = vi.fn(
        (_input: Parameters<CheckpointStore.CheckpointStore["Service"]["hasCheckpointRef"]>[0]) =>
          Effect.succeed(true),
      );
      return yield* Effect.gen(function* () {
        const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
        assert.equal(
          (yield* query.getFullThreadDiff({ threadId, toTurnCount: 2, ignoreWhitespace: false }))
            .diff,
          "full historical diff",
        );
        assert.deepEqual(
          hasRef.mock.calls.map(([input]) => input),
          [{ cwd: "/repo", checkpointRef: legacyRef }],
        );
        assert.deepEqual(
          diff.mock.calls.map(([input]) => input),
          [
            {
              cwd: "/repo",
              fromCheckpointRef: legacyRef,
              toCheckpointRef: secondRef,
              fallbackFromToHead: false,
              ignoreWhitespace: false,
              maxOutputBytes: CHECKPOINT_DIFF_MAX_OUTPUT_BYTES + 1,
            },
          ],
        );
      }).pipe(
        Effect.provide(
          layerFor({
            projection: Effect.succeed({
              ...projection,
              checkpointScopes: projection.checkpointScopes
                .toReversed()
                .map((scope) =>
                  scope.id === secondScopeId ? { ...scope, id: laterScopeId } : scope,
                ),
              checkpoints: [
                {
                  scopeId: laterScopeId,
                  runId: null,
                  appRunOrdinal: null,
                  ordinalWithinScope: 1,
                  status: "ready",
                  ref: baselineRef,
                },
                { ...projection.checkpoints[0]!, scopeId: laterScopeId },
              ],
            }),
            diffCheckpoints: diff,
            hasCheckpointRef: hasRef,
          }),
        ),
      );
    }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect.each(["historical", "workspace-bound"] as const)(
  "refuses to narrow history when an eligible implicit legacy source ref is absent: %s",
  (laterKind) =>
    Effect.gen(function* () {
      const projection = makeProjection();
      const laterScopeId = laterKind === "historical" ? secondScopeId : workspaceScopeId;
      const legacyRef = yield* checkpointRefForScopeOrdinal({
        scopeId: firstScopeId,
        ordinalWithinScope: 0,
      });
      const diff = vi.fn((_input: CheckpointStore.DiffCheckpointsInput) =>
        Effect.succeed("unexpected narrowed diff"),
      );
      return yield* Effect.gen(function* () {
        const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
        const error = yield* query
          .getFullThreadDiff({ threadId, toTurnCount: 2 })
          .pipe(Effect.flip);
        assert.instanceOf(error, CheckpointRefUnavailableError);
        assert.equal(error.checkpoint, "from");
        assert.equal(error.turnCount, 0);
        assert.lengthOf(diff.mock.calls, 0);
      }).pipe(
        Effect.provide(
          layerFor({
            projection: Effect.succeed({
              ...projection,
              checkpointScopes: projection.checkpointScopes.map((scope) =>
                scope.id === secondScopeId ? { ...scope, id: laterScopeId } : scope,
              ),
              checkpoints: [
                {
                  scopeId: laterScopeId,
                  runId: null,
                  appRunOrdinal: null,
                  ordinalWithinScope: 1,
                  status: "ready",
                  ref: baselineRef,
                },
                { ...projection.checkpoints[0]!, scopeId: laterScopeId },
              ],
            }),
            diffCheckpoints: diff,
            hasCheckpointRef: (input) => Effect.succeed(input.checkpointRef !== legacyRef),
          }),
        ),
      );
    }).pipe(Effect.provide(NodeCrypto.layer)),
);
// SCIENT-FORK:END
