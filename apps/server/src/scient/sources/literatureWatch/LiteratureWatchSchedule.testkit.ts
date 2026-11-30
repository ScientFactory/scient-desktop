// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Tests write real watch files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ensureScientLibrary,
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  changeLiteratureWatch,
  createLiteratureWatch,
} from "@scientfactory/scient-sources/literature-watch-store";
import { ProjectId, ProviderInstanceId, type ScheduledTask } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import { literatureWatchTaskId, type LiteratureWatchRunner } from "./LiteratureWatchSchedule.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const at = "2026-11-26T09:00:00.000Z";

const runner: LiteratureWatchRunner = {
  projectId: ProjectId.make("project-watch"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

/** A state folder whose Library holds one weekly watch with its runner set. */
export async function literatureWatchFixture(roots: Array<string>) {
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-"));
  roots.push(stateDir);
  const libraryRoot = scientLibraryRootFor(stateDir);
  await ensureScientLibrary(libraryRoot);
  const library = scientLibraryLocation(libraryRoot);
  const created = await createLiteratureWatch(
    library,
    {
      title: "Replay",
      request: "Hippocampal replay",
      queries: { arxiv: "abs:replay" },
      everyDays: 7,
    },
    "agent",
    new Date(at),
  );
  await changeLiteratureWatch(library, created.watchId, (watch) => ({ ...watch, runner }));
  return { stateDir, library, watchId: created.watchId };
}

/** The watch's task as Scheduled tasks holds it, with no run thread yet. */
export function literatureWatchTaskForTest(
  watchId: string,
  change: { readonly enabled: boolean; readonly everyDays: number },
): ScheduledTask {
  return {
    id: literatureWatchTaskId(watchId),
    title: "Literature watch: Replay",
    prompt: "Run the literature watch.",
    enabled: change.enabled,
    schedule: { type: "interval", everyMs: change.everyDays * DAY_MS },
    projectId: runner.projectId,
    threadId: null,
    threadMode: "fresh_session",
    workspaceStrategy: { type: "root" },
    modelSelection: runner.modelSelection,
    runtimeMode: runner.runtimeMode,
    interactionMode: runner.interactionMode,
    createdBy: "agent",
    creationSource: "mcp",
    createdAt: at,
    updatedAt: at,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

/** Scheduled tasks kept in memory: list and upsert, as the watch schedule uses them. */
export function scheduledTasksForTest(initial: ReadonlyArray<ScheduledTask>) {
  const tasks = new Map(initial.map((task) => [task.id, task]));
  const layer = Layer.mergeAll(
    Layer.mock(ScheduledTaskService)({
      list: () => Effect.sync(() => ({ tasks: [...tasks.values()] })),
      upsert: (input) =>
        Effect.sync(() => {
          const previous = tasks.get(input.id!);
          const task = {
            ...previous!,
            title: input.title,
            prompt: input.prompt,
            enabled: input.enabled,
            schedule: input.schedule as ScheduledTask["schedule"],
          };
          tasks.set(task.id, task);
          return { task };
        }),
    }),
    Layer.mock(ProjectionStoreV2)({}),
  );
  return { tasks, layer };
}
