import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type CheckpointId,
  CheckpointScopeId,
  EventId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { makeCheckpoint, makeCheckpointScope } from "../../testkit/CheckpointFixtures.ts";
import {
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread,
  TEST_PROVIDER_DRIVER as driver,
  TEST_PROVIDER_INSTANCE_ID as codex,
} from "../../testkit/PersistenceFixtures.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { withTurnStartReservation, withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { resolveCodexRollbackTurnCount } from "./Adapters/CodexAdapter.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

// A rewind over the real stores and folders. Git, the snapshots and the provider are recorded.
const layerStores = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      EffectOutbox.layer,
      IdAllocator.layer,
    ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  ),
  Layer.provide(NodeCrypto.layerSecureRandom),
  Layer.provideMerge(NodeServices.layer),
);

const at = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread:rewind");
const providerThreadId = ProviderThreadId.make("provider-thread:rewind");
const scopeId = CheckpointScopeId.make("scope:rewind");
const repositoryScopeId = CheckpointScopeId.make("scope:rewind:repository");
const branch = "feature/rewind";
const runId = (ordinal: number) => RunId.make(`run:${ordinal}`);
const nodeId = (ordinal: number) => NodeId.make(`node:${ordinal}`);
const checkpointId = (ordinal: number) => makeCheckpoint(threadId, scopeId, ordinal, at).id;

type Row = OrchestrationV2DomainEvent extends infer Event
  ? Event extends OrchestrationV2DomainEvent
    ? Pick<Event, "type" | "payload">
    : never
  : never;

let sequence = 0;
const seed = Effect.fn("seed")(function* (rows: ReadonlyArray<Row>, id = threadId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  for (const row of rows) {
    yield* projections.apply({
      ...row,
      id: EventId.make(`event:seed:${++sequence}`),
      threadId: id,
      occurredAt: at,
      ...(row.type === "run-attempt.created" ? { runId: row.payload.runId } : {}),
    } as OrchestrationV2DomainEvent);
  }
});

const turnRows = (ordinal: number, status: "completed" | "interrupted" | "failed") => {
  const attemptId = RunAttemptId.make(`attempt:${ordinal}`);
  const providerTurnId = ProviderTurnId.make(`turn:${ordinal}`);
  return [
    {
      type: "run.created",
      payload: makeRun(threadId, runId(ordinal), at, {
        ordinal,
        status,
        providerThreadId,
        rootNodeId: nodeId(ordinal),
        activeAttemptId: attemptId,
        checkpointId: checkpointId(ordinal),
        completedAt: at,
      }),
    },
    {
      type: "node.updated",
      payload: makeNode(threadId, nodeId(ordinal), at, {
        runId: runId(ordinal),
        kind: "root_turn",
        status,
        checkpointScopeId: scopeId,
      }),
    },
    {
      type: "run-attempt.created",
      payload: {
        id: attemptId,
        runId: runId(ordinal),
        attemptOrdinal: 1,
        rootNodeId: nodeId(ordinal),
        providerInstanceId: codex,
        providerThreadId,
        providerTurnId,
        reason: "initial",
        status,
        startedAt: at,
        completedAt: at,
      },
    },
    {
      type: "provider-turn.updated",
      payload: {
        id: providerTurnId,
        providerThreadId,
        nodeId: nodeId(ordinal),
        runAttemptId: attemptId,
        nativeTurnRef: { driver, nativeId: `native:${ordinal}`, strength: "strong" },
        ordinal,
        status,
        startedAt: at,
        completedAt: at,
      },
    },
  ] satisfies ReadonlyArray<Row>;
};

