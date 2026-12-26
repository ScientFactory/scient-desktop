import {
  catalogByReleaseKey,
  compareStrings,
  createSkillCatalog,
  skillOriginKey,
  type SkillCatalog,
  type SkillRelease,
} from "@scientfactory/scient-skills";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DocumentLabRuntime from "../documents/DocumentLabRuntime.ts";

import {
  BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES,
  BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID,
  BUILT_IN_SKILL_RELEASES,
} from "./BuiltInSkillReleases.ts";

const EMPTY_CATALOG: SkillCatalog = Object.freeze({
  releases: Object.freeze([]),
  diagnostics: Object.freeze([]),
});

/** One consistent catalog for a single management or turn-planning operation. */
export interface ScientSkillCatalogView {
  readonly catalog: SkillCatalog;
  readonly resolveReleaseKey: (releaseKey: string) => SkillRelease | undefined;
  readonly defaultActive: (release: SkillRelease) => boolean;
}

/** Immutable releases contributed by one enabled add-on (a Scient plugin bundle). */
export interface AddonSkillContribution {
  readonly addonId: string;
  readonly addonVersion: string;
  readonly releases: ReadonlyArray<SkillRelease>;
  /**
   * The person added this add-on as a plugin package, so its skills start on like a personal
   * skill's. Legacy `scient.plugin.json` bundles keep their skills off until turned on.
   */
  readonly activeByDefault?: boolean;
  /**
   * Lowercase names of releases that another skill already had when this add-on brought them, with
   * when that was. Any other skill of that name comes first; among these, the earliest.
   */
  readonly yields?: Readonly<Record<string, string>>;
}

export interface AddonSkillRejection {
  readonly addonId: string;
  readonly skillId: string;
  readonly message: string;
  /** Set when a skill in use has its name: this one is used once that one is gone. */
  readonly nameTaken?: { readonly name: string; readonly origin: string };
}

/** A personal skill withheld because its name is already taken. */
export interface PersonalSkillRejection {
  readonly name: string;
  readonly message: string;
}

export interface ScientSkillRegistryShape {
  /** The current reviewed catalog. Add-on releases may change between reads. */
  readonly current: Effect.Effect<ScientSkillCatalogView>;
  /**
   * Replace every add-on release. A release must carry its add-on's exact
   * origin and cannot reuse a skill id or name already registered by Scient or
   * by another add-on; such releases are withheld and reported.
   */
  readonly replaceAddonReleases: (
    contributions: ReadonlyArray<AddonSkillContribution>,
  ) => Effect.Effect<ReadonlyArray<AddonSkillRejection>>;
  /** Add-on skills withheld now; this changes when personal skills come or go, too. */
  readonly addonRejections: Effect.Effect<ReadonlyArray<AddonSkillRejection>>;
  /**
   * Replace every personal skill (origin `personal`). Scient and add-on skills keep their
   * names: a personal skill with a taken name is withheld and reported.
   */
  readonly replacePersonalReleases: (
    releases: ReadonlyArray<SkillRelease>,
  ) => Effect.Effect<ReadonlyArray<PersonalSkillRejection>>;
  /** Personal skills withheld now; this changes when plugins come or go, too. */
  readonly personalRejections: Effect.Effect<ReadonlyArray<PersonalSkillRejection>>;
}

const makeView = (
  catalog: SkillCatalog,
  defaultActiveById: ReadonlyMap<string, boolean>,
  activeAddonOrigins: ReadonlySet<string> = new Set(),
): ScientSkillCatalogView => {
  const byReleaseKey = catalogByReleaseKey(catalog);
  return {
    catalog,
    resolveReleaseKey: (releaseKey) => byReleaseKey.get(releaseKey),
    // Shipping defaults are Scient-owned; a legacy add-on bundle is never active by default. A
    // personal skill or a plugin package's skill was added on purpose, so it starts on.
    defaultActive: (release) =>
      release.origin === "scient"
        ? (defaultActiveById.get(release.id) ?? false)
        : release.origin === "personal" || activeAddonOrigins.has(release.origin),
  };
};

