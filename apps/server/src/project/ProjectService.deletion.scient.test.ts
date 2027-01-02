import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  EnvironmentId,
  RunId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlRepositoryError } from "@t3tools/contracts/sourceControl";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSettingsOverrideSweep from "../provider/ProjectSettingsOverrideSweep.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { layer as ProjectHandlersLive } from "../mcp/toolkits/project/handlers.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as FileSystem from "effect/FileSystem";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import { writeConversationFork } from "../orchestration-v2/scient-fork/ConversationForkRecords.ts";

const layerEventPersistence = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
);
const layerServices = Layer.mergeAll(
  LegacyV1ThreadImporter.layer.pipe(Layer.provideMerge(layerEventPersistence)),
  ProjectionReplay.layer.pipe(Layer.provide(layerEventPersistence)),
  ProjectStore.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  ThreadCommandExecutor.layer,
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ discard: () => Effect.void }),
  Layer.succeed(WorkspacePaths.WorkspacePaths, {
    normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
      Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
  }),
).pipe(
  Layer.provideMerge(
    ProjectEnrichmentService.layer.pipe(
      Layer.provide(
        Layer.merge(
          Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
            resolve: () => Effect.succeed(null),
          }),
          Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
            invalidate: () => Effect.void,
            resolvePath: () => Effect.succeed(null),
          }),
        ),
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
);
const layerDatabase = SqlitePersistence.layerMemory.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "project-deletion-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

