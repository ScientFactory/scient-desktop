import {
  loadProjectSkillCatalog,
  skillReleaseKey,
  toSkillReleaseRef,
  type SkillInvocationPolicy,
  type SkillRelease,
} from "@scientfactory/scient-skills";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  ScientSkillManagementError,
  type ScientSkillDocument,
  type ScientSkillInventory,
} from "@t3tools/contracts/scientSkills";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PersonalSkills from "./PersonalSkills.ts";
import * as ScientSkillPolicy from "./ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "./ScientSkillRegistry.ts";
import { resolveEffectiveUserSkillPolicies } from "./ScientSkillEffectivePolicy.ts";
import { SCIENT_SKILL_DELIVERY } from "./ScientSkillSession.ts";

export interface ScientSkillManagementShape {
  /** Skills the user added or an agent saved for them. */
  readonly personal: PersonalSkills.PersonalSkillsShape;
  readonly list: (
    projectRoot?: string,
  ) => Effect.Effect<ScientSkillInventory, ScientSkillManagementError>;
  readonly readDocument: (
    releaseKey: string,
    projectRoot?: string,
  ) => Effect.Effect<ScientSkillDocument, ScientSkillManagementError>;
  readonly setUserActivation: (input: {
    readonly releaseKey: string;
    readonly active: boolean;
    readonly invocationPolicy: SkillInvocationPolicy;
  }) => Effect.Effect<ScientSkillInventory, ScientSkillManagementError>;
  readonly setProjectPreference: (input: {
    readonly projectRoot: string;
    readonly name: string;
    readonly active: boolean;
    readonly invocationPolicy: SkillInvocationPolicy;
  }) => Effect.Effect<ScientSkillInventory, ScientSkillManagementError>;
}

const emptyManagement: ScientSkillManagementShape = {
  personal: PersonalSkills.PersonalSkills.defaultValue(),
  list: () => Effect.succeed({ skills: [], diagnostics: [], supportedProviders: [] }),
  readDocument: () =>
    Effect.fail(
      new ScientSkillManagementError({
        operation: "readDocument",
        message: "Scient skill management is unavailable in this server composition.",
      }),
    ),
  setUserActivation: () =>
    Effect.fail(
      new ScientSkillManagementError({
        operation: "setUserActivation",
        message: "Scient skill management is unavailable in this server composition.",
      }),
    ),
  setProjectPreference: () =>
    Effect.fail(
      new ScientSkillManagementError({
        operation: "setProjectPreference",
        message: "Scient skill management is unavailable in this server composition.",
      }),
    ),
};

/** Inert by default so generic server/test compositions do not acquire product state. */
export class ScientSkillManagement extends Context.Reference<ScientSkillManagementShape>(
  "t3/scient/skills/ScientSkillManagement",
  { defaultValue: () => emptyManagement },
) {}

const supportedProviders = Object.entries(SCIENT_SKILL_DELIVERY)
  .filter(([, delivery]) => delivery === "mcp")
  .map(([provider]) => ProviderDriverKind.make(provider));

const compareReleasesForPresentation = (left: SkillRelease, right: SkillRelease): number =>
  left.displayOrder - right.displayOrder || left.id.localeCompare(right.id);

