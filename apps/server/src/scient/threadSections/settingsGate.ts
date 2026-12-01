import type {
  OrchestrationV2ServerCommand,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/** Recheck an agent's project fence inside the native command lock. */
export const SectionFilingProject = Context.Reference<ProjectId | undefined>(
  "scient/threadSections/SectionFilingProject",
  { defaultValue: () => undefined },
);

type CatalogPatch = Pick<
  ServerSettingsPatch,
  "threadSections" | "threadSectionsGeneralIndex" | "threadSectionsExpected"
>;

/** `deleted` replaces the Undo history in the same write, unless the edit is stale. */
export type WriteCatalog<Patch = CatalogPatch> = (
  patch: Patch,
  deleted?: ServerSettings["threadSectionsDeleted"],
) => Effect.Effect<ServerSettings, ServerSettingsError>;

type ReadCatalog = Effect.Effect<
  Pick<ServerSettings, "threadSections" | "threadSectionsGeneralIndex" | "threadSectionsDeleted">,
  ServerSettingsError
>;

/** The catalog a filing checks its target against, read under the gate it holds. */
export const FilingCatalog = Context.Reference<ReadCatalog>("scient/threadSections/FilingCatalog", {
  defaultValue: () => Effect.die("A section filing dispatched without its catalog."),
});

export type WithThreadSectionCatalog = <A, E, R>(
  use: (access: {
    readonly read: ReadCatalog;
    readonly write: WriteCatalog;
  }) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>;

/**
 * Holds the gate through a filing's commit, so its section cannot be deleted first. Run this
 * inside the thread's lock: waiting for that lock while holding the gate would stall every
 * section operation. Forks and unarchives need no gate: a deletion either sees the thread and
 * refuses, or the result matches a deletion that ran first.
 */
export const withFilingCatalog = <A, E, R>(
  command: OrchestrationV2ServerCommand,
  withCatalog: WithThreadSectionCatalog,
  commit: Effect.Effect<A, E, R>,
) =>
  command.type === "thread.section.set" && command.sectionId !== null
    ? withCatalog(({ read }) => commit.pipe(Effect.provideService(FilingCatalog, read)))
    : commit;

/** Serializes explicit filing with catalog writes without holding the general settings write lock. */
export const makeThreadSectionSettingsGate = Effect.fn("ThreadSections.settingsGate")(function* () {
  const gate = yield* Semaphore.make(1);
  return {
    write<A, E, R>(patch: ServerSettingsPatch, run: Effect.Effect<A, E, R>) {
      return patch.threadSections !== undefined || patch.threadSectionsGeneralIndex !== undefined
        ? gate.withPermit(run)
        : run;
    },
    withCatalog(
      read: Effect.Effect<ServerSettings, ServerSettingsError>,
      write: WriteCatalog,
    ): WithThreadSectionCatalog {
      return (use) => gate.withPermit(Effect.suspend(() => use({ read, write })));
    },
  };
});
