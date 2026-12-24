import type { EnvironmentId, ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import type {
  ServerSettings,
  ServerSettingsError,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { catalogWithOccupiedSection } from "@t3tools/shared/threadSectionCatalog";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/** The environment that a section records once an agent files a thread in it. */
export const SectionFiling = Context.Reference<
  { readonly environmentId: EnvironmentId } | undefined
>("scient/threadSections/SectionFiling", { defaultValue: () => undefined });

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

/** Only a filing that committed restarts its section's empty-section count. */
const recordFiling = Effect.fn("ThreadSections.recordFiling")(function* (
  sectionId: ThreadSectionId | null,
  { read, write }: { readonly read: ReadCatalog; readonly write: WriteCatalog },
) {
  const filing = yield* SectionFiling;
  if (filing === undefined || sectionId === null) return;
  const { threadSections, threadSectionsGeneralIndex } = yield* read;
  const catalog = catalogWithOccupiedSection(threadSections, sectionId, filing.environmentId);
  if (catalog !== null)
    yield* write({
      threadSections: catalog,
      threadSectionsExpected: { threadSections, threadSectionsGeneralIndex },
    });
});

/**
 * Holds the gate through a filing's commit, so its section cannot be deleted first. Run this
 * inside the thread's lock: waiting for that lock while holding the gate would stall every
 * section operation. Forks and unarchives need no gate: a thread whose section is gone keeps its
 * ID and shows under General.
 */
export const withFilingCatalog = <A, E, R>(
  command: OrchestrationV2ServerCommand,
  withCatalog: WithThreadSectionCatalog,
  commit: Effect.Effect<A, E, R>,
) =>
  command.type === "thread.section.set" && command.sectionId !== null
    ? withCatalog(({ read, write }) =>
        commit.pipe(
          Effect.provideService(FilingCatalog, read),
          Effect.tap(() =>
            recordFiling(command.sectionId, { read, write }).pipe(Effect.ignore({ log: true })),
          ),
        ),
      )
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
