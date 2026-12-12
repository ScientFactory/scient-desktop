import {
  type LiteratureWatchHeader,
  literatureWatchOfScheduledTask,
  literatureWatchScheduledTaskId,
} from "@scientfactory/scient-sources";
import {
  clampManagedRuntimeMode,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  type ScheduledTask,
  ScheduledTaskId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  type ScientLibraryLocation,
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  changeLiteratureWatchHeader,
  listLiteratureWatches,
  readLiteratureWatchHeader,
} from "@scientfactory/scient-sources/literature-watch-store";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ProviderRegistry } from "../../../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../../serverActivation.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { ScientSourcesBackend } from "../SourcesBackend.ts";

/** The thread settings a watch's scheduled runs use. */
export const LiteratureWatchRunner = Schema.Struct({
  projectId: ProjectId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
export type LiteratureWatchRunner = typeof LiteratureWatchRunner.Type;
const decodeRunner = Schema.decodeUnknownOption(LiteratureWatchRunner);
const decodeModelSelection = Schema.decodeUnknownSync(ModelSelection);

const DAY_MS = 24 * 60 * 60 * 1000;

export const withLiteratureWatchScheduleMutation = Semaphore.makeUnsafe(1).withPermits(1);

export const literatureWatchTaskId = (watchId: string) =>
  ScheduledTaskId.make(literatureWatchScheduledTaskId(watchId));

function literatureWatchPrompt(watch: Pick<LiteratureWatchHeader, "watchId" | "title">): string {
  return `Run the literature watch "${watch.title}" (${watch.watchId}) with the literature-watch skill: scient_watch_run, screen every title, read abstracts for candidates, then scient_watch_publish.`;
}

/**
 * Resolves a default runner when a watch is created directly from the Library UI (not from a chat):
 * uses the active project for `root` (or the sole active project) and its default model (or the first
 * ready provider's first enabled model).
 */
export const resolveDefaultWatchRunner = Effect.fn("LiteratureWatch.resolveDefaultRunner")(
  function* (root: string) {
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
    if (Option.isNone(projectStoreOpt)) return null;
    const projectStore = projectStoreOpt.value;
    const matched = yield* projectStore
      .findActiveByWorkspaceRoot(root)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    let project = Option.getOrUndefined(matched);
    if (!project) {
      const active = (yield* projectStore.list().pipe(Effect.orElseSucceed(() => []))).filter(
        (row) => row.deletedAt === null && row.archivedAt === null,
      );
      if (active.length !== 1) return null;
      project = active[0]!;
    }
    let selection = project.defaultModelSelection;
    if (!selection) {
      const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry);
      const providers = Option.isSome(providerRegistryOpt)
        ? yield* providerRegistryOpt.value.getProviders.pipe(Effect.orElseSucceed(() => []))
        : [];
      for (const provider of providers) {
        if (!provider.enabled || provider.status !== "ready") continue;
        const model = provider.models[0];
        if (model) {
          selection = decodeModelSelection({
            provider: provider.driver,
            instanceId: provider.instanceId,
            model: model.slug,
          });
          break;
        }
      }
    }
    if (!selection) return null;
    const settings = yield* Effect.serviceOption(ServerSettingsService);
    if (Option.isNone(settings)) return null;
    const current = yield* settings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!current) return null;
    const { defaultRuntimeMode } = resolveProjectSettings(
      current,
      project.projectId,
      project,
    ).settings;
    const runtimeMode = clampManagedRuntimeMode(settings.value.managedPolicy, defaultRuntimeMode);
    if (!runtimeMode) return null;
    return {
      projectId: project.projectId,
      modelSelection: selection,
      runtimeMode,
      interactionMode: "default" as const,
    } satisfies LiteratureWatchRunner;
  },
);

export const syncLiteratureWatchSchedule = Effect.fn("LiteratureWatch.syncSchedule")(function* (
  watch: LiteratureWatchHeader,
  paused?: boolean,
) {
  const runner = decodeRunner(watch.runner);
  if (Option.isNone(runner)) return null;
  const tasks = yield* ScheduledTaskService;
  const id = literatureWatchTaskId(watch.watchId);
  const existing = (yield* tasks.list()).tasks.find((task) => task.id === id);
  const bound = existing?.threadId ?? null;
  const shell =
    bound === null
      ? null
      : yield* (yield* ProjectionStoreV2)
          .getThreadShell(bound)
          .pipe(Effect.orElseSucceed(() => null));
  const unbindThread = bound !== null && (shell === null || shell.archivedAt !== null);
  const { task } = yield* tasks.upsert({
    id,
    ...(unbindThread ? { unbindThread: true } : {}),
    title: `Literature watch: ${watch.title}`.slice(0, 200),
    prompt: literatureWatchPrompt(watch),
    enabled: paused === undefined ? (existing?.enabled ?? watch.paused !== true) : !paused,
    schedule: { type: "interval", everyMs: watch.everyDays * DAY_MS },
    projectId: runner.value.projectId,
    threadMode: "fresh_session",
    workspaceStrategy: { type: "root" },
    modelSelection: runner.value.modelSelection,
    runtimeMode: runner.value.runtimeMode,
    interactionMode: runner.value.interactionMode,
    createdBy: "agent",
    creationSource: "mcp",
  });
  return task;
});

