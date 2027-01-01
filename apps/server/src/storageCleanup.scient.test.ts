import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import type * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Sqlite from "./persistence/Sqlite.ts";
import { checkpointRefForScopeOrdinal } from "./orchestration-v2/CheckpointService.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type StorageCleanupReport,
  type StorageCleanupSettings,
  type WorktreeKeepWhen,
} from "@t3tools/contracts/settings";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "./config.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { layerTaskFoldersWithGit } from "./workspace/TaskFolders.testkit.ts";
import * as GitManager from "./git/GitManager.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Settings from "./serverSettings.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as EffectOutbox from "./orchestration-v2/EffectOutbox.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { withComputeWorkspaceReservation } from "./scient/compute/ComputeWorkspaceLifetime.ts";
import {
  CheckoutBarrier,
  CheckoutRecoveryRequiredError,
} from "./scient/workspace/CheckoutBarrier.ts";
import * as ThreadCommandExecutor from "./orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { CodexProviderCapabilities } from "./orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { ServerActivation } from "./serverActivation.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ProjectId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const cleanupFixture = (
  storageCleanup: StorageCleanupSettings = {
    ...DEFAULT_SERVER_SETTINGS.storageCleanup,
    worktreeAfterDays: 8,
    worktreeOnDelete: true,
  },
  sqlOverride?: SqlClient.SqlClient,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configured = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(configured.browserArtifactsDir, { recursive: true });
    const config = {
      ...configured,
      browserArtifactsDir: yield* fs.realPath(configured.browserArtifactsDir),
      // Canonical parent only, so a symlinked logs folder stays visible to cleanup.
      logsDir: path.join(
        yield* fs.realPath(path.dirname(configured.logsDir)),
        path.basename(configured.logsDir),
      ),
      worktreesDir: yield* fs.realPath(configured.worktreesDir),
    };
    const git = yield* GitVcsDriver.GitVcsDriver;
    const repo = yield* fs
      .makeTempDirectoryScoped({ prefix: "cleanup-repo-" })
      .pipe(Effect.flatMap(fs.realPath));
    const command = (cwd: string, args: string[]) =>
      git.execute({ operation: "cleanup-test", cwd, args });
    yield* command(repo, ["init", "-b", "main"]);
    yield* command(repo, ["config", "user.email", "cleanup@example.test"]);
    yield* command(repo, ["config", "user.name", "Cleanup test"]);
    yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
    yield* fs.writeFileString(`${repo}/.gitignore`, ".env\ndist/\nnode_modules/\n");
    yield* command(repo, ["add", "."]);
    yield* command(repo, ["commit", "-m", "initial"]);
    const worktree = `${config.worktreesDir}/feature`;
    yield* command(repo, ["worktree", "add", "-b", "feature", worktree]);
    let settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      storageCleanup,
    };
    let threads = [shell({ branch: "feature", worktreePath: worktree })];
    let archivedThreads: Array<OrchestrationV2ThreadShell> = [];
    let queuedThreadIds: Array<string> = [];
    let deletedThreads: OrchestrationV2ThreadShell[] = [];
    const projectRoots = [repo];
    let editBeforeRemoval = false;
    let ignoredBeforeIsolation: string | undefined;
    let recreateOriginal = false;
    let isolatedPath: string | undefined;
    let openSessionCwd: string | null = null;
    let sessionLive = true;
    let openSessionStatus: OrchestrationV2ProviderSession["status"] = "ready";
    let closingFolders:
      | ReadonlyArray<{
          readonly providerSessionId: string;
          readonly cwd: string;
          readonly threadIds: ReadonlyArray<string>;
        }>
      | undefined;
    const sessionQueries: Array<string> = [];
    let onSnapshotRead: Effect.Effect<void> = Effect.void;
    let taskFolders: Pick<TaskFolders.TaskFolders["Service"], "find" | "remove"> = {
      find: () => Effect.succeed(null),
      remove: () => Effect.succeed({ removed: [], kept: [] }),
    };
    let events: Stream.Stream<OrchestrationV2DomainEvent> = Stream.empty;
    let completions: Stream.Stream<void> = Stream.empty;
    const activated = yield* Deferred.make<void>();
    const context = yield* Layer.build(StorageCleanup.layer).pipe(
      Effect.provide(ThreadCommandExecutor.layer),
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(GitVcsDriver.GitVcsDriver, {
        ...git,
        execute: (input) =>
          Effect.gen(function* () {
            const worktreeArg = input.args.indexOf("worktree");
            if (
              worktreeArg !== -1 &&
              input.args[worktreeArg + 1] === "move" &&
              isolatedPath === undefined
            ) {
              const source = input.args[worktreeArg + 2]!;
              isolatedPath = input.args[worktreeArg + 3]!;
              if (ignoredBeforeIsolation !== undefined) {
                yield* fs.writeFileString(
                  `${source}/${ignoredBeforeIsolation}`,
                  "late ignored data\n",
                );
              }
              const result = yield* git.execute(input);
              if (recreateOriginal) {
                yield* fs.makeDirectory(source);
                yield* fs.writeFileString(`${source}/recreated.txt`, "new checkout data\n");
              }
              return result;
            }
            // Before Git's own clean check: inside `git worktree remove`, or on
            // Windows the same status check the removal makes before deleting.
            if (
              editBeforeRemoval &&
              (input.args.includes("remove") || input.args.includes("--porcelain"))
            ) {
              const target = input.args.includes("remove") ? input.args.at(-1)! : input.cwd;
              yield* fs.writeFileString(`${target}/tracked.txt`, "late edit\n");
              yield* fs.writeFileString(`${target}/notes.txt`, "untracked\n");
            }
            return yield* git.execute(input);
          }),
      }),
      Effect.provideService(Settings.ServerSettingsService, {
        getSettings: Effect.sync(() => settings),
        subscribeChanges: Effect.succeed(Stream.empty),
      } as unknown as Settings.ServerSettingsService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        list: () => Effect.sync(() => projectRoots.map((workspaceRoot) => ({ workspaceRoot }))),
        listShells: () =>
          Effect.sync(() =>
            projectRoots.map((workspaceRoot, index) => ({
              id: ProjectId.make(`project-${index + 1}`),
              workspaceRoot,
            })),
          ),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getShellSnapshot: (input?: { location?: string }) =>
          Effect.andThen(
            Effect.suspend(() => onSnapshotRead),
            Effect.sync(() => {
              const visible = [...threads, ...archivedThreads].filter(
                (thread) => thread.deletedAt === null,
              );
              return {
                threads:
                  input?.location === "archive"
                    ? []
                    : visible.filter((thread) => thread.archivedAt === null),
                archivedThreads:
                  input?.location === "active"
                    ? []
                    : visible.filter((thread) => thread.archivedAt !== null),
              };
            }),
          ),
        getThreadWorktreePaths: (input?: { includeArchived?: boolean }) =>
          Effect.sync(() =>
            [...threads, ...archivedThreads].flatMap((thread) =>
              thread.deletedAt === null &&
              (input?.includeArchived === true || thread.archivedAt === null) &&
              thread.worktreePath !== null
                ? [{ threadId: thread.id, worktreePath: thread.worktreePath }]
                : [],
            ),
          ),
        getThreadShell: (threadId: ThreadId) =>
          Effect.sync(
            () => [...threads, ...archivedThreads].find((thread) => thread.id === threadId) ?? null,
          ),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideService(ThreadManagement.ThreadManagementService, {
        getShellSnapshot: (input?: { threadIds?: ReadonlyArray<ThreadId> }) =>
          Effect.sync(() => ({
            threads: threads.filter((thread) => input?.threadIds?.includes(thread.id) ?? true),
            archivedThreads: [],
          })),
        dispatch: (command: OrchestrationV2ServerCommand) =>
          Effect.sync(() => {
            if (command.type === "thread.metadata.update" && command.branch != null) {
              const branch = command.branch;
              threads = threads.map((thread) =>
                thread.id === command.threadId && thread.branch === command.expectedBranch
                  ? { ...thread, branch }
                  : thread,
              );
            }
            return { sequence: 0, storedEvents: [] };
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      Effect.provideService(GitWorkflowService.GitWorkflowService, {
        currentBranch: (cwd: string) =>
          command(cwd, ["branch", "--show-current"]).pipe(
            Effect.map((result) => result.stdout.trim() || null),
          ),
      } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive: () => Effect.sync(() => sessionLive),
        // A live session recorded stopped is one whose close has not ended.
        getClosingSessionFolders: () =>
          Effect.sync(
            () =>
              closingFolders ??
              (sessionLive && openSessionStatus === "stopped" && openSessionCwd !== null
                ? [{ providerSessionId: "session-1", cwd: openSessionCwd, threadIds: [] }]
                : []),
          ),
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer))),
      Effect.provideService(EventSink.EventSinkV2, {
        write: () => Effect.succeed([]),
      } as unknown as EventSink.EventSinkV2["Service"]),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        streamReactorEvents: () => Stream.suspend(() => events),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Effect.provideService(EffectOutbox.EffectOutboxV2, {
        subscribeCompletions: Effect.succeed(Stream.suspend(() => completions)),
      } as unknown as EffectOutbox.EffectOutboxV2["Service"]),
      // wraps the SQL mock below: it
      // records session reads, gives each row its id, and honors a recorded-status filter, as
      // the real table would. A real database already does all of that.
      Effect.provideServiceEffect(
        SqlClient.SqlClient,
        Effect.gen(function* () {
          if (sqlOverride !== undefined) return yield* SqlClient.SqlClient;
          const query = (yield* SqlClient.SqlClient) as unknown as (
            strings: TemplateStringsArray,
          ) => Effect.Effect<ReadonlyArray<object>>;
          return Object.assign(
            (strings: TemplateStringsArray) => {
              const text = strings.join("");
              if (!text.includes("projection_provider_sessions")) return query(strings);
              sessionQueries.push(text);
              return openSessionStatus === "stopped" && text.includes("'stopped'")
                ? Effect.succeed([])
                : query(strings).pipe(
                    Effect.map((rows) =>
                      rows.map((row) => ({ provider_session_id: "session-1", ...row })),
                    ),
                  );
            },
            { in: (values: ReadonlyArray<string>) => values },
          ) as unknown as SqlClient.SqlClient;
        }),
      ),
      Effect.provideService(
        SqlClient.SqlClient,
        sqlOverride ??
          (((strings: TemplateStringsArray) =>
            Effect.sync(() =>
              strings.join("").includes("retained_checkpoint_threads")
                ? []
                : strings.join("").includes("orchestration_v2_projection_runs")
                  ? queuedThreadIds.map((threadId) => ({ thread_id: threadId }))
                  : openSessionCwd !== null &&
                      strings.join("").includes("projection_provider_sessions")
                    ? [
                        {
                          payload_json: JSON.stringify({
                            id: "session-1",
                            driver: "codex",
                            providerInstanceId: "codex",
                            status: "ready",
                            cwd: openSessionCwd,
                            model: null,
                            capabilities: CodexProviderCapabilities,
                            createdAt: "2026-06-01T12:00:00.000Z",
                            updatedAt: "2026-06-01T12:00:00.000Z",
                            lastError: null,
                          }),
                        },
                      ]
                    : strings.join("").includes("deleted_at IS NOT NULL")
                      ? deletedThreads.map((thread) => ({
                          payload_json: JSON.stringify(thread),
                          workspaceRoot: repo,
                        }))
                      : strings.join("").includes('AS "worktreePath"')
                        ? [
                            ...[...threads, ...archivedThreads].flatMap(
                              (thread) => thread.worktreePath ?? [],
                            ),
                            worktree,
                          ].map((worktreePath) => ({ worktreePath }))
                        : [],
            )) as unknown as SqlClient.SqlClient),
      ),
      Effect.provideService(GitManager.GitManager, {
        invalidateStatus: () => Effect.void,
        branchPullRequest: () => Effect.succeed(null),
      } as unknown as GitManager.GitManager["Service"]),
      Effect.provideService(TerminalManager.TerminalManager, {
        listMetadata: Effect.succeed([]),
      } as unknown as TerminalManager.TerminalManager["Service"]),
      Effect.provideService(PendingSettleScripts.PendingSettleScripts, {
        has: () => false,
        isQueued: () => false,
        track: () => (effect) => effect,
        unstarted: [],
        enqueue: () => Effect.succeed(false),
        settle: () => Effect.void,
        isPersisted: () => Effect.succeed(false),
      }),
      Effect.provideService(ServerActivation, Deferred.await(activated)),
      Effect.provideService(TaskFolders.TaskFolders, {
        find: (target: string) => taskFolders.find(target),
        remove: (input: Parameters<TaskFolders.TaskFolders["Service"]["remove"]>[0]) =>
          taskFolders.remove(input),
      } as unknown as TaskFolders.TaskFolders["Service"]),
    );
    return {
      service: Context.get(context, StorageCleanup.StorageCleanup),
      setTaskFolders: (service: typeof taskFolders) => {
        taskFolders = service;
      },
      editBeforeRemoval: () => {
        editBeforeRemoval = true;
      },
      addIgnoredBeforeIsolation: (file: string, obstructRollback = false) => {
        ignoredBeforeIsolation = file;
        recreateOriginal = obstructRollback;
      },
      isolatedPath: () => isolatedPath,
      fs,
      path,
      worktree,
      repo,
      config,
      command,
      setPolicy: (worktreeKeepWhen: WorktreeKeepWhen) => {
        settings = {
          ...settings,
          storageCleanup: { ...settings.storageCleanup, worktreeKeepWhen },
        };
      },
      setThreads: (next: typeof threads) => {
        threads = next;
      },
      setArchivedThreads: (next: Array<OrchestrationV2ThreadShell>) => {
        archivedThreads = next;
      },
      setQueuedThreadIds: (next: Array<string>) => {
        queuedThreadIds = next;
      },
      setDeletedThreads: (next: OrchestrationV2ThreadShell[]) => {
        deletedThreads = next;
      },
      setClosingFolders: (folders: typeof closingFolders) => {
        closingFolders = folders;
      },
      setSessionLive: (live: boolean) => {
        sessionLive = live;
      },
      setOpenSessionCwd: (cwd: string | null) => {
        openSessionCwd = cwd;
      },
      setOpenSessionStatus: (status: OrchestrationV2ProviderSession["status"]) => {
        openSessionStatus = status;
      },
      sessionQueries: () => sessionQueries,
      setOnSnapshotRead: (hook: Effect.Effect<void>) => {
        onSnapshotRead = hook;
      },
      activate: (
        domainEvents: Stream.Stream<OrchestrationV2DomainEvent>,
        outboxCompletions: Stream.Stream<void> = Stream.empty,
      ) => {
        events = domainEvents;
        completions = outboxCompletions;
        return Deferred.succeed(activated, undefined);
      },
    };
  });
const pausedMeasurementFixture = (storageCleanup?: StorageCleanupSettings) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const measuring = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let measuredPath: string | undefined;
    const fixture = yield* cleanupFixture(storageCleanup).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readDirectory: (directory, options) =>
          Effect.gen(function* () {
            if (directory === measuredPath) {
              yield* Deferred.succeed(measuring, undefined);
              yield* Deferred.await(resume);
            }
            return yield* fs.readDirectory(directory, options);
          }),
      }),
    );
    measuredPath = yield* fs.realPath(fixture.worktree);
    return { ...fixture, measuring, resume };
  });
const cleanupTestLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "storage-cleanup-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const runCleanupTest = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Digest.Digest
    | ServerConfig.ServerConfig
    | GitVcsDriver.GitVcsDriver
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | Scope.Scope
  >,
) => effect.pipe(Effect.provide(cleanupTestLayer));

// fork snapshot attempt ids (UUID v4).
const ATTEMPT_A = "00000000-0000-4000-8000-00000000000a";
const ATTEMPT_B = "00000000-0000-4000-8000-00000000000b";
const ATTEMPT_C = "00000000-0000-4000-8000-00000000000c";
const legacyCheckpointRef = (threadId: string, turn: number) =>
  `refs/t3/checkpoints/${Base64Url.encode(threadId)}/turn/${turn}`;

const checkpointCleanupFixture = Effect.fn("test.checkpointCleanupFixture")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fixture = yield* cleanupFixture(DEFAULT_SERVER_SETTINGS.storageCleanup, sql);
  const { repo, worktree, command } = fixture;
  const timestamp = DateTime.formatIso(at(0));
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: "project-1",
    title: "Checkpoint cleanup",
    workspace_root: repo,
    scripts_json: "[]",
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: timestamp,
  })}`;
  const addThread = Effect.fn("test.addCheckpointThread")(function* (
    id: string,
    options: {
      deleted?: boolean;
      archived?: boolean;
      source?: string;
      legacyOnly?: boolean;
      // a Scient conversation fork's recorded snapshot ref.
      forkSnapshot?: string | null;
    } = {},
  ) {
    const scopeId = CheckpointScopeId.make(`scope:${id}`);
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: "project-1",
      title: id,
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: timestamp,
      updated_at: timestamp,
      archived_at: options.archived ? timestamp : null,
      deleted_at: options.deleted ? timestamp : null,
      payload_json: JSON.stringify({
        worktreePath: worktree,
        forkedFrom: options.source ? { type: "run", threadId: options.source } : null,
      }),
    })}`;
    // Only the fields cleanup reads; a fork's setup state is Scient's own record.
    if (options.forkSnapshot !== undefined)
      yield* sql`INSERT INTO scient_conversation_forks (thread_id, fork_json) VALUES (${id}, ${JSON.stringify(
        { cwd: worktree, checkpointRef: options.forkSnapshot },
      )})`;
    if (!options.legacyOnly)
      yield* sql`INSERT INTO orchestration_v2_projection_checkpoint_scopes ${sql.insert({
        scope_id: scopeId,
        thread_id: id,
        node_id: `node:${id}`,
        kind: "root_run",
        ordinal_within_parent: 0,
        advances_app_run_count: 1,
        created_at: timestamp,
        payload_json: JSON.stringify({ cwd: worktree }),
      })}`;
    const refs: string[] = options.legacyOnly
      ? [legacyCheckpointRef(id, 0)]
      : [
          yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 0 }),
          yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 1 }),
          legacyCheckpointRef(id, 0),
        ];
    for (const ref of refs) yield* command(repo, ["update-ref", ref, "HEAD"]);
    return refs;
  });
  const listRefs = () =>
    git
      .execute({
        operation: "cleanup-test.list-checkpoints",
        cwd: repo,
        args: ["for-each-ref", "--format=%(refname)", "refs/t3/"],
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(Effect.map(({ stdout }) => stdout.trim().split("\n").filter(Boolean).sort()));
  // ForkCheckpointOwnership's snapshot name in a thread's own namespace.
  const forkSnapshotRef = (threadId: string, attempt: string) =>
    `${legacyCheckpointRef(threadId, 0)}-${attempt}`;
  return { ...fixture, sql, addThread, listRefs, forkSnapshotRef };
});