const make = Effect.fn("ScientSkillManagement.make")(function* () {
  const skillRegistry = yield* ScientSkillRegistry.ScientSkillRegistry;
  const policy = yield* ScientSkillPolicy.ScientSkillPolicy;
  const personalSkills = yield* PersonalSkills.PersonalSkills;

  const listUserSkills = Effect.gen(function* () {
    // Reads the personal skills folder first, so edits made in Finder show up.
    const personal = yield* personalSkills.details;
    const snapshot = yield* policy.snapshot;
    const registry = yield* skillRegistry.current;
    const effectiveByReleaseKey = new Map(
      resolveEffectiveUserSkillPolicies(registry, snapshot).map(
        (effective) => [skillReleaseKey(effective.release), effective] as const,
      ),
    );
    return {
      skills: [...registry.catalog.releases].sort(compareReleasesForPresentation).map((release) => {
        const effective = effectiveByReleaseKey.get(skillReleaseKey(release));
        return {
          releaseKey: skillReleaseKey(release),
          id: release.id,
          version: release.version,
          name: release.name,
          description: release.description,
          category: release.category,
          categoryDescription: release.categoryDescription,
          origin: release.origin,
          scope: "user" as const,
          supportedScopes: [...release.supportedScopes],
          defaultInvocationPolicy: release.defaultInvocationPolicy,
          defaultActive: effective?.defaultActive ?? false,
          active: effective?.active ?? false,
          invocationPolicy: effective?.invocationPolicy ?? release.defaultInvocationPolicy,
          ...(release.origin === "personal" && personal.byName.has(release.name)
            ? { personal: personal.byName.get(release.name)! }
            : {}),
        };
      }),
      diagnostics: [...personal.diagnostics],
      supportedProviders,
    } satisfies ScientSkillInventory;
  });

  const inspectProject = Effect.fn("ScientSkillManagement.inspectProject")(function* (
    projectRoot: string,
  ) {
    const catalog = yield* Effect.tryPromise({
      try: () => loadProjectSkillCatalog(projectRoot),
      catch: () =>
        new ScientSkillManagementError({
          operation: "list",
          message: "Project skills could not be inspected.",
        }),
    });
    const snapshot = yield* policy.snapshot;
    const registry = yield* skillRegistry.current;
    const reservedNames = new Set(
      registry.catalog.releases.map((release) => release.name.toLowerCase()),
    );
    const preferences = new Map(
      catalog.projectId
        ? snapshot.projectSkills
            .filter((preference) => preference.projectId === catalog.projectId)
            .map((preference) => [preference.name, preference] as const)
        : [],
    );
    const collisions = catalog.releases.filter((release) =>
      reservedNames.has(release.name.toLowerCase()),
    );
    return {
      catalog,
      skills: catalog.releases
        .filter((release) => !reservedNames.has(release.name.toLowerCase()))
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((release) => {
          const preference = preferences.get(release.name);
          return {
            releaseKey: skillReleaseKey(release),
            id: release.id,
            version: release.version,
            name: release.name,
            description: release.description,
            category: release.category,
            categoryDescription: release.categoryDescription,
            origin: release.origin,
            scope: "project" as const,
            path: `.scient/skills/${release.name}/SKILL.md`,
            supportedScopes: [...release.supportedScopes],
            defaultInvocationPolicy: "automatic" as const,
            defaultActive: true,
            active: preference?.active ?? true,
            invocationPolicy: preference?.invocationPolicy ?? "automatic",
          };
        }),
      diagnostics: [
        ...catalog.diagnostics,
        ...collisions.map((release) => ({
          code: "project-skill-collision",
          path: `.scient/skills/${release.name}`,
          message: `Project skill '${release.name}' conflicts with a Scient-managed skill. Rename it to make it available.`,
        })),
      ],
    };
  });

  const list: ScientSkillManagementShape["list"] = Effect.fn("ScientSkillManagement.list")(
    function* (projectRoot) {
      const personal = yield* listUserSkills;
      if (!projectRoot) return personal;
      const project = yield* inspectProject(projectRoot);
      return {
        skills: [...personal.skills, ...project.skills],
        diagnostics: [...personal.diagnostics, ...project.diagnostics],
        supportedProviders,
      } satisfies ScientSkillInventory;
    },
  );

  const readDocument: ScientSkillManagementShape["readDocument"] = Effect.fn(
    "ScientSkillManagement.readDocument",
  )(function* (releaseKey, projectRoot) {
    let release = (yield* skillRegistry.current).resolveReleaseKey(releaseKey);
    if (!release && projectRoot) {
      const project = yield* inspectProject(projectRoot);
      if (project.skills.some((skill) => skill.releaseKey === releaseKey)) {
        release = project.catalog.releases.find(
          (candidate) => skillReleaseKey(candidate) === releaseKey,
        );
      }
    }
    if (!release) {
      return yield* new ScientSkillManagementError({
        operation: "readDocument",
        message: "That exact managed skill release is not available.",
      });
    }
    return {
      releaseKey: skillReleaseKey(release),
      name: release.name,
      description: release.description,
      instructions: release.instructions,
    } satisfies ScientSkillDocument;
  });

  const setUserActivation: ScientSkillManagementShape["setUserActivation"] = Effect.fn(
    "ScientSkillManagement.setUserActivation",
  )(function* (input) {
    const release = (yield* skillRegistry.current).resolveReleaseKey(input.releaseKey);
    if (!release) {
      return yield* new ScientSkillManagementError({
        operation: "setUserActivation",
        message: "That exact skill release is not available.",
      });
    }
    if (!release.supportedScopes.includes("user")) {
      return yield* new ScientSkillManagementError({
        operation: "setUserActivation",
        message: "This skill cannot be made available at personal scope.",
      });
    }
    yield* policy
      .setUserSkillActivation(toSkillReleaseRef(release), input.active, input.invocationPolicy)
      .pipe(
        Effect.mapError(
          (error) =>
            new ScientSkillManagementError({
              operation: "setUserActivation",
              message: error.message,
            }),
        ),
      );
    return yield* list();
  });

  const setProjectPreference: ScientSkillManagementShape["setProjectPreference"] = Effect.fn(
    "ScientSkillManagement.setProjectPreference",
  )(function* (input) {
    const project = yield* inspectProject(input.projectRoot);
    if (!project.catalog.projectId) {
      return yield* new ScientSkillManagementError({
        operation: "setProjectPreference",
        message: "This folder is not an initialized Scient project.",
      });
    }
    if (!project.skills.some((skill) => skill.name === input.name)) {
      return yield* new ScientSkillManagementError({
        operation: "setProjectPreference",
        message: "That project skill is unavailable or invalid.",
      });
    }
    yield* policy
      .setProjectSkillPreference(
        project.catalog.projectId,
        input.name,
        input.active,
        input.invocationPolicy,
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new ScientSkillManagementError({
              operation: "setProjectPreference",
              message: error.message,
            }),
        ),
      );
    return yield* list(input.projectRoot);
  });

  return ScientSkillManagement.of({
    personal: personalSkills,
    list,
    readDocument,
    setProjectPreference,
    setUserActivation,
  });
});

export const layer = Layer.effect(ScientSkillManagement, make());