/** Four turns with a snapshot before the first and after each. Turns 2 and 4 changed a repository. */
const seedThread = (worktreePath: string) =>
  seed([
    {
      type: "thread.created",
      payload: makeThread(threadId, at, {
        worktreePath,
        branch,
        activeProviderThreadId: providerThreadId,
      }),
    },
    {
      type: "provider-thread.updated",
      payload: makeProviderThread(threadId, providerThreadId, at, {
        providerSessionId: ProviderSessionId.make("session:rewind"),
        nativeThreadRef: { driver, nativeId: "native", strength: "strong" },
        lastRunOrdinal: 4,
      }),
    },
    {
      type: "checkpoint-scope.created",
      payload: makeCheckpointScope(threadId, scopeId, at, { providerThreadId, cwd: worktreePath }),
    },
    {
      type: "checkpoint-scope.created",
      payload: makeCheckpointScope(threadId, repositoryScopeId, at, {
        parentScopeId: scopeId,
        providerThreadId,
        kind: "manual",
        advancesAppRunCount: false,
        cwd: worktreePath,
        repositoryPath: worktreePath,
      }),
    },
    ...turnRows(1, "completed"),
    ...turnRows(2, "completed"),
    ...turnRows(3, "interrupted"),
    ...turnRows(4, "failed"),
    ...[0, 1, 2, 3, 4].map((ordinal) => ({
      type: "checkpoint.captured" as const,
      payload: makeCheckpoint(threadId, scopeId, ordinal, at, {
        runId: ordinal === 0 ? null : runId(ordinal),
        nodeId: nodeId(Math.max(1, ordinal)),
        appRunOrdinal: ordinal === 0 ? null : ordinal,
      }),
    })),
    ...[2, 4].map((ordinal) => ({
      type: "checkpoint.captured" as const,
      payload: makeCheckpoint(threadId, repositoryScopeId, ordinal, at, {
        runId: runId(ordinal),
        nodeId: nodeId(ordinal),
      }),
    })),
  ]);

interface RewindWorld {
  /** Runs when the provider session opens, before the conversation is rewound. */
  readonly onOpen?: Effect.Effect<void, ProviderSessionManager.ProviderSessionOpenError>;
  /** Runs while the files are being restored. */
  readonly onRestore?: Effect.Effect<void>;
  /** Whether the provider can still open this thread, asked before a folder is replaced. */
  readonly canOpen?: boolean;
  readonly createFails?: boolean;
}

const openError = new ProviderSessionManager.ProviderSessionOpenError({
  instanceId: codex,
  providerSessionId: ProviderSessionId.make("session:rewind"),
});

