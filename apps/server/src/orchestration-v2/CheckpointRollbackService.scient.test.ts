import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type CheckpointId,
  CheckpointScopeId,
  NodeId,
  PlanId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
import { type EventRow, eventsFor } from "../../testkit/EventRows.ts";
import {
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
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
const childScopeId = CheckpointScopeId.make("scope:rewind:child");
const branch = "feature/rewind";
const runId = (ordinal: number) => RunId.make(`run:${ordinal}`);
const nodeId = (ordinal: number) => NodeId.make(`node:${ordinal}`);
const checkpointId = (ordinal: number) => makeCheckpoint(threadId, scopeId, ordinal, at).id;

const seed = Effect.fn("seed")(function* (rows: ReadonlyArray<EventRow>, id = threadId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  for (const event of eventsFor(rows, at, id)) yield* projections.apply(event);
});

type TurnEnd = "completed" | "interrupted" | "failed" | "cancelled" | "rolled_back";

const providerTurnRow = (
  place: number,
  ordinal: number,
  runAttemptId: RunAttemptId,
  status: Exclude<TurnEnd, "rolled_back">,
) =>
  ({
    type: "provider-turn.updated",
    payload: {
      id: ProviderTurnId.make(`turn:${place}`),
      providerThreadId,
      nodeId: nodeId(ordinal),
      runAttemptId,
      nativeTurnRef: { driver, nativeId: `native:${place}`, strength: "strong" },
      ordinal: place * 2,
      status,
      startedAt: at,
      completedAt: at,
    },
  }) satisfies EventRow;

/** An attempt and its provider turn. A fraction puts it between two turns of the thread. */
const attemptRows = (place: number, ordinal: number, status: TurnEnd) => {
  const attemptId = RunAttemptId.make(`attempt:${place}`);
  const ended = { status: "completed" as const, startedAt: at, completedAt: at };
  return [
    {
      type: "run-attempt.created",
      payload: {
        ...ended,
        id: attemptId,
        runId: runId(ordinal),
        attemptOrdinal: place === ordinal ? 2 : 1,
        rootNodeId: nodeId(ordinal),
        providerInstanceId: codex,
        providerThreadId,
        providerTurnId: ProviderTurnId.make(`turn:${place}`),
        reason: "initial",
      },
    },
    providerTurnRow(place, ordinal, attemptId, status === "rolled_back" ? "completed" : status),
  ] satisfies ReadonlyArray<EventRow>;
};

const turnRows = (ordinal: number, status: TurnEnd) => {
  const attemptId = RunAttemptId.make(`attempt:${ordinal}`);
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
    ...attemptRows(ordinal, ordinal, status),
  ] satisfies ReadonlyArray<EventRow>;
};

/**
 * Six turns with a snapshot before the first and after each. Turn 2 was continued in a second
 * provider turn. Turn 6 was rewound before, after a retry. Turns 2 and 4 changed a repository, and a
 * subagent has a snapshot of its own.
 */