const needsRestore = Effect.fn("LiteratureWatch.needsRestore")(function* (
  watch: Pick<LiteratureWatchHeader, "watchId" | "title" | "everyDays">,
  task: Pick<ScheduledTask, "threadId" | "schedule" | "title" | "prompt"> | undefined,
) {
  if (!task || task.schedule.type !== "interval") return true;
  if (task.schedule.everyMs !== watch.everyDays * DAY_MS) return true;
  if (
    task.title !== `Literature watch: ${watch.title}`.slice(0, 200) ||
    task.prompt !== literatureWatchPrompt(watch)
  )
    return true;
  if (task.threadId === null) return false;
  const shell = yield* (yield* ProjectionStoreV2)
    .getThreadShell(task.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  return shell === null || shell.archivedAt !== null;
});

export const ensureLiteratureWatchSchedule = Effect.fn("LiteratureWatch.ensureSchedule")(function* (
  watch: LiteratureWatchHeader,
) {
  const { tasks } = yield* (yield* ScheduledTaskService).list();
  const task = tasks.find((entry) => entry.id === literatureWatchTaskId(watch.watchId));
  if (yield* needsRestore(watch, task)) yield* syncLiteratureWatchSchedule(watch);
});

const watchExists = (library: ScientLibraryLocation, watchId: string) =>
  Effect.promise(() =>
    readLiteratureWatchHeader(library, watchId).then(
      () => true,
      () => false,
    ),
  );

const restoreLiteratureWatchSchedules = Effect.fn("LiteratureWatch.restoreSchedules")(function* (
  library: ScientLibraryLocation,
) {
  const listed = yield* Effect.promise(() => listLiteratureWatches(library).catch(() => null));
  if (!listed) return;
  const scheduler = yield* ScheduledTaskService;
  const { tasks } = yield* scheduler.list();
  const owned = new Set(listed.watches.map((watch) => literatureWatchTaskId(watch.watchId)));
  if (listed.issues.length === 0) {
    for (const task of tasks) {
      const watchId = literatureWatchOfScheduledTask(task.id);
      if (watchId === null || owned.has(task.id)) continue;
      if (yield* watchExists(library, watchId)) continue;
      yield* scheduler.delete({ id: task.id }).pipe(Effect.ignore);
    }
  }
  for (const { watchId } of listed.watches) {
    const task = tasks.find((entry) => entry.id === literatureWatchTaskId(watchId));
    const current = yield* Effect.promise(() =>
      readLiteratureWatchHeader(library, watchId).catch(() => null),
    );
    if (!current) continue;
    if (task && task.enabled === (current.paused === true)) {
      const paused = !task.enabled;
      yield* Effect.promise(() =>
        changeLiteratureWatchHeader(library, watchId, (watch) => {
          const { paused: _paused, ...rest } = watch;
          return paused ? { ...rest, paused: true as const } : rest;
        }),
      ).pipe(Effect.ignore);
    }
    if (yield* needsRestore(current, task)) yield* syncLiteratureWatchSchedule(current);
  }
}, withLiteratureWatchScheduleMutation);

/**
 * Combines explicit `watch.lastRun` state with live thread execution status from `ScheduledTaskService`.
 */
export const literatureWatchRunStatus = Effect.fn("LiteratureWatch.runStatus")(function* (
  watch: LiteratureWatchHeader,
  task: ScheduledTask | undefined,
) {
  const paused = task ? !task.enabled : watch.paused === true;
  const nextRunAt = task && task.enabled ? (task.nextRunAt ?? undefined) : undefined;
  if (!task) {
    const unfinished = watch.lastRun?.status === "failed";
    return { running: false, unfinished, paused, nextRunAt };
  }
  const shell =
    task.threadId === null
      ? null
      : yield* (yield* ProjectionStoreV2)
          .getThreadShell(task.threadId)
          .pipe(Effect.orElseSucceed(() => null));
  const running = (shell?.activeRunId ?? null) !== null;
  const published = watch.briefingIndex[0]?.publishedAt;
  const taskUnfinished =
    !running && Boolean(task.lastRunAt) && (!published || published < task.lastRunAt!);
  const unfinished =
    !running &&
    (watch.lastRun?.status === "failed" || watch.lastRun?.status === "running" || taskUnfinished);
  return { running, unfinished, paused, nextRunAt };
});

export const literatureWatchSchedulePassLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* ScientSourcesBackend) !== "library") return;
    const config = yield* ServerConfig;
    const library = scientLibraryLocation(scientLibraryRootFor(config.stateDir));
    const pass = restoreLiteratureWatchSchedules(library).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Literature watch schedules were not restored.", { cause }),
      ),
    );
    yield* forkParked(
      Effect.sleep("1 minute").pipe(
        Effect.andThen(pass.pipe(Effect.repeat(Schedule.spaced("6 hours")))),
      ),
    );
  }),
);

export const runLiteratureWatchNow = Effect.fn("LiteratureWatch.runNow")(function* (
  watchId: string,
) {
  const tasks = yield* ScheduledTaskService;
  const { threadId } = yield* tasks.runNow({ id: literatureWatchTaskId(watchId) });
  return threadId !== null;
});

export const deleteLiteratureWatchSchedule = Effect.fn("LiteratureWatch.deleteSchedule")(function* (
  watchId: string,
) {
  const tasks = yield* ScheduledTaskService;
  yield* tasks.delete({ id: literatureWatchTaskId(watchId) });
});
