import type {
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

export type WithThreadSectionCatalog = <A, E, R>(
  use: (access: {
    readonly read: Effect.Effect<
      Pick<ServerSettings, "threadSections" | "threadSectionsGeneralIndex">,
      ServerSettingsError
    >;
    readonly write: (patch: CatalogPatch) => Effect.Effect<ServerSettings, ServerSettingsError>;
  }) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>;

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
      write: (patch: CatalogPatch) => Effect.Effect<ServerSettings, ServerSettingsError>,
    ): WithThreadSectionCatalog {
      return (use) => gate.withPermit(Effect.suspend(() => use({ read, write })));
    },
  };
});