const seedThread = (worktreePath: string) =>
  seed([
    {
      type: "thread.created",
      payload: makeThread(threadId, at, {
        worktreePath,
        branch,
        activeProviderThreadId: providerThreadId,
        // Created with another instance. The selected one below is the one that counts.
        providerInstanceId: ProviderInstanceId.make("claude"),
        modelSelection: { instanceId: codex, model: "gpt-5.4" },
      }),
    },
    {
      type: "provider-thread.updated",
      payload: makeProviderThread(threadId, providerThreadId, at, {
        providerSessionId: ProviderSessionId.make("session:rewind"),
        nativeThreadRef: { driver, nativeId: "native", strength: "strong" },
        lastRunOrdinal: 5,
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
    {
      type: "checkpoint-scope.created",
      payload: makeCheckpointScope(threadId, childScopeId, at, {
        parentScopeId: scopeId,
        providerThreadId,
        kind: "subagent",
        advancesAppRunCount: false,
        cwd: worktreePath,
      }),
    },
    ...turnRows(1, "completed"),
    ...turnRows(2, "completed"),
    providerTurnRow(2.5, 2, RunAttemptId.make("attempt:2"), "completed"),
    ...turnRows(3, "interrupted"),
    ...turnRows(4, "failed"),
    ...turnRows(5, "cancelled"),
    ...turnRows(6, "rolled_back"),
    ...attemptRows(5.5, 6, "rolled_back"),
    ...[0, 1, 2, 3, 4, 5, 6].map((ordinal) => ({
      type: "checkpoint.captured" as const,
      payload: makeCheckpoint(threadId, scopeId, ordinal, at, {
        runId: ordinal === 0 ? null : runId(ordinal),
        nodeId: nodeId(Math.max(1, ordinal)),
        appRunOrdinal: ordinal === 0 ? null : ordinal,
        status: ordinal === 6 ? "stale" : "ready",
      }),
    })),
    {
      type: "checkpoint.captured",
      payload: makeCheckpoint(threadId, childScopeId, 7, at, {
        runId: runId(6),
        nodeId: nodeId(6),
        appRunOrdinal: 7,
      }),
    },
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
  /** The driver now behind the thread's provider instance, or none once that one is retired. */
  readonly registeredDriver?: string | null;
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
  const sink = yield* EventSink.EventSinkV2;
  const { worktreesDir, worktreePath } = folders;
  const registeredDriver = world.registeredDriver === undefined ? driver : world.registeredDriver;
  const checkout = { cwd: path.dirname(worktreesDir), path: worktreePath };
  yield* seedThread(worktreePath);
  const calls: string[] = [];
  const restored: CheckpointId[] = [];
  const deletedRefs: CheckpointId[] = [];
  const discardedOrdinals: number[] = [];
  /** How many native turns each rewind dropped. */
  const droppedTurns: number[] = [];
  const committed: OrchestrationV2DomainEvent[] = [];
  let threadReads = 0;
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
          getThread: (id) => {
            threadReads++;
            return projections.getThread(id).pipe(Effect.tap(Deferred.succeed(reached, undefined)));
          },
          getCheckpointRollbackContext: (...args) => {
            calls.push("read");
            return projections.getCheckpointRollbackContext(...args);
          },
        }),
        Layer.mock(ServerConfig.ServerConfig)({ worktreesDir } as never),
        Layer.succeed(EventSink.EventSinkV2, {
          ...sink,
          writeWithEffects: (input) => {
            calls.push("commit");
            committed.push(...input.events);
            return sink.writeWithEffects(input);
          },
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (id) => {
            assert.equal(id, makeThread(threadId, at).projectId);
            return Effect.succeedSome({ workspaceRoot: checkout.cwd } as never);
          },
        }),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          findSavedWorktreeHead: () => Effect.succeed(null),
          pruneWorktrees: (input) =>
            Effect.sync(() => {
              assert.deepEqual(input, { ...checkout, branch });
              calls.push("prune");
            }),
          createWorktree: (input) =>
            Effect.gen(function* () {
              assert.deepEqual(input, { ...checkout, refName: branch });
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
            Effect.gen(function* () {
              assert.isTrue(yield* fileSystem.exists(path.join(worktreePath, ".git")));
              calls.push("files");
              restored.push(
                ...targets.map(({ checkpoint }) => checkpointId(checkpoint.ordinalWithinScope)),
              );
            }).pipe(Effect.orDie, Effect.andThen(world.onRestore ?? Effect.void)),
          deleteStaleRefs: ({ checkpoints }) =>
            Effect.sync(() => void deletedRefs.push(...checkpoints.map(({ id }) => id))),
          discardRepositorySnapshots: ({ ordinals }) =>
            Effect.sync(() => void discardedOrdinals.push(...ordinals)),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          getClosingSessionFolders: () => Effect.succeed([]),
          checkCompatible: (input) =>
            input.instanceId === codex && input.expectedDriver === registeredDriver
              ? Effect.void
              : Effect.fail(openError),
          open: (input) =>
            Effect.gen(function* () {
              calls.push("session");
              assert.equal(input.runtimePolicy.cwd, worktreePath);
              assert.equal(input.modelSelection.instanceId, codex);
              assert.equal(input.expectedDriver, driver);
              // The provider cannot start without the folder it works in.
              if (!(yield* fileSystem.exists(worktreePath).pipe(Effect.orDie)))
                return yield* openError;
              yield* world.onOpen ?? Effect.void;
              return session as never;
            }),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: ({ thread }) => {
            calls.push("policy");
            return Effect.succeed({ cwd: thread.worktreePath } as never);
          },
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
    committed,
    threadReads: () => threadReads,
    reached: Deferred.await(reached),
    runs: projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.map(({ runs }) => runs.map((run) => run.status))),
    /** Without `restoreFiles` the request says nothing about files, as older ones do. */
    rewind: (ordinal: number, restoreFiles?: boolean) =>
      service.execute({
        threadId,
        providerThreadId,
        scopeId,
        checkpointId: checkpointId(ordinal),
        ...(restoreFiles === undefined ? {} : { restoreFiles }),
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

const kept = ["completed", "completed", "interrupted", "failed", "cancelled", "rolled_back"];
const rewound = kept.map((status, index) => (index === 0 ? status : "rolled_back"));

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
    assert.equal(
      error.message,
      `Rollback target ${checkpointId(1)} for provider thread ${providerThreadId} on thread ${threadId} is incomplete or invalid.`,
    );
    assert.isUndefined(error.cause);
    assert.deepEqual(world.calls, ["free", "read"]);
    assert.equal(world.threadReads(), 1);
    assert.deepEqual(yield* world.runs, kept);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

// Storage cleanup removes the worktree while the rewind waits for it. A removal that fails half way
// leaves a folder that is no checkout but still holds the user's file.
it.effect.each([
  {
    name: "checks a removed worktree out again",
    calls: ["read", "prune", "checkout", "policy", "session", "files", "read", "commit"],
  },
  {
    name: "never recreates a folder outside Scient's worktrees",
    unmanaged: true,
    restoreFiles: false,
    calls: ["read", "policy", "session"],
    refused: "unexpected-failure",
  },
  {
    name: "replaces a leftover folder and keeps its file",
    leftover: true,
    calls: ["read", "prune", "checkout", "policy", "session", "files", "read", "commit"],
  },
  {
    name: "leaves a leftover folder alone when only the conversation rewinds",
    leftover: true,
    restoreFiles: false,
    calls: ["read", "policy", "session", "read", "commit"],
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
    calls: ["read", "prune", "checkout"],
    refused: "crash",
  },
  {
    name: "leaves a leftover folder of a provider that was retired",
    leftover: true,
    world: { registeredDriver: null },
    calls: ["read"],
    refused: "unexpected-failure",
  },
  {
    name: "leaves a leftover folder when another provider took over its instance",
    leftover: true,
    world: { registeredDriver: "cursor" },
    calls: ["read"],
    refused: "unexpected-failure",
  },
  {
    name: "puts a leftover folder back when the provider went away meanwhile",
    leftover: true,
    world: { onOpen: Effect.fail(openError) },
    calls: ["read", "prune", "checkout", "policy", "session"],
    refused: "unexpected-failure",
  },
  {
    name: "puts a leftover folder back when the session crashes while opening",
    leftover: true,
    world: { onOpen: Effect.die("the session cannot open") },
    calls: ["read", "prune", "checkout", "policy", "session"],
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
    yield* world.reached;
    assert.deepEqual(world.calls, []);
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
    if (row.unmanaged) return;
    // None leaves the folder it set aside.
    assert.deepEqual(yield* fileSystem.readDirectory(path.dirname(worktreePath)), ["feature"]);
    if (!row.leftover) return;
    assert.equal(yield* fileSystem.readFileString(path.join(worktreePath, "unsaved.txt")), "keep");
    // A refused rewind leaves no new checkout behind.
    const replaced = row.refused === undefined && row.restoreFiles !== false;
    assert.sameMembers(
      yield* fileSystem.readDirectory(worktreePath),
      replaced ? [".git", "unsaved.txt"] : ["unsaved.txt"],
    );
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
        payload: makeRun(threadId, runId(7), at, {
          ordinal: 7,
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
    yield* seed([
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:obsolete"), at, {
          type: "command_execution",
          runId: runId(1),
          input: "ls",
        }),
      },
    ]);
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = '{"obsolete":"item"}'`;
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET payload_json = '{"obsolete":"run"}' WHERE run_id = ${runId(1)}`;
    yield* sql`UPDATE orchestration_v2_projection_nodes
      SET payload_json = '{"obsolete":"node"}' WHERE node_id = ${nodeId(1)}`;
    yield* sql`UPDATE orchestration_v2_projection_checkpoints
      SET payload_json = json_set(payload_json, '$.files', 'obsolete file summary')
      WHERE ordinal_within_scope IN (0, 1, 6, 7)`;
    assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");

    yield* world.rewind(2);

    assert.deepEqual(world.droppedTurns, [3]);
    assert.deepEqual(world.restored, [checkpointId(2)]);
    assert.sameMembers(world.deletedRefs, [3, 4, 5].map(checkpointId));
    // A repository keeps its state at the target and loses what the discarded turns recorded,
    // including snapshots that have no record.
    assert.deepEqual(world.discardedOrdinals, [3, 4, 5]);
    const statuses = (rows: ReadonlyArray<{ readonly status: string }>) =>
      rows.map((row) => row.status);
    const rows = {
      runs: statuses(
        yield* sql<{ status: string }>`SELECT status FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} ORDER BY ordinal`,
      ),
      nodes: statuses(
        yield* sql<{ status: string }>`SELECT status FROM orchestration_v2_projection_nodes
          WHERE thread_id = ${threadId} ORDER BY node_id`,
      ),
    };
    const discarded = ["rolled_back", "rolled_back", "rolled_back", "rolled_back"];
    assert.deepEqual(rows.runs, ["completed", "completed", ...discarded]);
    assert.deepEqual(rows.nodes, rows.runs);
    assert.deepEqual(
      statuses(
        yield* sql<{ status: string }>`SELECT status FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = ${threadId} ORDER BY scope_id, ordinal_within_scope`,
      ),
      ["ready", "ready", "ready", "stale", "stale", "stale", "stale", "ready", "ready", "stale"],
    );
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect("rewinds stopped turns again and again, counting each discarded turn once", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const world = yield* makeRewind(yield* makeFolders());
    for (const ordinal of [4, 2, 0, 0]) yield* world.rewind(ordinal);

    // The last rewind finds nothing left to drop, so it never asks the provider.
    assert.deepEqual(world.droppedTurns, [1, 2, 3]);
    const discarded = [1, 2, 3, 4, 5];
    assert.sameMembers(world.deletedRefs, discarded.map(checkpointId));
    assert.sameMembers(
      world.committed.flatMap((event) => (event.type === "run.updated" ? [event.payload.id] : [])),
      discarded.map(runId),
    );
    const { runs, nodes, checkpoints } = yield* projections.getThreadRecords(threadId, [
      "runs",
      "nodes",
      "checkpoints",
    ]);
    assert.deepEqual(
      [...runs, ...nodes].map((row) => row.status),
      Array.from({ length: 12 }, () => "rolled_back" as const),
    );
    assert.sameMembers(
      checkpoints.flatMap((row) => (row.status === "ready" ? [row.id] : [])),
      [checkpointId(0), makeCheckpoint(threadId, childScopeId, 7, at).id],
    );
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect("stops offering the plans of a discarded turn, in the thread and in the sidebar", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const world = yield* makeRewind(yield* makeFolders());
    const plan = (id: string, ordinal: number) => ({
      id: PlanId.make(id),
      threadId,
      runId: runId(ordinal),
      nodeId: nodeId(ordinal),
      status: "active" as const,
    });
    const tasks = {
      kind: "todo_list" as const,
      steps: [{ id: "step", text: "Step", status: "running" as const }],
    };
    yield* seed([
      { type: "plan.updated", payload: { ...plan("kept-tasks", 1), ...tasks } },
      { type: "plan.updated", payload: { ...plan("discarded-tasks", 3), ...tasks } },
      {
        type: "plan.updated",
        payload: { ...plan("discarded-plan", 3), kind: "proposed_plan", markdown: "# Plan" },
      },
    ]);
    const offersPlan = projections
      .getThreadShell(threadId)
      .pipe(Effect.map((shell) => shell?.hasActionableProposedPlan));
    assert.isTrue(yield* offersPlan);

    yield* world.rewind(2, false);

    const { plans } = yield* projections.getThreadRecords(threadId, ["plans"]);
    assert.sameDeepMembers(
      plans.map(({ id, status }) => [id, status]),
      [
        ["kept-tasks", "active"],
        ["discarded-tasks", "superseded"],
        ["discarded-plan", "superseded"],
      ],
    );
    assert.isFalse(yield* offersPlan);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);

it.effect.each([
  { snapshot: "error" as const, cleared: [3, 4, 5, 6] },
  // A snapshot that was never taken has no ref.
  { snapshot: "missing" as const, cleared: [3, 5] },
])("rewinds the conversation, never the files, to a turn whose snapshot is $snapshot", (row) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const world = yield* makeRewind(yield* makeFolders());
    // Turn 6 was rewound before such boundaries were marked stale, so it can still be offered.
    yield* sql`UPDATE orchestration_v2_projection_checkpoints
      SET status = ${row.snapshot}, payload_json = json_set(payload_json, '$.status', ${row.snapshot})
      WHERE checkpoint_id IN (${checkpointId(2)}, ${checkpointId(4)}, ${checkpointId(6)})`;
    const refusal = (ordinal: number, restoreFiles?: boolean) =>
      Effect.flip(world.rewind(ordinal, restoreFiles)).pipe(
        Effect.map((error): ReadonlyArray<unknown> => [
          error._tag,
          "reason" in error && error.reason,
        ]),
      );

    const invalid = ["CheckpointRollbackExecutionError", "rollback-target-invalid"];
    assert.deepEqual(yield* refusal(2), invalid);
    assert.deepEqual(yield* refusal(6, false), [
      "CheckpointRollbackExecutionError",
      "provider-turn-unavailable",
    ]);
    assert.deepEqual(world.droppedTurns, []);

    yield* world.rewind(2, false);
    assert.deepEqual(world.droppedTurns, [3]);
    assert.deepEqual(world.restored, []);
    assert.deepEqual(
      (yield* world.runs).map((status) => status === "rolled_back"),
      [false, false, true, true, true, true],
    );
    // A failed snapshot can still have left a ref to clear.
    assert.sameMembers(world.deletedRefs, row.cleared.map(checkpointId));
    const { checkpoints } = yield* projections.getThreadRecords(threadId, ["checkpoints"]);
    assert.equal(checkpoints.find(({ id }) => id === checkpointId(4))?.status, "stale");

    assert.deepEqual(yield* refusal(4, false), invalid);
    assert.deepEqual(world.droppedTurns, [3]);
  }).pipe(Effect.scoped, Effect.provide(layerStores)),
);