const makeRewind = Effect.fnUntraced(function* (
  folders: { readonly worktreesDir: string; readonly worktreePath: string },
  world: RewindWorld = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { worktreesDir, worktreePath } = folders;
  yield* seedThread(worktreePath);
  const calls: string[] = [];
  const restored: CheckpointId[] = [];
  const deletedRefs: CheckpointId[] = [];
  const discardedOrdinals: number[] = [];
  /** How many native turns each rewind dropped. */
  const droppedTurns: number[] = [];
  /** Settles once the rewind read its thread, which is before it has the checkout. */
  const reached = yield* Deferred.make<void>();

  const session = {
    rollbackThread: (input: ProviderAdapter.ProviderAdapterRollbackThreadInput) =>
      Effect.gen(function* () {
        droppedTurns.push(yield* resolveCodexRollbackTurnCount(input));
        return {
          providerThread: input.providerThread,
          turns: [],
          messages: [],
          runtimeRequests: [],
        };
      }),
  };
  const layer = CheckpointRollbackService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerNoTaskFolders,
        ThreadCommandExecutor.layer,
        ServerSettings.layerTest(),
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          ...projections,
          getThread: (id) =>
            projections.getThread(id).pipe(Effect.tap(Deferred.succeed(reached, undefined))),
          getCheckpointRollbackContext: (...args) => {
            calls.push("read");
            return projections.getCheckpointRollbackContext(...args);
          },
        }),
        Layer.mock(ServerConfig.ServerConfig)({ worktreesDir } as never),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () => Effect.succeedSome({ workspaceRoot: path.dirname(worktreesDir) } as never),
        }),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          findSavedWorktreeHead: () => Effect.succeed(null),
          pruneWorktrees: () => Effect.void,
          createWorktree: (input) =>
            Effect.gen(function* () {
              assert.deepEqual(input, {
                cwd: path.dirname(worktreesDir),
                refName: branch,
                path: worktreePath,
              });
              calls.push("checkout");
              if (world.createFails) return yield* Effect.die("the branch is gone");
              yield* fileSystem.makeDirectory(path.join(worktreePath, ".git"), { recursive: true });
              return {} as never;
            }).pipe(Effect.orDie),
        }),
        Layer.mock(CheckpointService.CheckpointServiceV2)({
          repositoryScopesIfReadable: () => Effect.succeed([]),
          validateRestore: () => Effect.void,
          restore: ({ targets }) =>
            Effect.sync(() => {
              calls.push("files");
              restored.push(
                ...targets.map(({ checkpoint }) => checkpointId(checkpoint.ordinalWithinScope)),
              );
            }).pipe(Effect.andThen(world.onRestore ?? Effect.void)),
          deleteStaleRefs: ({ checkpoints }) =>
            Effect.sync(() => void deletedRefs.push(...checkpoints.map(({ id }) => id))),
          discardRepositorySnapshots: ({ ordinals }) =>
            Effect.sync(() => void discardedOrdinals.push(...ordinals)),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          getClosingSessionFolders: () => Effect.succeed([]),
          checkCompatible: () => (world.canOpen === false ? Effect.fail(openError) : Effect.void),
          open: () =>
            Effect.gen(function* () {
              calls.push("session");
              // The provider cannot start without the folder it works in.
              if (!(yield* fileSystem.exists(worktreePath).pipe(Effect.orDie)))
                return yield* openError;
              yield* world.onOpen ?? Effect.void;
              return session as never;
            }),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: () => Effect.succeed({ cwd: worktreePath } as never),
        }),
      ),
    ),
  );
  // Built before any rewind, so a forked rewind runs until it really waits for something.
  const service = Context.get(
    yield* Layer.build(layer),
    CheckpointRollbackService.CheckpointRollbackServiceV2,
  );
  return {
    calls,
    restored,
    deletedRefs,
    discardedOrdinals,
    droppedTurns,
    reached: Deferred.await(reached),
    runs: projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.map(({ runs }) => runs.map((run) => run.status))),
    rewind: (ordinal: number, restoreFiles = true) =>
      service.execute({
        threadId,
        providerThreadId,
        scopeId,
        checkpointId: checkpointId(ordinal),
        restoreFiles,
      }),
  };
});

const makeFolders = Effect.fnUntraced(function* (managed = true) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-rewind-" }),
  );
  const worktreesDir = path.join(root, "worktrees");
  const worktreePath = path.join(managed ? worktreesDir : root, "repo", "feature");
  yield* fileSystem.makeDirectory(path.join(worktreePath, ".git"), { recursive: true });
  return { worktreesDir, worktreePath };
});

const kept = ["completed", "completed", "interrupted", "failed"];
const rewound = ["completed", "rolled_back", "rolled_back", "rolled_back"];