const seedProject = Effect.fn("ProjectDeletionTest.seedProject")(function* (projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at
    ) VALUES (
      ${projectId}, 'Deletion test', ${`/work/${projectId}`}, NULL,
      '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
    )
  `;
});

function nativeThreadCreated(projectId: ProjectId, threadId: ThreadId) {
  const createdAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const payload: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: threadId,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  return {
    id: EventId.make(`created:${threadId}`),
    type: "thread.created" as const,
    threadId,
    providerInstanceId,
    occurredAt: createdAt,
    payload,
  };
}

// A merged null reset keeps title instructions for released clients, so the sweep removes the entry.
it.effect("the startup sweep removes a missing project's title instructions with its entry", () =>
  Effect.gen(function* () {
    const live = ProjectId.make("project:sweep-live");
    const missing = ProjectId.make("project:sweep-missing");
    yield* seedProject(live);
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({
        projectSettingsOverrides: {
          [live]: { threadTitleInstructions: "" },
          [missing]: {
            defaultAutoPull: true,
            threadTitleInstructions: "Use ticket ids",
            providerInstances: { [ProviderInstanceId.make("codex_work")]: { enabled: true } },
          },
        },
      });
      yield* ProjectSettingsOverrideSweep.sweep;
      assert.deepEqual((yield* settings.getSettings).projectSettingsOverrides, {
        [live]: { threadTitleInstructions: "" },
      });
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);

// Deleting a project stops its clone and releases shared files only once the deletion commits.
it.effect("shared V2 deletion stops a real pending clone only after deletion commits", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporaryRoot = yield* fs.makeTempDirectoryScoped({ prefix: "scient-delete-clone-" });
    const destination = `${temporaryRoot}/partial-checkout`;
    yield* fs.makeDirectory(destination);
    const projectId = ProjectId.make("project:real-clone-delete");
    const threadId = ThreadId.make("thread:real-clone-delete");
    const started = yield* Deferred.make<void>();
    let interrupted = false;
    const repository = Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      prepareClone: (input) =>
        Effect.succeed({
          destinationPath: input.destinationPath,
          remoteUrl: input.remoteUrl ?? "",
          cloneUrl: input.remoteUrl ?? "",
          repository: null,
        }),
      cloneRepository: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            }),
          ),
        ),
      discardClone: (root) =>
        fs.remove(root, { recursive: true, force: true }).pipe(
          Effect.mapError(
            (cause) =>
              new SourceControlRepositoryError({
                operation: "discard-clone",
                provider: SourceControlProviderKind.make("github"),
                detail: "Fixture checkout cleanup failed.",
                cause,
              }),
          ),
        ),
    });
    yield* Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const service = yield* ProjectService.make;
      const sink = yield* EventSink.EventSinkV2;
      yield* tracker.start(
        {
          projectId,
          title: "Clone",
          createdAt: "2026-10-04T00:00:00.000Z",
          remoteUrl: "https://fixture.invalid/repository.git",
          destinationPath: destination,
        },
        {
          createProject: (input) =>
            service
              .create({ ...input, commandId: CommandId.make("real-clone-project-create") })
              .pipe(
                Effect.asVoid,
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({
                      message: "Fixture project creation failed.",
                      cause,
                    }),
                ),
              ),
          onCloned: () => Effect.void,
        },
      );
      yield* Deferred.await(started);
      yield* sink.write({ events: [nativeThreadCreated(projectId, threadId)] });
      yield* service
        .delete({ projectId, commandId: CommandId.make("clone-delete-rejected"), force: false })
        .pipe(Effect.flip);
      assert.isFalse(interrupted);
      assert.isTrue(yield* fs.exists(destination));
      assert.isNotNull(yield* tracker.get(projectId));
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const shell = yield* projection.getThreadShell(threadId);
      if (shell === null) return assert.fail("Expected the actual native caller shell.");
      // The live caller credential is controlled; deletion, clone ownership,
      // filesystem cleanup and SQL receipts all use their production services.
      const dependencies = Layer.mergeAll(
        Layer.succeed(ProjectService.ProjectService, service),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed({ ...shell, activeRunId: RunId.make("controlled-live-caller") }),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: temporaryRoot,
          isScratchProject: () => Effect.succeed(false),
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("clone-delete-environment"),
          thread: {
            threadId,
            providerSessionId: "clone-delete-session",
            providerInstanceId: shell.providerInstanceId,
          },
          client: undefined,
          requestNamespace: "clone-delete",
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
        NodeCrypto.layer,
      );
      const toolkit = yield* ProjectToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(ProjectHandlersLive).pipe(Layer.provide(dependencies)),
        ),
      );
      const result = yield* toolkit
        .handle("scient_project_delete", { projectId, force: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      assert.isTrue(result.length > 0);
      assert.isTrue(interrupted);
      assert.isFalse(yield* fs.exists(destination));
      assert.isNull(yield* tracker.get(projectId));
      assert.isNotNull((yield* projection.getThreadProjection(threadId)).thread.deletedAt);
    }).pipe(
      Effect.provide(
        Layer.merge(layerServices, ProjectCloneTracker.layer.pipe(Layer.provide(repository))),
      ),
    );
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each(
  (["publication", "checkout-cleanup"] as const).map((cancellationPoint) => ({
    caseTitle: `accepted deletion retires its clone after caller cancellation during ${cancellationPoint}`,
    cancellationPoint,
  })),
)("$caseTitle", ({ cancellationPoint }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporaryRoot = yield* fs.makeTempDirectoryScoped({
      prefix: "scient-delete-cancel-",
    });
    const destination = `${temporaryRoot}/partial-checkout`;
    yield* fs.makeDirectory(destination);
    const projectId = ProjectId.make(`project:cancel-clone:${cancellationPoint}`);
    const commandId = CommandId.make(`delete:cancel-clone:${cancellationPoint}`);
    const cloneStarted = yield* Deferred.make<void>();
    const barrierReached = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let cloneInterrupted = false;
    const waitForCallerCancellation = Deferred.succeed(barrierReached, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    );
    const repository = Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      prepareClone: (input) =>
        Effect.succeed({
          destinationPath: input.destinationPath,
          remoteUrl: input.remoteUrl ?? "",
          cloneUrl: input.remoteUrl ?? "",
          repository: null,
        }),
      cloneRepository: () =>
        Deferred.succeed(cloneStarted, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              cloneInterrupted = true;
            }),
          ),
        ),
      discardClone: (root) =>
        Effect.gen(function* () {
          if (cancellationPoint === "checkout-cleanup") yield* waitForCallerCancellation;
          yield* fs.remove(root, { recursive: true, force: true });
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SourceControlRepositoryError({
                operation: "discard-clone",
                provider: SourceControlProviderKind.make("github"),
                detail: "Fixture checkout cleanup failed.",
                cause,
              }),
          ),
        ),
    });
    yield* Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const events = yield* EventStore.EventStoreV2;
      const gatedEvents = EventStore.EventStoreV2.of({
        ...events,
        publishCommitted: (stored) =>
          Effect.gen(function* () {
            if (
              cancellationPoint === "publication" &&
              stored.some(
                (event) =>
                  "aggregateKind" in event &&
                  event.type === "project.deleted" &&
                  event.aggregateId === projectId,
              )
            )
              yield* waitForCallerCancellation;
            yield* events.publishCommitted(stored);
          }),
      });
      const gatedSink = EventSink.layer.pipe(
        Layer.provide(Layer.succeed(EventStore.EventStoreV2, gatedEvents)),
      );
      // The sink's batch worker lives as long as its layer, so build it in the test's scope.
      const sinkContext = yield* Layer.build(Layer.fresh(gatedSink));
      const service = yield* ProjectService.make.pipe(Effect.provide(sinkContext));
      yield* tracker.start(
        {
          projectId,
          title: "Cancellation fixture",
          createdAt: "2026-10-04T00:00:00.000Z",
          remoteUrl: "https://fixture.invalid/repository.git",
          destinationPath: destination,
        },
        {
          createProject: (input) =>
            service.create({ ...input, commandId: CommandId.make(`create:${projectId}`) }).pipe(
              Effect.asVoid,
              Effect.mapError(
                (cause) =>
                  new OrchestrationDispatchCommandError({
                    message: "Fixture project creation failed.",
                    cause,
                  }),
              ),
            ),
          onCloned: () => Effect.void,
        },
      );
      yield* Deferred.await(cloneStarted);
      const deleting = yield* service.delete({ projectId, commandId }).pipe(Effect.forkScoped);
      yield* Deferred.await(barrierReached);
      const sql = yield* SqlClient.SqlClient;
      const [project] = yield* sql<{ readonly deleted_at: string | null }>`
          SELECT deleted_at FROM projection_projects WHERE project_id = ${projectId}`;
      assert.isDefined(project);
      assert.isNotNull(project?.deleted_at);
      const [receipt] = yield* sql<{ readonly status: string }>`
          SELECT status FROM orchestration_command_receipts WHERE command_id = ${commandId}`;
      assert.equal(receipt?.status, "accepted");
      assert.isTrue(yield* fs.exists(destination));
      assert.isNotNull(yield* tracker.get(projectId));
      // Signal cancellation synchronously while accepted publication/cleanup
      // is held. Releasing the causal barrier must still retire the clone.
      deleting.interruptUnsafe();
      yield* Deferred.succeed(release, undefined);
      const exit = yield* Fiber.await(deleting);
      assert.isTrue(Exit.hasInterrupts(exit));
      assert.isTrue(cloneInterrupted);
      assert.isFalse(yield* fs.exists(destination));
      assert.isNull(yield* tracker.get(projectId));
    }).pipe(
      Effect.provide(
        Layer.merge(layerServices, ProjectCloneTracker.layer.pipe(Layer.provide(repository))),
      ),
    );
  }).pipe(Effect.provide(layerDatabase)),
);

it.effect("force-deleting a project releases a fork lineage's shared files after commit", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("project:fork-deletion");
    const sourceId = ThreadId.make("thread:fork-deletion-source");
    const forkId = ThreadId.make("thread:fork-deletion-fork");
    const commandId = CommandId.make("command:fork-project-delete");
    yield* seedProject(projectId);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const service = yield* ProjectService.make;
      const source = nativeThreadCreated(projectId, sourceId);
      const fork = nativeThreadCreated(projectId, forkId);
      yield* eventSink.write({
        events: [
          source,
          {
            ...fork,
            payload: {
              ...fork.payload,
              lineage: {
                parentThreadId: sourceId,
                relationshipToParent: "fork",
                rootThreadId: sourceId,
              },
            },
          },
        ],
      });
      yield* writeConversationFork(sql, forkId, {
        commandId: CommandId.make("command:fork"),
        sourceThreadId: sourceId,
        workspaceMode: "local",
        status: "ready",
        cwd: `/work/${projectId}`,
        checkpointRef: null,
        checkpointOid: null,
        attachmentCopies: [],
        error: null,
      });
      yield* service.delete({ commandId, projectId, force: true });
      const release = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_effect_outbox
        WHERE effect_type = 'scient.release-thread-files'
        ORDER BY thread_id
      `;
      assert.deepEqual(
        release.map((row) => row.thread_id),
        [forkId, sourceId],
      );
    }).pipe(Effect.provide(layerServices));
  }).pipe(Effect.provide(layerDatabase)),
);