const makeRegistry = (
  base: SkillCatalog,
  defaultActiveById: ReadonlyMap<string, boolean> = new Map(),
): ScientSkillRegistryShape => {
  let view = makeView(base, defaultActiveById);
  let addonContributions: ReadonlyArray<AddonSkillContribution> = [];
  let addonRejections: ReadonlyArray<AddonSkillRejection> = [];
  let activeAddonOrigins: ReadonlySet<string> = new Set();
  // Every personal skill on disk; which are published depends on the current add-ons.
  let personalCandidates: ReadonlyArray<SkillRelease> = [];
  let personalRejections: ReadonlyArray<PersonalSkillRejection> = [];
  const acceptPersonal = (taken: ReadonlyArray<SkillRelease>) => {
    const rejections: PersonalSkillRejection[] = [];
    const takenNames = new Set(taken.map((release) => release.name.toLowerCase()));
    const accepted: SkillRelease[] = [];
    for (const release of personalCandidates) {
      if (release.origin !== "personal") {
        rejections.push({ name: release.name, message: "This is not a personal skill." });
        continue;
      }
      if (takenNames.has(release.name.toLowerCase())) {
        rejections.push({
          name: release.name,
          message: `A skill built into Scient or a plugin is already named '${release.name}'. Rename this one to use it.`,
        });
        continue;
      }
      takenNames.add(release.name.toLowerCase());
      accepted.push(release);
    }
    personalRejections = rejections;
    return accepted;
  };
  /** Add-on skills beside `taken`: those that keep their name, or those that yield it. */
  const acceptAddons = (
    taken: ReadonlyArray<SkillRelease>,
    yielding: boolean,
    rejections: AddonSkillRejection[],
  ) => {
    const byId = new Set(taken.map((release) => release.id));
    const byName = new Map(taken.map((release) => [release.name.toLowerCase(), release]));
    const accepted: Array<{ readonly source: string; readonly release: SkillRelease }> = [];
    const offered = addonContributions.flatMap((contribution) => {
      const origin = skillOriginKey({
        kind: "addon",
        addonId: contribution.addonId,
        addonVersion: contribution.addonVersion,
      });
      return contribution.releases.flatMap((release) => {
        const name = release.name.toLowerCase();
        // An own entry only: a skill may be named `constructor`.
        const since =
          contribution.yields && Object.hasOwn(contribution.yields, name)
            ? contribution.yields[name]
            : undefined;
        return (since !== undefined) === yielding
          ? [{ addonId: contribution.addonId, origin, release, since: since ?? "" }]
          : [];
      });
    });
    for (const { addonId, origin, release } of offered.sort(
      (left, right) =>
        compareStrings(left.since, right.since) || compareStrings(left.addonId, right.addonId),
    )) {
      const reject = (message: string, holder?: SkillRelease) =>
        rejections.push({
          addonId,
          skillId: release.id,
          message,
          ...(holder === undefined
            ? {}
            : { nameTaken: { name: release.name, origin: holder.origin } }),
        });
      if (release.origin !== origin) {
        reject(`Skill '${release.id}' does not carry origin '${origin}'.`);
        continue;
      }
      if (byId.has(release.id)) {
        reject(`Skill id '${release.id}' is already registered.`);
        continue;
      }
      const holder = byName.get(release.name.toLowerCase());
      if (holder !== undefined) {
        reject(`Skill name '${release.name}' is already registered.`, holder);
        continue;
      }
      byId.add(release.id);
      byName.set(release.name.toLowerCase(), release);
      accepted.push({ source: `${origin}/${release.id}`, release });
    }
    return createSkillCatalog(accepted).releases;
  };
  const publish = () => {
    const rejections: AddonSkillRejection[] = [];
    const kept = [...base.releases, ...acceptAddons(base.releases, false, rejections)];
    const named = [...kept, ...acceptPersonal(kept)];
    const releases = [...named, ...acceptAddons(named, true, rejections)].sort(
      (left, right) =>
        compareStrings(left.id, right.id) ||
        compareStrings(right.version, left.version) ||
        compareStrings(left.digest, right.digest),
    );
    addonRejections = rejections;
    view = makeView(
      Object.freeze({ releases: Object.freeze(releases), diagnostics: base.diagnostics }),
      defaultActiveById,
      activeAddonOrigins,
    );
  };

  const replaceAddonReleases: ScientSkillRegistryShape["replaceAddonReleases"] = (contributions) =>
    Effect.sync(() => {
      addonContributions = contributions;
      activeAddonOrigins = new Set(
        contributions
          .filter((contribution) => contribution.activeByDefault === true)
          .map((contribution) =>
            skillOriginKey({
              kind: "addon",
              addonId: contribution.addonId,
              addonVersion: contribution.addonVersion,
            }),
          ),
      );
      publish();
      return addonRejections;
    });

  const replacePersonalReleases: ScientSkillRegistryShape["replacePersonalReleases"] = (releases) =>
    Effect.sync(() => {
      personalCandidates = releases;
      publish();
      return personalRejections;
    });

  return {
    current: Effect.sync(() => view),
    replaceAddonReleases,
    replacePersonalReleases,
    addonRejections: Effect.sync(() => addonRejections),
    personalRejections: Effect.sync(() => personalRejections),
  };
};

/** Empty by default so the generic server remains dormant without Scient releases. */
export class ScientSkillRegistry extends Context.Reference<ScientSkillRegistryShape>(
  "t3/scient/skills/ScientSkillRegistry",
  { defaultValue: () => makeRegistry(EMPTY_CATALOG) },
) {}

export const layerFromCatalog = (
  catalog: SkillCatalog,
  defaultActiveById?: ReadonlyMap<string, boolean>,
) => Layer.sync(ScientSkillRegistry, () => makeRegistry(catalog, defaultActiveById));

const buildRegistry = Effect.fn("ScientSkillRegistry.build")(function* (documentLab: boolean) {
  const releases = documentLab
    ? [...BUILT_IN_SKILL_RELEASES, ...BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES]
    : BUILT_IN_SKILL_RELEASES;
  const defaults = new Map(BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID);
  if (documentLab) {
    for (const release of BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES) {
      defaults.set(release.id, true);
    }
  }

  const catalog = createSkillCatalog(
    releases.map((release) => ({
      source: `built-in:${release.id}@${release.version}`,
      release,
    })),
  );
  yield* Effect.forEach(
    catalog.diagnostics,
    (diagnostic) => Effect.logWarning("Scient skill release was quarantined", { diagnostic }),
    { discard: true },
  );
  return makeRegistry(catalog, defaults);
});

export const layer = Layer.effect(ScientSkillRegistry, buildRegistry(false));

export const layerForEnvironment = Layer.effect(
  ScientSkillRegistry,
  DocumentLabRuntime.DocumentLabRuntime.use((runtime) =>
    runtime.status.pipe(Effect.flatMap((status) => buildRegistry(status.status === "ready"))),
  ),
).pipe(Layer.provide(DocumentLabRuntime.layer));