it.effect("rejects a snapshot that went stale while the rewind waited for the checkout", () =>
  Effect.gen(function* () {
    const folders = yield* makeFolders();
    const world = yield* makeRewind(folders);
    const release = yield* Deferred.make<void>();
    const cleanup = yield* withWorkspaceLease(
      folders.worktreePath,
      Deferred.await(release).pipe(Effect.tap(() => Effect.sync(() => world.calls.push("free")))),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const rewind = yield* world
      .rewind(1)
      .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    yield* world.reached;
    yield* seed([
      {
        type: "checkpoint.captured",
        payload: makeCheckpoint(threadId, scopeId, 1, at, {
          runId: runId(1),
          nodeId: nodeId(1),
          appRunOrdinal: 1,
          status: "stale",
        }),
      },
    ]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(cleanup);
    const error = yield* Fiber.join(rewind);

    assert.equal(error._tag, "CheckpointRollbackExecutionError");
    assert.equal("reason" in error ? error.reason : undefined, "rollback-target-invalid");
    assert.isUndefined(error.cause);
    assert.deepEqual(world.calls, ["free", "read"]);
    assert.deepEqual(yield* world.runs, kept);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

// Storage cleanup removes the worktree while the rewind waits for it. A removal that fails half way
// leaves a folder that is no checkout but still holds the user's file.
it.effect.each([
  {
    name: "checks a removed worktree out again",
    calls: ["read", "checkout", "session", "files", "read"],
  },
  {
    name: "never recreates a folder outside Scient's worktrees",
    unmanaged: true,
    restoreFiles: false,
    calls: ["read", "session"],
    refused: "unexpected-failure",
  },
  {
    name: "replaces a leftover folder and keeps its file",
    leftover: true,
    calls: ["read", "checkout", "session", "files", "read"],
  },
  {
    name: "leaves a leftover folder alone when only the conversation rewinds",
    leftover: true,
    restoreFiles: false,
    calls: ["read", "session", "read"],
  },
  {
    name: "leaves a leftover folder another thread works in",
    leftover: true,
    shared: true,
    calls: ["read"],
    refused: "shared-workspace",
  },
  {
    name: "puts a leftover folder back when its branch is gone",
    leftover: true,
    world: { createFails: true },
    calls: ["read", "checkout"],
    refused: "crash",
  },
  {
    name: "leaves a leftover folder of a provider that cannot open the thread any more",
    leftover: true,
    world: { canOpen: false },
    calls: ["read"],
    refused: "unexpected-failure",
  },
  {
    name: "puts a leftover folder back when the provider went away meanwhile",
    leftover: true,
    world: { onOpen: Effect.fail(openError) },
    calls: ["read", "checkout", "session"],
    refused: "unexpected-failure",
  },
  {
    name: "puts a leftover folder back when the session crashes while opening",
    leftover: true,
    world: { onOpen: Effect.die("the session cannot open") },
    calls: ["read", "checkout", "session"],
    refused: "crash",
  },
] as ReadonlyArray<{
  name: string;
  calls: ReadonlyArray<string>;
  unmanaged?: boolean;
  leftover?: boolean;
  shared?: boolean;
  restoreFiles?: boolean;
  world?: RewindWorld;
  refused?: string;
}>)("after storage cleanup, a rewind $name", (row) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folders = yield* makeFolders(!row.unmanaged);
    const { worktreePath } = folders;
    const world = yield* makeRewind(folders, row.world);
    if (row.shared) {
      const sharer = ThreadId.make("thread:sharer");
      yield* seed(
        [{ type: "thread.created", payload: makeThread(sharer, at, { worktreePath, branch }) }],
        sharer,
      );
    }
    const release = yield* Deferred.make<void>();
    const cleanup = yield* withWorkspaceLease(
      worktreePath,
      Effect.gen(function* () {
        yield* Deferred.await(release);
        yield* fileSystem.remove(worktreePath, { recursive: true });
        if (!row.leftover) return;
        yield* fileSystem.makeDirectory(worktreePath);
        yield* fileSystem.writeFileString(path.join(worktreePath, "unsaved.txt"), "keep");
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const rewind = yield* world
      .rewind(1, row.restoreFiles)
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(cleanup);
    const exit = yield* Fiber.join(rewind);

    assert.deepEqual(world.calls, row.calls);
    assert.deepEqual(yield* world.runs, row.refused === undefined ? rewound : kept);
    const reason =
      exit._tag === "Success"
        ? undefined
        : exit.cause.reasons.map((cause) =>
            cause._tag === "Fail" && "reason" in cause.error ? cause.error.reason : "crash",
          )[0];
    assert.equal(reason, row.refused);
    if (!row.leftover) return;
    assert.equal(yield* fileSystem.readFileString(path.join(worktreePath, "unsaved.txt")), "keep");
    // A refused rewind leaves no new checkout behind, and none leaves the folder it set aside.
    const replaced = row.refused === undefined && row.restoreFiles !== false;
    assert.sameMembers(
      yield* fileSystem.readDirectory(worktreePath),
      replaced ? [".git", "unsaved.txt"] : ["unsaved.txt"],
    );
    assert.deepEqual(yield* fileSystem.readDirectory(path.dirname(worktreePath)), ["feature"]);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect(
  "keeps storage cleanup and turn starts out of the worktree until the rewind is done",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folders = yield* makeFolders();
      const opening = yield* Deferred.make<void>();
      const opened = yield* Deferred.make<void>();
      const restoring = yield* Deferred.make<void>();
      const restored = yield* Deferred.make<void>();
      const world = yield* makeRewind(folders, {
        onOpen: Deferred.succeed(opening, undefined).pipe(Effect.andThen(Deferred.await(opened))),
        onRestore: Deferred.succeed(restoring, undefined).pipe(
          Effect.andThen(Deferred.await(restored)),
        ),
      });
      const entered: string[] = [];
      // A synchronous realPath lets each forked start reach the reservation before the next check.
      const startTurn = (name: string) =>
        withTurnStartReservation(
          FileSystem.makeNoop({ realPath: (target) => Effect.succeed(target) }),
          path,
          path.join(folders.worktreePath, "packages", "app"),
          world.runs.pipe(
            Effect.map((runs) => void entered.push(`${name} ${runs.join()}`)),
            Effect.orDie,
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));

      const rewind = yield* world.rewind(1).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(opening);
      const cleanup = yield* withWorkspaceLease(
        folders.worktreePath,
        Effect.gen(function* () {
          entered.push(`cleanup ${(yield* world.runs).join()}`);
          yield* fileSystem.remove(folders.worktreePath, { recursive: true });
        }),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      const duringOpen = yield* startTurn("start during open");
      yield* Deferred.succeed(opened, undefined);
      yield* Deferred.await(restoring);
      const duringRestore = yield* startTurn("start during restore");
      assert.deepEqual(entered, []);
      yield* Deferred.succeed(restored, undefined);
      yield* Fiber.join(rewind);
      yield* Fiber.join(cleanup);
      yield* Fiber.join(duringOpen);
      yield* Fiber.join(duringRestore);

      assert.sameMembers(
        entered,
        ["cleanup", "start during open", "start during restore"].map(
          (name) => `${name} ${rewound.join()}`,
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect("lets a turn start while only the conversation is being rewound", () =>
  Effect.gen(function* () {
    const folders = yield* makeFolders();
    const opening = yield* Deferred.make<void>();
    const opened = yield* Deferred.make<void>();
    const world = yield* makeRewind(folders, {
      onOpen: Deferred.succeed(opening, undefined).pipe(Effect.andThen(Deferred.await(opened))),
    });
    const rewind = yield* world.rewind(1, false).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(opening);
    let started = false;
    const start = yield* withTurnStartReservation(
      FileSystem.makeNoop({ realPath: (target) => Effect.succeed(target) }),
      yield* Path.Path,
      folders.worktreePath,
      Effect.sync(() => {
        started = true;
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    assert.isTrue(started);
    yield* Deferred.succeed(opened, undefined);
    yield* Fiber.join(start);
    yield* Fiber.join(rewind);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect("refuses to rewind a thread with a run still going", () =>
  Effect.gen(function* () {
    const world = yield* makeRewind(yield* makeFolders());
    yield* seed([
      {
        type: "run.created",
        payload: makeRun(threadId, runId(5), at, {
          ordinal: 5,
          status: "running",
          providerThreadId,
        }),
      },
    ]);
    const error = yield* Effect.flip(world.rewind(1));
    assert.equal("reason" in error ? error.reason : undefined, "rollback-target-invalid");
    assert.deepEqual(world.calls, ["read"]);
    assert.deepEqual(yield* world.runs, [...kept, "running"]);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect("rewinds past stored rows this version cannot read, when they are not its own", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const world = yield* makeRewind(yield* makeFolders());
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET payload_json = '{"obsolete":"run"}' WHERE run_id = ${runId(1)}`;
    yield* sql`UPDATE orchestration_v2_projection_nodes
      SET payload_json = '{"obsolete":"node"}' WHERE node_id = ${nodeId(1)}`;
    yield* sql`UPDATE orchestration_v2_projection_checkpoints
      SET payload_json = json_set(payload_json, '$.files', 'obsolete file summary')
      WHERE checkpoint_id IN (${checkpointId(0)}, ${checkpointId(1)})`;
    assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");

    yield* world.rewind(2);

    assert.deepEqual(world.droppedTurns, [2]);
    assert.deepEqual(world.restored, [checkpointId(2)]);
    assert.sameMembers(world.deletedRefs, [3, 4].map(checkpointId));
    // A repository keeps its state at the target and loses what the discarded turns recorded,
    // including snapshots that have no record.
    assert.deepEqual(world.discardedOrdinals, [3, 4]);
    const statuses = (rows: ReadonlyArray<{ readonly status: string }>) =>
      rows.map((row) => row.status);
    assert.deepEqual(
      statuses(
        yield* sql<{ status: string }>`SELECT status FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} ORDER BY ordinal`,
      ),
      ["completed", "completed", "rolled_back", "rolled_back"],
    );
    assert.deepEqual(
      statuses(
        yield* sql<{ status: string }>`SELECT status FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = ${threadId} ORDER BY scope_id, ordinal_within_scope`,
      ),
      ["ready", "ready", "ready", "stale", "stale", "ready", "stale"],
    );
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect.each([
  { snapshot: "error" as const, cleared: [2, 3, 4] },
  // A snapshot that was never taken has no ref.
  { snapshot: "missing" as const, cleared: [2] },
])("rewinds the conversation, never the files, to a turn whose snapshot is $snapshot", (row) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const world = yield* makeRewind(yield* makeFolders());
    yield* sql`UPDATE orchestration_v2_projection_checkpoints
      SET status = ${row.snapshot}, payload_json = json_set(payload_json, '$.status', ${row.snapshot})
      WHERE checkpoint_id IN (${checkpointId(1)}, ${checkpointId(3)}, ${checkpointId(4)})`;
    const refusal = (ordinal: number, restoreFiles: boolean) =>
      Effect.flip(world.rewind(ordinal, restoreFiles)).pipe(
        Effect.map((error) => ("reason" in error ? error.reason : error)),
      );

    assert.equal(yield* refusal(1, true), "rollback-target-invalid");
    yield* world.rewind(3, false);
    // Records written before such boundaries were marked stale can still offer a discarded turn.
    yield* sql`UPDATE orchestration_v2_projection_checkpoints
      SET status = ${row.snapshot}, payload_json = json_set(payload_json, '$.status', ${row.snapshot})
      WHERE checkpoint_id = ${checkpointId(4)}`;
    assert.equal(yield* refusal(4, false), "provider-turn-unavailable");
    assert.deepEqual(world.droppedTurns, [1]);

    yield* world.rewind(1, false);
    assert.deepEqual(world.droppedTurns, [1, 2]);
    assert.deepEqual(world.restored, []);
    assert.deepEqual(yield* world.runs, rewound);
    // A failed snapshot can still have left a ref to clear.
    assert.sameMembers([...new Set(world.deletedRefs)], row.cleared.map(checkpointId));
    const { checkpoints } = yield* projections.getThreadRecords(threadId, ["checkpoints"]);
    assert.equal(checkpoints.find(({ id }) => id === checkpointId(3))?.status, "stale");

    assert.equal(yield* refusal(3, false), "rollback-target-invalid");
    assert.deepEqual(world.droppedTurns, [1, 2]);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);
