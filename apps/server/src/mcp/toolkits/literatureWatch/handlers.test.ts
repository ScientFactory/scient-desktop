// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Temporary Library fixtures for MCP watch handler tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { initializeScientProject } from "@scientfactory/project-init";
import { literatureWatchScheduledTaskId } from "@scientfactory/scient-sources";
import {
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import { changeLiteratureWatchHeader } from "@scientfactory/scient-sources/literature-watch-store";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../../config.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  workspaceResolverForTest,
  workspaceScopeForTest,
} from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";
import { SourceIdentifierBatchLookup } from "../../../scient/sources/SourceIdentifierAdd.ts";
import { ScientSourcesBackend } from "../../../scient/sources/SourcesBackend.ts";
import { ScientLiteratureWatchToolkitHandlersLive } from "./handlers.ts";
import { ScientLiteratureWatchToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-watch-mcp-test");
const projectId = ProjectId.make("project-watch-mcp-test");
const threadId = ThreadId.make("thread-watch-mcp-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const decodeManaged = Schema.decodeUnknownSync(
  ScientLiteratureWatchToolkit.tools.scient_watch_manage.successSchema,
);
const decodeWatches = Schema.decodeUnknownSync(
  ScientLiteratureWatchToolkit.tools.scient_watches.successSchema,
);

function makeToolkitLayer(options: {
  readonly root: string;
  readonly stateDir: string;
  readonly scheduledTaskId: string | null;
  readonly tasks?: Map<string, ScheduledTask>;
}) {
  const tasks = options.tasks ?? new Map<string, ScheduledTask>();
  const scheduler = Layer.mock(ScheduledTaskService)({
    list: () => Effect.succeed({ tasks: [...tasks.values()] }),
    upsert: (input: ScheduledTaskUpsertInput) => {
      const id = (input.id ?? `task-${tasks.size + 1}`) as ScheduledTaskId;
      const task = {
        id,
        title: input.title,
        prompt: input.prompt,
        enabled: input.enabled ?? true,
        schedule: input.schedule,
        projectId: input.projectId,
        threadId: null,
        threadMode: input.threadMode ?? "fresh_session",
        workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        createdBy: input.createdBy ?? "agent",
        creationSource: input.creationSource ?? "mcp",
        createdAt: "2026-12-02T12:00:00.000Z",
        updatedAt: "2026-12-02T12:00:00.000Z",
        nextRunAt: "2026-12-09T12:00:00.000Z",
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        lastRunThreadId: null,
      } as unknown as ScheduledTask;
      tasks.set(id, task);
      return Effect.succeed({ task });
    },
    delete: ({ id }) => {
      tasks.delete(id);
      return Effect.succeed({ id });
    },
    runNow: ({ id }) => Effect.succeed({ task: tasks.get(id)! } as never),
  });

  const projections = Layer.mock(ProjectionStoreV2)({
    getRunningTurnContext: () =>
      Effect.succeed({
        run: { id: "run-msg-1" } as never,
      } as never),
    getRunMessage: () =>
      Effect.succeed({
        scheduledTaskId: options.scheduledTaskId,
      } as never),
    getThreadShell: () =>
      Effect.succeed({
        projectId,
        modelSelection: {
          provider: "codex" as const,
          instanceId: providerInstanceId,
          model: "gpt-5.4",
        },
        runtimeMode: "approval-required" as const,
        interactionMode: "default" as const,
        archivedAt: null,
      } as never),
  });

  const scope = workspaceScopeForTest("binding-watch-mcp-test", options.root);
  const invocation = Layer.succeed(AgentInvocationContext.AgentInvocationContext, {
    environmentId,
    threadId,
    providerSessionId: "session-watch-mcp-test",
    providerInstanceId,
    capabilities: new Set(["sources:read", "sources:write"] as const),
    issuedAt: 1_796_212_800_000,
  });

  const resolver = Layer.succeed(
    WorkspaceBindingResolver,
    workspaceResolverForTest(new Map([[options.root, { projectId, scope }]])),
  );
  const backend = Layer.succeed(ScientSourcesBackend, "library");
  const config = Layer.succeed(ServerConfig, { stateDir: options.stateDir } as never);
  const lookup = Layer.succeed(SourceIdentifierBatchLookup, async () => []);

  const deps = Layer.mergeAll(
    scheduler,
    projections,
    invocation,
    resolver,
    backend,
    config,
    lookup,
  );
  return ScientLiteratureWatchToolkitHandlersLive.pipe(
    Layer.provide(deps),
    Layer.provideMerge(deps),
  );
}

describe("ScientLiteratureWatchToolkit handlers", () => {
  it.effect(
    "blocks scient_watch_manage inside scheduled watch rounds while allowing user-requested management",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-mcp-")),
        );
        const projectDir = NodePath.join(dir, "project");
        const stateDir = NodePath.join(dir, "state");
        return yield* Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(projectDir, { recursive: true });
            await NodeFSP.mkdir(stateDir, { recursive: true });
            await initializeScientProject({ root: projectDir });
          });

          const scheduledLayer = makeToolkitLayer({
            root: projectDir,
            stateDir,
            scheduledTaskId: literatureWatchScheduledTaskId("watch-123"),
          });

          const blockedError = yield* Effect.gen(function* () {
            const toolkit = yield* ScientLiteratureWatchToolkit;
            return yield* Effect.flip(
              toolkit
                .handle("scient_watch_manage", {
                  change: {
                    action: "create",
                    title: "Unauthorized",
                    request: "Should fail",
                    queries: { pubmed: "test[tiab]" },
                    everyDays: 7,
                  },
                })
                .pipe(Stream.unwrap, Stream.runCollect),
            );
          }).pipe(Effect.provide(scheduledLayer));
          expect(blockedError.message).toMatch(/Scheduled watch rounds publish recommendations/);

          const userLayer = makeToolkitLayer({
            root: projectDir,
            stateDir,
            scheduledTaskId: null,
          });

          const lifecycle = yield* Effect.gen(function* () {
            const toolkit = yield* ScientLiteratureWatchToolkit;
            const run = <A, E, R>(effect: Effect.Effect<Stream.Stream<A, E, R>, E, R>) =>
              effect.pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.map((chunks) => chunks.at(-1)!),
              );
            const created = yield* run(
              toolkit.handle("scient_watch_manage", {
                change: {
                  action: "create",
                  title: "Grid cells",
                  request: "Entorhinal grid cell papers",
                  queries: { pubmed: '"grid cell*"[tiab]' },
                  everyDays: 7,
                  runNow: false,
                },
              }),
            );
            const createdResult = created.result as {
              readonly watchId?: string;
              readonly created?: boolean;
            };
            const listed = yield* run(toolkit.handle("scient_watches", {}));
            const detail = yield* run(
              toolkit.handle("scient_watches", {
                watchId: createdResult.watchId!,
              }),
            );
            const detailResult = detail.result as {
              readonly watch?: { readonly title: string; readonly settingsVersion: string };
            };
            const updated = yield* run(
              toolkit.handle("scient_watch_manage", {
                watchId: createdResult.watchId!,
                change: {
                  action: "update",
                  ifMatch: detailResult.watch!.settingsVersion,
                  patch: { everyDays: 14 },
                },
              }),
            );
            yield* run(
              toolkit.handle("scient_watch_manage", {
                watchId: createdResult.watchId!,
                change: { action: "delete", confirmDelete: true },
              }),
            );
            const afterDelete = yield* run(toolkit.handle("scient_watches", {}));
            return {
              created: createdResult,
              listed: listed.result as { readonly watches?: ReadonlyArray<unknown> },
              detail: detailResult,
              updated: updated.result as { readonly settingsVersion?: string },
              afterDelete: afterDelete.result as { readonly watches?: ReadonlyArray<unknown> },
            };
          }).pipe(Effect.provide(userLayer));

          expect(lifecycle.created.created).toBe(true);
          expect(lifecycle.listed.watches).toHaveLength(1);
          expect(lifecycle.detail.watch?.title).toBe("Grid cells");
          expect(lifecycle.updated.settingsVersion).toBeDefined();
          expect(lifecycle.afterDelete.watches).toHaveLength(0);
        }).pipe(
          Effect.ensuring(Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }))),
        );
      }),
  );

  it.effect("leaves a watch paused in Scheduled tasks paused when chat edits it", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-mcp-")),
      );
      const stateDir = NodePath.join(dir, "state");
      yield* Effect.promise(() => NodeFSP.mkdir(stateDir));
      const tasks = new Map<string, ScheduledTask>();
      return yield* Effect.gen(function* () {
        const toolkit = yield* ScientLiteratureWatchToolkit;
        const result = <A, E, R>(effect: Effect.Effect<Stream.Stream<A, E, R>, E, R>) =>
          effect.pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((chunks) => chunks.at(-1)!),
          );
        const created = yield* result(
          toolkit.handle("scient_watch_manage", {
            change: {
              action: "create",
              title: "Grid cells",
              request: "Entorhinal grid cell papers",
              queries: { pubmed: '"grid cell*"[tiab]' },
              everyDays: 7,
              runNow: false,
            },
          }),
        );
        const watchId = decodeManaged(created.result).watchId!;
        const taskId = literatureWatchScheduledTaskId(watchId);
        // The person turns the watch off in Scheduled tasks.
        tasks.set(taskId, { ...tasks.get(taskId)!, enabled: false });
        const detail = yield* result(toolkit.handle("scient_watches", { watchId }));
        const { settingsVersion } = decodeWatches(detail.result).watch!;

        yield* result(
          toolkit.handle("scient_watch_manage", {
            watchId,
            change: {
              action: "update",
              ifMatch: settingsVersion,
              patch: { title: "Grid cells in bats" },
            },
          }),
        );
        expect(tasks.get(taskId)).toMatchObject({
          title: "Literature watch: Grid cells in bats",
          enabled: false,
        });

        // Legacy watches without a task must recover using the caller, even without a project registry.
        tasks.delete(taskId);
        yield* Effect.promise(() =>
          changeLiteratureWatchHeader(
            scientLibraryLocation(scientLibraryRootFor(stateDir)),
            watchId,
            ({ runner: _runner, ...watch }) => ({ ...watch, paused: true as const }),
          ),
        );
        yield* result(
          toolkit.handle("scient_watch_manage", { watchId, change: { action: "resume" } }),
        );
        expect(tasks.get(taskId)).toMatchObject({
          projectId,
          enabled: true,
          runtimeMode: "approval-required",
          modelSelection: { instanceId: providerInstanceId },
        });
      }).pipe(
        Effect.provide(makeToolkitLayer({ root: dir, stateDir, scheduledTaskId: null, tasks })),
        Effect.ensuring(Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }))),
      );
    }),
  );
});
