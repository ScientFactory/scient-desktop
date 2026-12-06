// @effect-diagnostics nodeBuiltinImport:off -- Project skill cache signatures inspect local filesystem metadata.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { SCIENT_IDENTITY_FILE, SCIENT_TRANSACTION_FILE } from "@scientfactory/project-init";
import {
  loadProjectSkillCatalog,
  MAX_PROJECT_SKILLS,
  MAX_RELEASE_FILES,
  readProjectSkillLock,
  resolveExactSkillRelease,
  SCIENT_SKILLS_LOCK_FILE,
  skillReleaseKey,
  type ProjectSkillCatalog,
  type ProjectSkillLockReadResult,
  type SkillInvocationPolicy,
  type SkillRelease,
} from "@scientfactory/scient-skills";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { AgentSkillCatalogStatus } from "../operations/AgentInvocationContext.ts";
import * as PersonalSkills from "./PersonalSkills.ts";
import * as ScientSkillPolicy from "./ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "./ScientSkillRegistry.ts";
import { resolveEffectiveUserSkillPolicies } from "./ScientSkillEffectivePolicy.ts";

class ProjectSkillReadError extends Schema.TaggedError<ProjectSkillReadError>()(
  "ProjectSkillReadError",
  { projectRoot: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not read the project skills in ${this.projectRoot}.`;
  }
}

/**
 * Every built-in provider has an explicit MCP transport decision. This is
 * deliberately independent of private application awareness: a provider can
 * browse the tools or load a user-selected `$skill` without Scient claiming
 * that spontaneous discovery has been qualified.
 */
export const SCIENT_SKILL_DELIVERY = {
  acpRegistry: "mcp",
  antigravity: "mcp",
  claudeAgent: "mcp",
  codex: "mcp",
  cursor: "mcp",
  droid: "mcp",
  fx: "mcp",
  grok: "mcp",
  kiro: "mcp",
  muse: "mcp",
  opencode: "mcp",
  omp: "mcp",
  pi: "mcp",
  scient: "mcp",
} as const;

/** Unknown future drivers fail closed until their transport is reviewed. */
export const scientSkillDeliveryForProvider = (
  provider: ProviderDriverKind,
): "mcp" | "unsupported" =>
  SCIENT_SKILL_DELIVERY[String(provider) as keyof typeof SCIENT_SKILL_DELIVERY] ?? "unsupported";

export interface ScientSkillSessionDiagnostic {
  readonly code:
    | "activation-scope-mismatch"
    | "invocation-name-conflict"
    | "project-lock-invalid"
    | "project-lock-untrusted"
    | "project-skill-collision"
    | "project-skill-invalid"
    | "provider-unsupported"
    | "release-unavailable";
  readonly message: string;
}

export interface ScientSkillSessionPlan {
  readonly delivery: "mcp" | "none" | "unsupported";
  readonly catalogStatus: Exclude<AgentSkillCatalogStatus, "pending">;
  readonly projectRoot?: string;
  readonly releases: ReadonlyMap<string, SkillRelease>;
  readonly skills: ReadonlyArray<ScientSkillSessionSkill>;
  readonly diagnostics: ReadonlyArray<ScientSkillSessionDiagnostic>;
}

export interface ScientSkillSessionSkill {
  readonly releaseKey: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly origin: string;
  readonly activationScope: "project" | "user";
  readonly invocationPolicy: SkillInvocationPolicy;
}

export interface ScientSkillSessionPlannerShape {
  readonly resolve: (input: {
    readonly provider: ProviderDriverKind;
    readonly providerInstanceId?: ProviderInstanceId;
    readonly projectRoot?: string;
    /** Whether this exact configured adapter can attach the host-issued MCP
     * session. Provider kind alone is insufficient for external runtimes. */
    readonly mcpSessionAvailable?: boolean;
    /** Effective disabled skill names (environment -> project -> thread). */
    readonly disabledSkills?: ReadonlyArray<string>;
    /** Enabled native skill names known for this exact provider instance and workspace. */
    readonly nativeSkillNames?: ReadonlyArray<string>;
    /** Explicitly selected Scient skill names on this turn; exempt from native-name suppression. */
    readonly selectedSkillNames?: ReadonlyArray<string>;
  }) => Effect.Effect<ScientSkillSessionPlan>;
}

/** Default remains inert for tests and non-Scient compositions. */
export class ScientSkillSessionPlanner extends Context.Reference<ScientSkillSessionPlannerShape>(
  "t3/scient/skills/ScientSkillSessionPlanner",
  {
    defaultValue: () => ({
      resolve: () =>
        Effect.succeed({
          delivery: "none",
          catalogStatus: "complete",
          releases: new Map(),
          skills: [],
          diagnostics: [],
        }),
    }),
  },
) {}

const PROJECT_SKILL_CACHE_LIMIT = 64;
const MAX_SIGNATURE_ENTRIES = MAX_PROJECT_SKILLS * (MAX_RELEASE_FILES + 4);

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function formatStatToken(stat: Awaited<ReturnType<typeof NodeFSP.lstat>> | null): string {
  if (stat === null) return "missing";
  const kind = stat.isSymbolicLink() ? "l" : stat.isDirectory() ? "d" : stat.isFile() ? "f" : "o";
  return `${kind}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function safeLstat(filePath: string) {
  try {
    return await NodeFSP.lstat(filePath);
  } catch {
    return null;
  }
}

async function resolveRealRoot(requestedRoot: string): Promise<string | null> {
  try {
    return await NodeFSP.realpath(NodePath.resolve(requestedRoot));
  } catch {
    return null;
  }
}

/** Per-file metadata signature for `.scient/skills.lock.json` and `.scient/project.json`. */
async function projectLockSignature(requestedRoot: string): Promise<string | null> {
  const realRoot = await resolveRealRoot(requestedRoot);
  if (realRoot === null) return null;
  const [scientStat, identityStat, lockStat] = await Promise.all([
    safeLstat(NodePath.join(realRoot, ".scient")),
    safeLstat(NodePath.join(realRoot, SCIENT_IDENTITY_FILE)),
    safeLstat(NodePath.join(realRoot, SCIENT_SKILLS_LOCK_FILE)),
  ]);
  return [
    realRoot,
    formatStatToken(scientStat),
    formatStatToken(identityStat),
    formatStatToken(lockStat),
  ].join("|");
}

/**
 * Per-file metadata signature for `.scient/project.json` and every nested entry under
 * `.scient/skills`. Never relies on directory mtime alone, so both nested `SKILL.md`
 * edits and atomic folder replacements bust the cache.
 */
async function projectCatalogSignature(requestedRoot: string): Promise<string | null> {
  const realRoot = await resolveRealRoot(requestedRoot);
  if (realRoot === null) return null;
  const hash = NodeCrypto.createHash("sha256");
  hash.update(`root:${realRoot}\n`);
  const [scientStat, identityStat, transactionStat, skillsRootStat] = await Promise.all([
    safeLstat(NodePath.join(realRoot, ".scient")),
    safeLstat(NodePath.join(realRoot, SCIENT_IDENTITY_FILE)),
    safeLstat(NodePath.join(realRoot, SCIENT_TRANSACTION_FILE)),
    safeLstat(NodePath.join(realRoot, ".scient", "skills")),
  ]);
  hash.update(`scient:${formatStatToken(scientStat)}\n`);
  hash.update(`identity:${formatStatToken(identityStat)}\n`);
  hash.update(`tx:${formatStatToken(transactionStat)}\n`);
  hash.update(`skills:${formatStatToken(skillsRootStat)}\n`);

  if (skillsRootStat !== null && skillsRootStat.isDirectory() && !skillsRootStat.isSymbolicLink()) {
    let seen = 0;
    const walk = async (directory: string, prefix: string): Promise<boolean> => {
      let entries;
      try {
        entries = await NodeFSP.readdir(directory, { withFileTypes: true });
      } catch {
        return false;
      }
      entries.sort((left, right) => compareStrings(left.name, right.name));
      for (const entry of entries) {
        seen += 1;
        if (seen > MAX_SIGNATURE_ENTRIES) return false;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absolute = NodePath.join(directory, entry.name);
        const stat = await safeLstat(absolute);
        hash.update(`e:${relative}:${formatStatToken(stat)}\n`);
        if (stat !== null && stat.isDirectory() && !stat.isSymbolicLink()) {
          if (!(await walk(absolute, relative))) return false;
        }
      }
      return true;
    };
    const ok = await walk(NodePath.join(realRoot, ".scient", "skills"), "");
    if (!ok) return null;
  }
  return hash.digest("hex");
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

const make = Effect.fn("ScientSkillSessionPlanner.make")(function* () {
  const skillRegistry = yield* ScientSkillRegistry.ScientSkillRegistry;
  const policy = yield* ScientSkillPolicy.ScientSkillPolicy;
  const personalSkills = yield* PersonalSkills.PersonalSkills;
  const projectLockCache = new Map<
    string,
    { readonly signature: string; readonly value: ProjectSkillLockReadResult }
  >();
  const projectCatalogCache = new Map<
    string,
    { readonly signature: string; readonly value: ProjectSkillCatalog }
  >();

  const readCachedProjectLock = async (
    requestedProjectRoot: string,
  ): Promise<ProjectSkillLockReadResult> => {
    const signature = await projectLockSignature(requestedProjectRoot);
    if (signature !== null) {
      const cached = projectLockCache.get(requestedProjectRoot);
      if (cached !== undefined && cached.signature === signature) return cached.value;
    }
    const result = await readProjectSkillLock(requestedProjectRoot);
    if (signature !== null) {
      setBoundedCache(
        projectLockCache,
        requestedProjectRoot,
        { signature, value: result },
        PROJECT_SKILL_CACHE_LIMIT,
      );
    }
    return result;
  };

  const loadCachedProjectCatalog = async (
    requestedProjectRoot: string,
  ): Promise<ProjectSkillCatalog> => {
    const signature = await projectCatalogSignature(requestedProjectRoot);
    if (signature !== null) {
      const cached = projectCatalogCache.get(requestedProjectRoot);
      if (cached !== undefined && cached.signature === signature) return cached.value;
    }
    const result = await loadProjectSkillCatalog(requestedProjectRoot);
    if (signature !== null) {
      setBoundedCache(
        projectCatalogCache,
        requestedProjectRoot,
        { signature, value: result },
        PROJECT_SKILL_CACHE_LIMIT,
      );
    }
    return result;
  };

  const resolveRelease = (
    registry: ScientSkillRegistry.ScientSkillCatalogView,
    reference: Parameters<typeof resolveExactSkillRelease>[1],
    expectedScope: "project" | "user",
    diagnostics: ScientSkillSessionDiagnostic[],
  ): SkillRelease | undefined => {
    const release = resolveExactSkillRelease(registry.catalog, reference);
    if (!release) {
      diagnostics.push({
        code: "release-unavailable",
        message: `Exact skill release '${reference.id}@${reference.version}' is unavailable.`,
      });
      return undefined;
    }
    if (!release.supportedScopes.includes(expectedScope)) {
      diagnostics.push({
        code: "activation-scope-mismatch",
        message: `Skill '${release.id}' cannot be activated at ${expectedScope} scope.`,
      });
      return undefined;
    }
    return release;
  };

  const resolve: ScientSkillSessionPlannerShape["resolve"] = Effect.fn(
    "ScientSkillSessionPlanner.resolve",
  )(function* (input) {
    // Personal skills are folders the user or an agent may have just changed.
    yield* personalSkills.refresh;
    const { snapshot, snapshotIsComplete } = yield* policy.readState;
    const registry = yield* skillRegistry.current;
    const diagnostics: ScientSkillSessionDiagnostic[] = [];
    let projectCatalogReadFailed = false;
    const releases = new Map<
      string,
      {
        readonly release: SkillRelease;
        readonly activationScope: "project" | "user";
        readonly invocationPolicy: SkillInvocationPolicy;
      }
    >();
    for (const effective of resolveEffectiveUserSkillPolicies(registry, snapshot)) {
      if (!effective.active) continue;
      releases.set(skillReleaseKey(effective.release), {
        release: effective.release,
        activationScope: "user",
        invocationPolicy: effective.invocationPolicy,
      });
    }

    let projectRoot: string | undefined;
    if (input.projectRoot) {
      const requestedProjectRoot = input.projectRoot;
      const lock = yield* Effect.tryPromise({
        try: () => readCachedProjectLock(requestedProjectRoot),
        catch: (cause) => new ProjectSkillReadError({ projectRoot: requestedProjectRoot, cause }),
      }).pipe(
        Effect.orElseSucceed(() => ({
          status: "invalid" as const,
          rootPath: requestedProjectRoot,
          message: "Project skill lock could not be read.",
        })),
      );
      projectRoot = lock.rootPath;
      if (lock.status === "invalid") {
        diagnostics.push({ code: "project-lock-invalid", message: lock.message });
      } else if (lock.status === "valid") {
        const trusted = snapshot.trustedProjects.some(
          (receipt) =>
            receipt.projectId === lock.projectId &&
            receipt.rootPath === lock.rootPath &&
            receipt.lockDigest === lock.lockDigest,
        );
        if (!trusted) {
          diagnostics.push({
            code: "project-lock-untrusted",
            message: "Project skill activation is withheld until this exact lock is trusted.",
          });
        } else {
          for (const reference of lock.lock.skills) {
            const release = resolveRelease(registry, reference, "project", diagnostics);
            if (release) {
              const key = skillReleaseKey(release);
              if (!releases.has(key)) {
                releases.set(key, {
                  release,
                  activationScope: "project",
                  invocationPolicy: release.defaultInvocationPolicy,
                });
              }
            }
          }
        }
      }

      const projectCatalog: ProjectSkillCatalog = yield* Effect.tryPromise({
        try: () => loadCachedProjectCatalog(requestedProjectRoot),
        catch: (cause) => new ProjectSkillReadError({ projectRoot: requestedProjectRoot, cause }),
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            projectCatalogReadFailed = true;
            return {
              rootPath: requestedProjectRoot,
              releases: [],
              diagnostics: [
                {
                  code: "invalid-project" as const,
                  path: ".scient/skills",
                  message: "Project skills could not be inspected.",
                },
              ],
            } satisfies ProjectSkillCatalog;
          }),
        ),
      );
      projectRoot = projectCatalog.rootPath;
      for (const diagnostic of projectCatalog.diagnostics) {
        // Ordinary T3 projects are valid workspaces but have no Scient identity
        // and therefore no project-skill namespace. That expected state is
        // silent during turns; management surfaces may still explain it.
        if (diagnostic.code === "not-initialized-project") continue;
        diagnostics.push({
          code: "project-skill-invalid",
          message: `${diagnostic.path}: ${diagnostic.message}`,
        });
      }
      if (projectCatalog.projectId) {
        const preferences = new Map(
          snapshot.projectSkills
            .filter((preference) => preference.projectId === projectCatalog.projectId)
            .map((preference) => [preference.name, preference] as const),
        );
        const reservedNames = new Set(
          registry.catalog.releases.map((release) => release.name.toLowerCase()),
        );
        for (const release of projectCatalog.releases) {
          if (reservedNames.has(release.name.toLowerCase())) {
            diagnostics.push({
              code: "project-skill-collision",
              message: `Project skill '${release.name}' conflicts with a Scient-managed skill and was withheld. Rename the project skill.`,
            });
            continue;
          }
          const preference = preferences.get(release.name);
          if (preference?.active === false) continue;
          releases.set(skillReleaseKey(release), {
            release,
            activationScope: "project",
            invocationPolicy: preference?.invocationPolicy ?? "automatic",
          });
        }
      }
    }

    const catalogStatus = (): Exclude<AgentSkillCatalogStatus, "pending"> =>
      !snapshotIsComplete ||
      registry.catalog.diagnostics.length > 0 ||
      projectCatalogReadFailed ||
      diagnostics.some(
        ({ code }) => code !== "project-lock-untrusted" && code !== "provider-unsupported",
      )
        ? "incomplete"
        : "complete";

    if (releases.size === 0) {
      return {
        delivery: "none" as const,
        catalogStatus: catalogStatus(),
        ...(projectRoot ? { projectRoot } : {}),
        releases: new Map<string, SkillRelease>(),
        skills: [],
        diagnostics,
      };
    }
    if (
      input.mcpSessionAvailable === false ||
      scientSkillDeliveryForProvider(input.provider) === "unsupported"
    ) {
      diagnostics.push({
        code: "provider-unsupported",
        message: `Scient skills are not deliverable to this '${input.provider}' provider session.`,
      });
      return {
        delivery: "unsupported" as const,
        catalogStatus: "incomplete" as const,
        ...(projectRoot ? { projectRoot } : {}),
        releases: new Map<string, SkillRelease>(),
        skills: [],
        diagnostics,
      };
    }
    const disabledSkills = input.disabledSkills ?? [];
    const occupiedNativeNames = new Set(
      (input.nativeSkillNames ?? []).map((name) => name.trim().toLowerCase()),
    );
    const selectedNames = new Set(
      (input.selectedSkillNames ?? []).map((name) => name.trim().toLowerCase()),
    );
    const candidates = [...releases.entries()]
      .map(([releaseKey, activation]) => ({
        releaseKey,
        id: activation.release.id,
        name: activation.release.name,
        description: activation.release.description,
        origin: activation.release.origin,
        activationScope: activation.activationScope,
        invocationPolicy: activation.invocationPolicy,
      }))
      .filter((skill) => {
        if (isSkillDisabled(disabledSkills, skill.name)) return false;
        const normalized = skill.name.trim().toLowerCase();
        return selectedNames.has(normalized) || !occupiedNativeNames.has(normalized);
      })
      .sort(
        (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
      );
    const nameCounts = new Map<string, number>();
    for (const skill of candidates) {
      nameCounts.set(skill.name, (nameCounts.get(skill.name) ?? 0) + 1);
    }
    const conflictingNames = [...nameCounts.entries()]
      .filter(([, count]) => count > 1)
      .map(([name]) => name)
      .sort();
    for (const name of conflictingNames) {
      diagnostics.push({
        code: "invocation-name-conflict",
        message: `Skill name '${name}' identifies more than one active release and was withheld.`,
      });
    }
    const skills = candidates.filter((skill) => nameCounts.get(skill.name) === 1);
    if (skills.length === 0) {
      return {
        delivery: "none" as const,
        catalogStatus: catalogStatus(),
        ...(projectRoot ? { projectRoot } : {}),
        releases: new Map<string, SkillRelease>(),
        skills: [],
        diagnostics,
      };
    }
    return {
      delivery: "mcp" as const,
      catalogStatus: catalogStatus(),
      ...(projectRoot ? { projectRoot } : {}),
      releases: new Map(
        skills.map((skill) => [skill.releaseKey, releases.get(skill.releaseKey)!.release]),
      ),
      skills,
      diagnostics,
    };
  });

  return ScientSkillSessionPlanner.of({ resolve });
});

export const layer = Layer.effect(ScientSkillSessionPlanner, make());