describe("checkpoint ref cleanup (Scient)", () => {
  it.live("prunes other deleted threads when one fork contains malformed JSON", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, sql, addThread, listRefs } = yield* checkpointCleanupFixture();
        const damaged = yield* addThread("damaged", { deleted: true, forkSnapshot: null });
        yield* addThread("deleted", { deleted: true });
        const active = yield* addThread("active");
        yield* sql`UPDATE scient_conversation_forks SET fork_json = '{bad' WHERE thread_id = 'damaged'`;
        yield* service.runNow;
        expect((yield* listRefs()).filter((ref) => !damaged.includes(ref))).toEqual(
          active.toSorted(),
        );
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("prunes a deleted fork's recorded snapshot and only that one", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, repo, command, addThread, listRefs, forkSnapshotRef } =
          yield* checkpointCleanupFixture();
        const deleted = forkSnapshotRef("fork-deleted", ATTEMPT_A);
        const live = forkSnapshotRef("fork-live", ATTEMPT_B);
        // Unrecorded: another attempt's leftover, and a ref recorded in another thread's namespace.
        const unrecorded = forkSnapshotRef("fork-deleted", ATTEMPT_B);
        const foreign = forkSnapshotRef("other", ATTEMPT_C);
        yield* addThread("fork-deleted", { deleted: true, forkSnapshot: deleted });
        const liveRefs = yield* addThread("fork-live", { forkSnapshot: live });
        yield* addThread("fork-foreign", { deleted: true, forkSnapshot: foreign });
        for (const ref of [deleted, live, unrecorded, foreign])
          yield* command(repo, ["update-ref", ref, "HEAD"]);
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([...liveRefs, live, unrecorded, foreign].sort());
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  it.live("keeps a deleted fork's snapshot while a fork attempt still holds it", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, sql, repo, command, addThread, listRefs, forkSnapshotRef } =
          yield* checkpointCleanupFixture();
        const snapshot = forkSnapshotRef("fork-reserved", ATTEMPT_A);
        yield* addThread("fork-reserved", { deleted: true, forkSnapshot: snapshot });
        yield* command(repo, ["update-ref", snapshot, "HEAD"]);
        yield* sql`INSERT INTO scient_fork_checkpoint_ownership ${sql.insert({
          attempt_id: ATTEMPT_A,
          command_id: "fork-command",
          target_thread_id: "fork-reserved",
          cwd: repo,
          checkpoint_ref: snapshot,
          checkpoint_oid: null,
          owner_pid: process.pid,
        })}`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([snapshot]);
        yield* sql`DELETE FROM scient_fork_checkpoint_ownership`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([]);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );

  // A Scient fork copies its boundary into its own snapshot, so a live fork of a deleted fork
  // needs none of the deleted one's refs; a T3 run fork keeps its source's, snapshot included.
  it.live("prunes a deleted fork's snapshot under a live Scient fork, not under a run fork", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, sql, repo, command, addThread, listRefs, forkSnapshotRef } =
          yield* checkpointCleanupFixture();
        const parent = forkSnapshotRef("fork-parent", ATTEMPT_A);
        const child = forkSnapshotRef("fork-child", ATTEMPT_B);
        const parentRefs = yield* addThread("fork-parent", { deleted: true, forkSnapshot: parent });
        const childRefs = yield* addThread("fork-child", { forkSnapshot: child });
        for (const ref of [parent, child]) yield* command(repo, ["update-ref", ref, "HEAD"]);
        yield* service.runNow;
        expect(yield* listRefs()).toEqual([...childRefs, child].sort());

        for (const ref of [...parentRefs, parent])
          yield* command(repo, ["update-ref", ref, "HEAD"]);
        yield* addThread("run-child", { source: "fork-parent" });
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = 'deleted' WHERE thread_id = 'fork-child'`;
        yield* service.runNow;
        expect(yield* listRefs()).toEqual(expect.arrayContaining([...parentRefs, parent]));
        expect(yield* listRefs()).not.toContain(child);
      }).pipe(Effect.provide(Sqlite.layerMemory)),
    ),
  );
});

// A task folder's checkouts get the guards a single worktree gets.
const taskFolderCleanupFixture = Effect.gen(function* () {
  const fixture = yield* cleanupFixture();
  const { fs, repo, command } = fixture;
  const trackedRepository = Effect.fnUntraced(function* (name: string) {
    const folder = `${repo}/dist/${name}`;
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* command(folder, ["init", "-b", "main"]);
    yield* command(folder, ["config", "user.email", "cleanup@example.test"]);
    yield* command(folder, ["config", "user.name", "Cleanup test"]);
    yield* fs.writeFileString(`${folder}/tracked.txt`, "original\n");
    yield* fs.writeFileString(`${folder}/.gitignore`, ".env\n");
    yield* command(folder, ["add", "."]);
    yield* command(folder, ["commit", "-m", "initial"]);
    return { name, path: folder };
  });
  const api = yield* trackedRepository("api");
  const web = yield* trackedRepository("web");
  const git = yield* GitVcsDriver.GitVcsDriver;
  const context = yield* Layer.build(
    layerTaskFoldersWithGit({
      workspaceRoot: repo,
      trackedFolders: [api, web],
      thread: null,
    }).pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(
    // Cleanup immediately checks index.lock. Finish Git's checkout refresh before inspecting
    // the worktrees, so only the fixture's intended guards can keep them.
    Effect.provideService(GitVcsDriver.GitVcsDriver, {
      ...git,
      createWorktree: (input, options) =>
        git.createWorktree(input, { ...options, refreshIndexBeforeReturning: true }),
    }),
  );
  const taskFolders = Context.get(context, TaskFolders.TaskFolders);
  const plan = yield* taskFolders.plan({ projectId: ProjectId.make("project-1") });
  const { taskFolder } = yield* taskFolders.create({
    plan: plan!,
    branch: "task",
    projectStart: { refName: "main", baseRefName: "main" },
    startFromOrigin: false,
    projectCommands: "permitted",
  });
  fixture.setTaskFolders(taskFolders);
  fixture.setThreads([shell({ branch: "task", worktreePath: taskFolder.root })]);
  return { ...fixture, taskFolders, root: taskFolder.root };
});

const taskFolderEntries = (report: StorageCleanupReport, root: string) =>
  report.entries
    .filter((entry) => entry.path?.startsWith(root))
    .map(({ path, outcome, reason }) => ({ path, outcome, reason }))
    .toSorted((left, right) => left.path!.localeCompare(right.path!));

it.live("keeps a task folder's checkout while its Overleaf sync needs recovery", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, root } = yield* taskFolderCleanupFixture;
      const web = yield* fs.realPath(`${root}/dist/web`);
      yield* (yield* CheckoutBarrier).settleBeforeBulk((section) =>
        section.root === web
          ? Effect.fail(new CheckoutRecoveryRequiredError({ checkout: section.root }))
          : Effect.void,
      );

      const report = yield* service.runNow;

      expect(taskFolderEntries(report, root)).toEqual([
        { path: root, outcome: "kept", reason: "Holds a repository that was kept" },
        { path: `${root}/dist/api`, outcome: "removed", reason: expect.any(String) },
        {
          path: `${root}/dist/web`,
          outcome: "kept",
          reason: "An unfinished Overleaf sync needs recovery first",
        },
      ]);
      expect(yield* fs.readFileString(`${root}/dist/web/tracked.txt`)).toBe("original\n");
    }),
  ),
);

it.live("keeps the files an Overleaf sync finishes into a task folder's checkout at removal", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, root } = yield* taskFolderCleanupFixture;
      const web = yield* fs.realPath(`${root}/dist/web`);
      yield* (yield* CheckoutBarrier).settleBeforeBulk((section) =>
        section.root === web
          ? fs.writeFileString(`${web}/.env`, "synced from Overleaf\n").pipe(Effect.orDie)
          : Effect.void,
      );

      const report = yield* service.runNow;

      expect(taskFolderEntries(report, root)).toEqual([
        { path: root, outcome: "kept", reason: "Holds a repository that was kept" },
        { path: `${root}/dist/api`, outcome: "removed", reason: expect.any(String) },
        { path: `${root}/dist/web`, outcome: "kept", reason: "Has ignored files (.env)" },
      ]);
      expect(yield* fs.readFileString(`${root}/dist/web/.env`)).toBe("synced from Overleaf\n");
    }),
  ),
);

it.live("keeps a task folder's checkout that gains ignored files after it was inspected", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, root, taskFolders, setTaskFolders } = yield* taskFolderCleanupFixture;
      // A build writes its output into the checkout right after its checks passed.
      setTaskFolders({
        find: taskFolders.find,
        remove: (input) =>
          taskFolders.remove({
            ...input,
            inspect: (checkout, phase) =>
              input.inspect!(checkout, phase).pipe(
                Effect.tap(() =>
                  checkout.worktreePath.endsWith("web")
                    ? fs
                        .writeFileString(`${checkout.worktreePath}/.env`, "late output\n")
                        .pipe(Effect.orDie)
                    : Effect.void,
                ),
              ),
          }),
      });

      const report = yield* service.runNow;

      expect(taskFolderEntries(report, root)).toEqual([
        { path: root, outcome: "kept", reason: "Holds a repository that was kept" },
        { path: `${root}/dist/api`, outcome: "removed", reason: expect.any(String) },
        { path: `${root}/dist/web`, outcome: "kept", reason: "Has ignored files (.env)" },
      ]);
      expect(yield* fs.readFileString(`${root}/dist/web/.env`)).toBe("late output\n");
      expect(yield* fs.readFileString(`${root}/dist/web/tracked.txt`)).toBe("original\n");
    }),
  ),
);

it.live("leaves a task folder whose project has a teardown command to the user", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, repo, root } = yield* taskFolderCleanupFixture;
      yield* fs.writeFileString(
        `${repo}/t3.json`,
        JSON.stringify({
          worktreeLayout: {
            create: 'mkdir -p "$T3_WORKTREE_PROJECT_PATH"',
            remove: 'touch "$T3_PROJECT_ROOT/torn-down" && rm -rf "$T3_WORKTREE_ROOT"',
          },
        }),
      );

      const report = yield* service.runNow;

      expect(taskFolderEntries(report, root)).toEqual([
        {
          path: root,
          outcome: "kept",
          reason: "Its project has a teardown command, so it is removed only when you remove it",
        },
      ]);
      expect(yield* fs.exists(`${repo}/torn-down`)).toBe(false);
      expect(yield* fs.readFileString(`${root}/dist/api/tracked.txt`)).toBe("original\n");
      expect(yield* fs.readFileString(`${root}/dist/web/tracked.txt`)).toBe("original\n");
    }),
  ),
);

// A fenced link's request may not run the project's commands, but a folder laid out for one
// before that rule is still the project's to tear down: it stays, and the command never runs.
it.live("leaves a fenced link's task folder whose project has a teardown command", () =>
  runCleanupTest(
    Effect.gen(function* () {
      const { service, fs, repo, root, setThreads } = yield* taskFolderCleanupFixture;
      setThreads([
        shell({
          branch: "task",
          worktreePath: root,
          linkOrigin: { sessionId: "laptop", label: "laptop", access: "auto" },
        }),
      ]);
      yield* fs.writeFileString(
        `${repo}/t3.json`,
        JSON.stringify({
          worktreeLayout: {
            create: 'mkdir -p "$T3_WORKTREE_PROJECT_PATH"',
            remove: 'touch "$T3_PROJECT_ROOT/torn-down" && rm -rf "$T3_WORKTREE_ROOT"',
          },
        }),
      );

      const report = yield* service.runNow;

      expect(taskFolderEntries(report, root)).toEqual([
        {
          path: root,
          outcome: "kept",
          reason: "Its project has a teardown command, so it is removed only when you remove it",
        },
      ]);
      expect(yield* fs.exists(`${repo}/torn-down`)).toBe(false);
      expect(yield* fs.readFileString(`${root}/dist/api/tracked.txt`)).toBe("original\n");
      expect(yield* fs.readFileString(`${root}/dist/web/tracked.txt`)).toBe("original\n");
    }),
  ),
);

describe("deleted thread worktrees (Scient)", () => {
  const parent = (worktreePath: string) =>
    shell({ branch: "feature", worktreePath, deletedAt: at(-DAY_MS) });
  // Deleting the parent leaves its native subagent thread in the projection.
  const subagent = (
    owner: OrchestrationV2ThreadShell,
    overrides: Partial<OrchestrationV2ThreadShell> = {},
  ) =>
    shell({
      id: ThreadId.make("child"),
      title: "Subagent",
      branch: "feature",
      worktreePath: owner.worktreePath,
      status: "completed",
      createdBy: "agent",
      creationSource: "provider",
      lineage: {
        rootThreadId: owner.id,
        parentThreadId: owner.id,
        relationshipToParent: "subagent",
      },
      ...overrides,
    });

  it.effect.each(["queued", "retiring-session"] as const)(
    "keeps a deleted parent's checkout while its archived native child has %s work",
    (ownerKind) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* cleanupFixture({
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeAfterDays: null,
          worktreeOnDelete: true,
        });
        const owner = parent(fixture.worktree);
        const child = subagent(owner, { archivedAt: at(-DAY_MS) });
        fixture.setDeletedThreads([owner]);
        fixture.setThreads([]);
        fixture.setArchivedThreads([child]);
        if (ownerKind === "queued") fixture.setQueuedThreadIds([child.id]);
        else {
          fixture.setOpenSessionCwd(fixture.worktree);
          fixture.setOpenSessionStatus("stopped");
        }
        const retained = yield* fixture.service.runNow;
        expect(retained.entries[0]).toMatchObject({
          threadId: owner.id,
          outcome: "kept",
          reason:
            ownerKind === "queued"
              ? "Thread is running or has pending work"
              : "Provider session is still open",
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        fixture.setQueuedThreadIds([]);
        fixture.setSessionLive(false);
        expect((yield* fixture.service.runNow).entries[0]?.outcome).toBe("removed");
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(false);
      }).pipe(Effect.provide(cleanupTestLayer)),
  );

  it.effect(
    "keeps a deleted parent's checkout when its archived native child queues during measurement",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fixture = yield* pausedMeasurementFixture({
          ...DEFAULT_SERVER_SETTINGS.storageCleanup,
          worktreeAfterDays: null,
          worktreeOnDelete: true,
        });
        const owner = parent(fixture.worktree);
        const child = subagent(owner, { archivedAt: at(-DAY_MS) });
        fixture.setDeletedThreads([owner]);
        fixture.setThreads([]);
        fixture.setArchivedThreads([child]);
        const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
        yield* Deferred.await(fixture.measuring);
        fixture.setQueuedThreadIds([child.id]);
        yield* Deferred.succeed(fixture.resume, undefined);
        expect((yield* Fiber.join(cleanup)).entries[0]).toMatchObject({
          threadId: owner.id,
          outcome: "kept",
          reason: "Thread activity or shared worktree changed since check",
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
      }).pipe(Effect.provide(cleanupTestLayer)),
  );
});

describe("storage cleanup reports and local file policies (Scient)", () => {
  it.live("keeps leftover git metadata whose back-pointer cannot be read", (context) =>
    runCleanupTest(
      Effect.gen(function* () {
        if ((yield* HostProcess.isWindows) || (yield* HostProcess.UserId) === 0)
          return context.skip();
        const fixture = yield* cleanupFixture();
        const adminDir = (yield* fixture.command(fixture.worktree, [
          "rev-parse",
          "--absolute-git-dir",
        ])).stdout.trim();
        const stuck = `${adminDir}/scratch`;
        yield* fixture.fs.makeDirectory(stuck);
        yield* fixture.fs.writeFileString(`${stuck}/f`, "x\n");
        yield* fixture.fs.chmod(stuck, 0o555);
        yield* Effect.addFinalizer(() => fixture.fs.chmod(stuck, 0o755).pipe(Effect.ignore));
        yield* fixture.service.runNow;
        // The metadata could be deleted now, but nothing shows which checkout owns it.
        yield* fixture.fs.chmod(stuck, 0o755);
        const gitdir = `${adminDir}/gitdir`;
        yield* fixture.fs.writeFileString(gitdir, `${fixture.worktree}/.git\n`);
        yield* fixture.fs.chmod(gitdir, 0o000);
        yield* Effect.addFinalizer(() => fixture.fs.chmod(gitdir, 0o644).pipe(Effect.ignore));
        expect((yield* fixture.service.runNow).entries).toEqual([
          expect.objectContaining({ path: fixture.worktree, outcome: "failed" }),
        ]);
        expect(yield* fixture.fs.exists(`${stuck}/f`)).toBe(true);
        // Readable again, it names a checkout that is gone, so the next sweep deletes it.
        yield* fixture.fs.chmod(gitdir, 0o644);
        expect((yield* fixture.service.runNow).entries).toEqual([
          expect.objectContaining({ path: fixture.worktree, outcome: "removed" }),
        ]);
        expect(yield* fixture.fs.exists(adminDir)).toBe(false);
      }),
    ),
  );

  it.live.each([
    ["before it writes its back-pointer", false],
    ["once its back-pointer names its checkout", true],
  ] as const)("keeps a new worktree's git metadata that took a leftover's name %s", (_, linked) =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        const path = yield* Path.Path;
        const adminDir = (yield* fixture.command(fixture.worktree, [
          "rev-parse",
          "--absolute-git-dir",
        ])).stdout.trim();
        const stuck = `${adminDir}/scratch`;
        yield* fixture.fs.makeDirectory(stuck);
        yield* fixture.fs.writeFileString(`${stuck}/f`, "x\n");
        yield* fixture.fs.chmod(stuck, 0o555);
        yield* Effect.addFinalizer(() => fixture.fs.chmod(stuck, 0o755).pipe(Effect.ignore));
        yield* fixture.service.runNow;
        // Pruned by hand, then Git adds a worktree elsewhere under the same name; its metadata
        // exists before its checkout does.
        yield* fixture.fs.chmod(stuck, 0o755);
        yield* fixture.command(fixture.repo, ["worktree", "prune"]);
        expect(yield* fixture.fs.exists(adminDir)).toBe(false);
        const elsewhere = `${fixture.config.worktreesDir}/elsewhere/${path.basename(fixture.worktree)}`;
        yield* fixture.fs.makeDirectory(adminDir, { recursive: true });
        yield* fixture.fs.writeFileString(`${adminDir}/locked`, "initializing\n");
        if (linked) yield* fixture.fs.writeFileString(`${adminDir}/gitdir`, `${elsewhere}/.git\n`);
        yield* fixture.service.runNow;
        expect(yield* fixture.fs.readFileString(`${adminDir}/locked`)).toBe("initializing\n");
        // The record is dropped with the leftover it named.
        expect(
          yield* fixture.fs.exists(`${fixture.config.stateDir}/storage-cleanup-leftovers.json`),
        ).toBe(false);
      }),
    ),
  );

  // after its physical close timed out still holds its worktree while its process runs.
  it.live("keeps a worktree under a session recorded stopped whose process is still live", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setOpenSessionCwd(fixture.worktree);
        fixture.setOpenSessionStatus("stopped");
        const kept = yield* fixture.service.runNow;
        expect(kept.entries[0]).toMatchObject({
          outcome: "kept",
          reason: "Provider session is still open",
          bytes: null,
        });
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        // Once its physical close ends, the stopped session no longer holds it, and only
        // the indexed read of unstopped sessions runs: its stored payload is not read.
        fixture.setSessionLive(false);
        const queriesBefore = fixture.sessionQueries().length;
        const removed = yield* fixture.service.runNow;
        expect(removed.entries[0]).toMatchObject({ outcome: "removed" });
        const queries = fixture.sessionQueries().slice(queriesBefore);
        expect(queries.length).toBeGreaterThan(0);
        expect(
          queries.filter(
            (query) =>
              !query.includes(
                "INDEXED BY orchestration_v2_projection_provider_sessions_instance_status_idx",
              ),
          ),
        ).toEqual([]);
      }),
    ),
  );

  // On macOS and Windows another spelling names the same folder, and realpath keeps the spelling
  // it was given.
  it.live("keeps a worktree a closing session names with another letter case", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* cleanupFixture();
        const swapCase = (name: string) =>
          [...name]
            .map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()))
            .join("");
        const alias = path.join(
          swapCase(path.dirname(fixture.worktree)),
          swapCase(path.basename(fixture.worktree)),
        );
        expect(alias).not.toBe(fixture.worktree);
        // On a case-sensitive filesystem the other spelling is another, missing folder.
        const sameFolder = yield* fixture.fs.exists(alias);
        fixture.setSessionLive(false);
        fixture.setClosingFolders([{ providerSessionId: "session-1", cwd: alias, threadIds: [] }]);
        expect((yield* fixture.service.runNow).entries[0]).toMatchObject(
          sameFolder
            ? { outcome: "kept", reason: "Provider session is still open" }
            : { outcome: "removed" },
        );
        expect(yield* fixture.fs.exists(fixture.worktree)).toBe(sameFolder);
      }),
    ),
  );

  // Deleting a thread detaches its session before the process stops; if that stop hangs, only
  // the session manager still knows the folder is in use.
  it.live(
    "keeps a worktree under a detached session still closing, reading sessions by index",
    () =>
      runCleanupTest(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
          // The cleanup worker forks while the layer builds, so it records from the start.
          const fixture = yield* cleanupFixture(undefined, sql).pipe(
            Effect.provideService(Statement.CurrentTransformer, (statement) => {
              const compiled = statement.compile();
              if (compiled[0].includes("orchestration_v2_projection_provider_sessions"))
                statements.push(compiled);
              return Effect.succeed(statement);
            }),
          );
          const session: OrchestrationV2ProviderSession = {
            id: ProviderSessionId.make("session-1"),
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            status: "stopped",
            cwd: fixture.worktree,
            model: null,
            capabilities: CodexProviderCapabilities,
            createdAt: DateTime.makeUnsafe("2026-06-01T12:00:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-06-01T12:00:00.000Z"),
            lastError: null,
          };
          // Recorded stopped, with no thread binding left.
          yield* sql`INSERT INTO orchestration_v2_projection_provider_sessions ${sql.insert({
            provider_session_id: session.id,
            thread_id: null,
            provider: "codex",
            driver: "codex",
            provider_instance_id: "codex",
            status: "stopped",
            model: null,
            updated_at: "2026-06-01T12:00:00.000Z",
            payload_json: JSON.stringify({
              ...session,
              createdAt: "2026-06-01T12:00:00.000Z",
              updatedAt: "2026-06-01T12:00:00.000Z",
            }),
          })}`;

          // A crash can leave an unstopped row behind; one that is not live is never decoded.
          yield* sql`INSERT INTO orchestration_v2_projection_provider_sessions ${sql.insert({
            provider_session_id: "stale-session",
            thread_id: null,
            provider: "codex",
            driver: "codex",
            provider_instance_id: "codex",
            status: "running",
            model: null,
            updated_at: "2026-06-01T12:00:00.000Z",
            payload_json: "not a session payload",
          })}`;
          fixture.setSessionLive(false);

          fixture.setClosingFolders([
            { providerSessionId: session.id, cwd: fixture.worktree, threadIds: [] },
          ]);
          expect((yield* fixture.service.runNow).entries[0]).toMatchObject({
            outcome: "kept",
            reason: "Provider session is still open",
          });
          fixture.setClosingFolders([]);
          expect((yield* fixture.service.runNow).entries[0]).toMatchObject({ outcome: "removed" });

          // The session table is read only through T3's status index, then by rowid.
          const sessionTableAccess =
            /^(SCAN|SEARCH) orchestration_v2_projection_provider_sessions\b(?!_)/;
          const accesses: Array<string> = [];
          for (const [text, params] of statements) {
            const plan = (yield* sql.unsafe<{ detail: string }>(
              `EXPLAIN QUERY PLAN ${text}`,
              params,
            )).map((row) => row.detail);
            accesses.push(...plan.filter((detail) => sessionTableAccess.test(detail)));
          }
          expect(accesses.length).toBeGreaterThan(0);
          for (const access of accesses) {
            expect(
              access.includes(
                "orchestration_v2_projection_provider_sessions_instance_status_idx",
              ) || /^SEARCH .* USING INTEGER PRIMARY KEY \(rowid=\?\)$/.test(access),
              access,
            ).toBe(true);
          }
          expect(
            accesses.some((access) =>
              access.includes("orchestration_v2_projection_provider_sessions_instance_status_idx"),
            ),
          ).toBe(true);
          expect(accesses.some((access) => access.includes("USING INTEGER PRIMARY KEY"))).toBe(
            true,
          );
        }).pipe(Effect.provide(Sqlite.layerMemory)),
      ),
  );

  it.live("preserves tracked and untracked files when removal is rejected after inspection", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setPolicy("tracked-changes");
        fixture.editBeforeRemoval();
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({ outcome: "failed", bytes: null, files: null });
        expect(report.bytesFreed).toBe(0);
        expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
          "late edit\n",
        );
        expect(yield* fixture.fs.readFileString(`${fixture.worktree}/notes.txt`)).toBe(
          "untracked\n",
        );
      }),
    ),
  );

  it.live("restores ignored data created after the final original-path inspection", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.addIgnoredBeforeIsolation(".env");
        const report = yield* fixture.service.runNow;
        expect(report.entries[0]).toMatchObject({
          outcome: "kept",
          path: fixture.worktree,
          bytes: null,
          files: null,
        });
        expect(report.entries[0]?.reason).toContain("ignored files");
        expect(report.bytesFreed).toBe(0);
        expect(yield* fixture.fs.readFileString(`${fixture.worktree}/.env`)).toBe(
          "late ignored data\n",
        );
        expect(yield* fixture.fs.readFileString(`${fixture.worktree}/tracked.txt`)).toBe(
          "original\n",
        );
        expect(
          (yield* fixture.command(fixture.worktree, ["branch", "--show-current"])).stdout.trim(),
        ).toBe("feature");
        const isolated = fixture.isolatedPath()!;
        expect(yield* fixture.fs.exists(isolated)).toBe(false);
        expect(yield* fixture.fs.exists(fixture.path.dirname(isolated))).toBe(false);
      }),
    ),
  );

  it.live.each(["linked", "lost gitfile"] as const)(
    "keeps a partially removed checkout and its metadata for recovery (%s)",
    (failure) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          // T3 removes the checkout in a child process. Model an interrupted child
          // after it unlinks a tracked file, with or without the worktree gitfile.
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                if (command._tag !== "StandardCommand") return spawner.spawn(command);
                const worker = command.args.indexOf("__remove-worktree-contents");
                if (worker === -1) return spawner.spawn(command);
                const isolated = command.args[worker + 1];
                if (typeof isolated !== "string") return spawner.spawn(command);
                expect(isolated).toContain(".scient-cleanup-");
                expect(path.basename(isolated)).toBe("checkout");
                return Effect.gen(function* () {
                  yield* fs.remove(path.join(isolated, "tracked.txt"));
                  if (failure === "lost gitfile") yield* fs.remove(path.join(isolated, ".git"));
                  return yield* PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "remove",
                    pathOrDescriptor: isolated,
                  });
                });
              }),
            ),
          );
          const adminDir = (yield* fixture.command(fixture.worktree, [
            "rev-parse",
            "--absolute-git-dir",
          ])).stdout.trim();

          const report = yield* fixture.service.runNow;
          const isolated = fixture.isolatedPath()!;
          expect(report.entries[0]).toMatchObject({ outcome: "failed", path: fixture.worktree });
          expect(report.entries[0]?.reason).toContain(isolated);
          expect(yield* fs.exists(fixture.worktree)).toBe(false);
          expect(yield* fs.exists(fixture.path.join(isolated, "tracked.txt"))).toBe(false);
          expect(yield* fs.exists(fixture.path.join(isolated, ".git"))).toBe(failure === "linked");
          yield* fixture.service.runNow;
          expect(yield* fs.exists(adminDir)).toBe(true);
        }),
      ),
  );

  it.live(
    "preserves recreated original data and reports the isolated checkout when rollback is obstructed",
    () =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.addIgnoredBeforeIsolation(".env", true);
          const report = yield* fixture.service.runNow;
          const isolated = fixture.isolatedPath()!;
          expect(report.entries[0]).toMatchObject({
            outcome: "failed",
            path: fixture.worktree,
            bytes: null,
            files: null,
          });
          expect(report.entries[0]?.reason).toContain(isolated);
          expect(report.counts).toEqual({ removed: 0, kept: 0, failed: 1 });
          expect(report.bytesFreed).toBe(0);
          expect(yield* fixture.fs.readFileString(`${fixture.worktree}/recreated.txt`)).toBe(
            "new checkout data\n",
          );
          expect(yield* fixture.fs.readFileString(`${isolated}/.env`)).toBe("late ignored data\n");
          expect(yield* fixture.fs.readFileString(`${isolated}/tracked.txt`)).toBe("original\n");
          expect(
            (yield* fixture.command(isolated, ["branch", "--show-current"])).stdout.trim(),
          ).toBe("feature");
          const listing = yield* fixture.command(isolated, ["worktree", "list", "--porcelain"]);
          expect(listing.stdout).toContain(isolated);
        }),
      ),
  );

  it.live("reports Compute ownership and removes only after physical release", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree } = yield* cleanupFixture();
        const release = yield* Effect.acquireRelease(
          withComputeWorkspaceReservation(worktree, (release) => Effect.succeed(release)),
          (release) => release,
        );
        const retained = yield* service.runNow;
        expect(retained.entries[0]).toMatchObject({
          outcome: "kept",
          bytes: null,
        });
        expect(retained.bytesFreed).toBe(0);
        expect(yield* fs.exists(worktree)).toBe(true);
        yield* release;
        expect((yield* service.runNow).entries[0]?.outcome).toBe("removed");
        expect(yield* fs.exists(worktree)).toBe(false);
      }),
    ),
  );

  // The sweep reads the snapshot once, and each pre-removal recheck rereads it so archived
  // threads and queued runs still block.
  it.live.each(["an archived thread starts sharing it", "a run is queued on its thread"] as const)(
    "keeps a worktree when %s during size measurement",
    (change) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* pausedMeasurementFixture();
          const cleanup = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(fixture.measuring);
          if (change === "a run is queued on its thread") fixture.setQueuedThreadIds(["thread-1"]);
          else
            fixture.setArchivedThreads([
              shell({
                id: ThreadId.make("thread-archived"),
                branch: "feature",
                worktreePath: fixture.worktree,
                archivedAt: at(0),
              }),
            ]);
          yield* Deferred.succeed(fixture.resume, undefined);
          const report = yield* Fiber.join(cleanup);
          expect(report.entries[0]).toMatchObject({
            outcome: "kept",
            reason: "Thread activity or shared worktree changed since check",
            bytes: null,
          });
          expect(yield* fixture.fs.exists(fixture.worktree)).toBe(true);
        }),
      ),
  );

  // regression: 188c814014d — completions during a sweep chained more sweeps.
  it.effect("does not chain sweeps for unrelated completions that arrive during one", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fixture = yield* cleanupFixture();
      const completions = yield* Queue.unbounded<void>();
      // Two completions arrive during sweeps; a chaining regression fails with extra sweeps.
      let delivered = 0;
      fixture.setOnSnapshotRead(
        Effect.suspend(() =>
          delivered++ < 2
            ? Queue.offer(completions, undefined).pipe(Effect.andThen(Effect.yieldNow))
            : Effect.void,
        ),
      );
      let sweeps = 0;
      yield* fixture.service.reports.pipe(
        Stream.filter((report) => report !== null),
        Stream.runForEach(() =>
          Effect.sync(() => {
            sweeps++;
          }),
        ),
        Effect.forkScoped,
      );
      yield* fixture.activate(Stream.empty, Stream.fromQueue(completions));
      yield* fixture.service.reports.pipe(
        Stream.filter((report) => report !== null),
        Stream.take(1),
        Stream.runDrain,
      );
      yield* fixture.service.drain;
      yield* Effect.yieldNow;
      yield* fixture.service.drain;
      expect(sweeps, "a completion during the sweep chained another").toBe(1);
    }).pipe(Effect.provide(cleanupTestLayer)),
  );
});
