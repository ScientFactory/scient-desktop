// oxlint-disable effecttsgo/node-builtin-import -- This service owns its app-private policy file.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  readProjectSkillLock,
  type SkillInvocationPolicy,
  type SkillReleaseRef,
  isSkillName,
} from "@scientfactory/scient-skills";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { pluginPackageOf, preferenceKey } from "./ScientSkillEffectivePolicy.ts";
import * as ServerConfig from "../../config.ts";

/** The reader refuses a larger file, so no write may produce one. */
const MAX_POLICY_BYTES = 1024 * 1024;
const SkillReleaseRefSchema = Schema.Struct({
  /** `plugin.<plugin name>.<skill name>` is the longest: two names of up to 64 characters. */
  id: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  version: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  digest: Schema.String.pipe(Schema.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u))),
  origin: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});
const ProjectTrustReceiptSchema = Schema.Struct({
  projectId: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  rootPath: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
  lockDigest: Schema.String.pipe(Schema.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u))),
});
const UserSkillActivationSchema = Schema.Struct({
  release: SkillReleaseRefSchema,
  active: Schema.Boolean,
  invocationPolicy: Schema.Literals(["automatic", "explicit"]),
});
const ProjectSkillPreferenceSchema = Schema.Struct({
  projectId: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: Schema.Trimmed.check(
    Schema.makeFilter((name: string) => isSkillName(name) || "This is not a skill name."),
  ),
  active: Schema.Boolean,
  invocationPolicy: Schema.Literals(["automatic", "explicit"]),
});
const LegacyUserSkillActivationSchema = Schema.Struct({
  release: SkillReleaseRefSchema,
  invocationPolicy: Schema.Literals(["automatic", "explicit"]),
});
const PersistedPolicyV1Schema = Schema.Struct({
  formatVersion: Schema.Literal(1),
  userSkills: Schema.Array(SkillReleaseRefSchema).pipe(Schema.check(Schema.isMaxLength(500))),
  trustedProjects: Schema.Array(ProjectTrustReceiptSchema).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
});
const PersistedPolicyV2Schema = Schema.Struct({
  formatVersion: Schema.Literal(2),
  userSkills: Schema.Array(LegacyUserSkillActivationSchema).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
  trustedProjects: Schema.Array(ProjectTrustReceiptSchema).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
});
const PersistedPolicyV3Schema = Schema.Struct({
  formatVersion: Schema.Literal(3),
  userSkills: Schema.Array(UserSkillActivationSchema).pipe(Schema.check(Schema.isMaxLength(500))),
  trustedProjects: Schema.Array(ProjectTrustReceiptSchema).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
});
const PersistedPolicyV4Schema = Schema.Struct({
  formatVersion: Schema.Literal(4),
  userSkills: Schema.Array(UserSkillActivationSchema).pipe(Schema.check(Schema.isMaxLength(500))),
  projectSkills: Schema.Array(ProjectSkillPreferenceSchema).pipe(
    Schema.check(Schema.isMaxLength(5_000)),
  ),
  trustedProjects: Schema.Array(ProjectTrustReceiptSchema).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
  /**
   * For each Agent Plugins package with choices above, by name: the installation they were made
   * for. Choices are found by the plugin's name, which another plugin can have.
   */
  pluginOwners: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Choices made for an installation that is not there now, each with its `owner`. */
  parkedPluginSkills: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...UserSkillActivationSchema.fields,
        owner: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
const PersistedPolicySchema = Schema.Union([
  PersistedPolicyV1Schema,
  PersistedPolicyV2Schema,
  PersistedPolicyV3Schema,
  PersistedPolicyV4Schema,
]);
const PersistedPolicyJson = Schema.fromJsonString(PersistedPolicySchema);
const decodePersistedPolicy = Schema.decodeUnknownExit(PersistedPolicyJson);
const PersistedPolicyV4Json = Schema.fromJsonString(PersistedPolicyV4Schema);
const encodePersistedPolicy = Schema.encodeEffect(PersistedPolicyV4Json);

export interface ProjectSkillTrustReceipt {
  readonly projectId: string;
  readonly rootPath: string;
  readonly lockDigest: string;
}

export interface UserSkillActivation {
  readonly release: SkillReleaseRef;
  /** Explicit user preference; false must remain persisted. */
  readonly active: boolean;
  readonly invocationPolicy: SkillInvocationPolicy;
}

export interface ProjectSkillPreference {
  readonly projectId: string;
  readonly name: string;
  /** Project skills default active; every explicit choice remains persisted. */
  readonly active: boolean;
  readonly invocationPolicy: SkillInvocationPolicy;
}

export interface ScientSkillPolicySnapshot {
  readonly userSkills: ReadonlyArray<UserSkillActivation>;
  readonly projectSkills: ReadonlyArray<ProjectSkillPreference>;
  readonly trustedProjects: ReadonlyArray<ProjectSkillTrustReceipt>;
}

export interface ScientSkillPolicyState {
  readonly snapshot: ScientSkillPolicySnapshot;
  readonly snapshotIsComplete: boolean;
}

export class ScientSkillPolicyError extends Schema.TaggedError<ScientSkillPolicyError>()(
  "ScientSkillPolicyError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

interface PluginInstallationOwner {
  readonly owner: string;
  /** Choices that name no owner, from before owners were noted, are this one's. */
  readonly adopts: boolean;
}

export interface ScientSkillPolicyShape {
  /** Atomically reads the snapshot and its completeness for turn planning. */
  readonly readState: Effect.Effect<ScientSkillPolicyState>;
  readonly snapshot: Effect.Effect<ScientSkillPolicySnapshot>;
  /** False when persisted preferences could not be read and the safe empty fallback was used. */
  readonly snapshotIsComplete: Effect.Effect<boolean>;
  readonly setUserSkillActivation: (
    release: SkillReleaseRef,
    active: boolean,
    invocationPolicy: SkillInvocationPolicy,
  ) => Effect.Effect<void, ScientSkillPolicyError>;
  /** The installation each Agent Plugins package's saved choices were made for, by plugin name. */
  readonly pluginOwners: Effect.Effect<ReadonlyMap<string, string>>;
  /**
   * Uses only the plugin skill choices made for the installation that has the plugin's name now.
   * Those of a removed one wait for it, and nobody else's stay. At once in memory: a failure means
   * that the file is still as it was, and the next call, also after a restart, comes to the same
   * answer.
   */
  readonly settlePluginChoices: (input: {
    /** By plugin name. */
    readonly installed: ReadonlyMap<string, PluginInstallationOwner>;
    /** Those that may return. */
    readonly uninstalled: ReadonlyArray<PluginInstallationOwner & { readonly plugin: string }>;
    /** These are all the installations there are, so choices of any other are nobody's. */
    readonly complete: boolean;
  }) => Effect.Effect<void, ScientSkillPolicyError>;
  readonly setProjectSkillPreference: (
    projectId: string,
    name: string,
    active: boolean,
    invocationPolicy: SkillInvocationPolicy,
  ) => Effect.Effect<void, ScientSkillPolicyError>;
  readonly trustProjectLock: (
    projectRoot: string,
  ) => Effect.Effect<ProjectSkillTrustReceipt, ScientSkillPolicyError>;
  readonly revokeProjectTrust: (projectRoot: string) => Effect.Effect<void, ScientSkillPolicyError>;
}

type PluginOwners = ReadonlyMap<string, string>;
type ParkedSkillChoice = UserSkillActivation & { readonly owner?: string };

const EMPTY_POLICY: ScientSkillPolicySnapshot = Object.freeze({
  userSkills: Object.freeze([]),
  projectSkills: Object.freeze([]),
  trustedProjects: Object.freeze([]),
});

const emptyService = makeSnapshotService(EMPTY_POLICY);

/** Empty by default; policy becomes live only in the Scient server composition. */
export class ScientSkillPolicy extends Context.Reference<ScientSkillPolicyShape>(
  "t3/scient/skills/ScientSkillPolicy",
  { defaultValue: () => emptyService },
) {}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

function normalizeSnapshot(snapshot: ScientSkillPolicySnapshot): ScientSkillPolicySnapshot {
  const userSkills = new Map<string, UserSkillActivation>();
  for (const activation of snapshot.userSkills) {
    userSkills.set(preferenceKey(activation.release), activation);
  }
  const trustedProjects = new Map<string, ProjectSkillTrustReceipt>();
  for (const trust of snapshot.trustedProjects) trustedProjects.set(trust.rootPath, trust);
  const projectSkills = new Map<string, ProjectSkillPreference>();
  for (const preference of snapshot.projectSkills) {
    projectSkills.set(`${preference.projectId}:${preference.name}`, preference);
  }
  return Object.freeze({
    userSkills: Object.freeze(
      [...userSkills.values()]
        .sort((a, b) => preferenceKey(a.release).localeCompare(preferenceKey(b.release)))
        .map((activation) =>
          Object.freeze({
            ...activation,
            release: Object.freeze({ ...activation.release }),
          }),
        ),
    ),
    projectSkills: Object.freeze(
      [...projectSkills.values()]
        .sort((a, b) => a.projectId.localeCompare(b.projectId) || a.name.localeCompare(b.name))
        .map((preference) => Object.freeze({ ...preference })),
    ),
    trustedProjects: Object.freeze(
      [...trustedProjects.values()]
        .sort((a, b) => a.rootPath.localeCompare(b.rootPath))
        .map((trust) => Object.freeze({ ...trust })),
    ),
  });
}

function makeSnapshotService(
  snapshot: ScientSkillPolicySnapshot,
  snapshotIsComplete = true,
): ScientSkillPolicyShape {
  const state: ScientSkillPolicyState = {
    snapshot: normalizeSnapshot(snapshot),
    snapshotIsComplete,
  };
  return {
    readState: Effect.succeed(state),
    snapshot: Effect.succeed(state.snapshot),
    snapshotIsComplete: Effect.succeed(state.snapshotIsComplete),
    setUserSkillActivation: () => Effect.void,
    pluginOwners: Effect.succeed(new Map()),
    settlePluginChoices: () => Effect.void,
    setProjectSkillPreference: () => Effect.void,
    trustProjectLock: (projectRoot) =>
      Effect.fail(
        new ScientSkillPolicyError({
          operation: "trustProjectLock",
          message: `Scient skill policy persistence is unavailable for '${projectRoot}'.`,
        }),
      ),
    revokeProjectTrust: () => Effect.void,
  };
}

export const layerFromSnapshot = (snapshot: ScientSkillPolicySnapshot, snapshotIsComplete = true) =>
  Layer.succeed(ScientSkillPolicy, makeSnapshotService(snapshot, snapshotIsComplete));

/** The owners the file names: only of plugins with choices in use. */
const markedOwners = (userSkills: ReadonlyArray<UserSkillActivation>, owners: PluginOwners) => {
  const chosen = new Set(userSkills.map(({ release }) => pluginPackageOf(release)));
  return [...owners].filter(([plugin]) => chosen.has(plugin));
};

const make = Effect.fn("ScientSkillPolicy.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const policyPath = NodePath.join(config.stateDir, "scient-skills.json");

  const load = Effect.tryPromise({
    try: async (): Promise<{
      readonly snapshot: ScientSkillPolicySnapshot;
      readonly owners: PluginOwners;
      readonly parked: ReadonlyArray<ParkedSkillChoice>;
    }> => {
      let stat;
      try {
        stat = await NodeFSP.lstat(policyPath);
      } catch (error) {
        if (isNodeError(error, "ENOENT"))
          return { snapshot: EMPTY_POLICY, owners: new Map(), parked: [] };
        throw error;
      }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_POLICY_BYTES) {
        throw new Error("Scient skill policy must be a regular file no larger than 1 MiB.");
      }
      const decoded = decodePersistedPolicy(await NodeFSP.readFile(policyPath, "utf8"));
      if (Exit.isFailure(decoded)) throw new Error("Scient skill policy is invalid.");
      const value = decoded.value;
      const snapshot = normalizeSnapshot({
        userSkills:
          value.formatVersion === 1
            ? value.userSkills.map((release) => ({
                release,
                active: true,
                // The dormant v1 foundation had no product UI. If a hand-edited
                // file exists, migrate it to the safer user-only invocation mode.
                invocationPolicy: "explicit" as const,
              }))
            : value.formatVersion === 2
              ? value.userSkills.map((activation) => ({ ...activation, active: true }))
              : value.userSkills,
        projectSkills: value.formatVersion === 4 ? value.projectSkills : [],
        trustedProjects: value.trustedProjects,
      });
      return {
        snapshot,
        owners: new Map(value.formatVersion === 4 ? Object.entries(value.pluginOwners ?? {}) : []),
        parked: value.formatVersion === 4 ? (value.parkedPluginSkills ?? []) : [],
      };
    },
    catch: (cause) =>
      new ScientSkillPolicyError({
        operation: "load",
        message: "Scient skill policy could not be loaded.",
        cause,
      }),
  }).pipe(
    Effect.map((loaded) => ({ ...loaded, complete: true })),
    Effect.catch((error) =>
      Effect.logWarning(error.message, { cause: error.cause }).pipe(
        Effect.as({
          snapshot: EMPTY_POLICY,
          owners: new Map<string, string>(),
          parked: [],
          complete: false,
        }),
      ),
    ),
  );

  const initial = yield* load;
  const state = yield* Ref.make<
    ScientSkillPolicyState & {
      /** Whose each plugin's choices are; it says so of a new choice for that plugin too. */
      readonly owners: PluginOwners;
      readonly parked: ReadonlyArray<ParkedSkillChoice>;
      /** The file still has what memory does not. */
      readonly unsaved: boolean;
    }
  >({
    snapshot: initial.snapshot,
    snapshotIsComplete: initial.complete,
    owners: initial.owners,
    parked: initial.parked,
    unsaved: false,
  });
  const writePermit = yield* Semaphore.make(1);

  const persist = Effect.fn("ScientSkillPolicy.persist")(function* (
    next: ScientSkillPolicySnapshot,
  ) {
    const normalized = normalizeSnapshot(next);
    const { owners, parked, snapshotIsComplete } = yield* Ref.get(state);
    const pluginOwners = Object.fromEntries(markedOwners(normalized.userSkills, owners));
    const encoded = yield* encodePersistedPolicy({
      formatVersion: 4,
      userSkills: [...normalized.userSkills],
      projectSkills: [...normalized.projectSkills],
      trustedProjects: [...normalized.trustedProjects],
      ...(Object.keys(pluginOwners).length === 0 ? {} : { pluginOwners }),
      ...(parked.length === 0 ? {} : { parkedPluginSkills: parked }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ScientSkillPolicyError({
            operation: "persist",
            message: "Scient skill policy could not be encoded.",
            cause,
          }),
      ),
    );
    if (Buffer.byteLength(encoded, "utf8") > MAX_POLICY_BYTES)
      return yield* new ScientSkillPolicyError({
        operation: "persist",
        message: `Scient's skill choices would exceed ${MAX_POLICY_BYTES / 1024} KiB, so nothing was changed.`,
      });
    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(NodePath.dirname(policyPath), { recursive: true });
        const temporaryPath = `${policyPath}.${NodeCrypto.randomUUID()}.tmp`;
        try {
          await NodeFSP.writeFile(temporaryPath, encoded, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
          });
          // The choices in a file that could not be read stay beside the new one.
          if (!snapshotIsComplete)
            await NodeFSP.copyFile(
              policyPath,
              `${policyPath}.unreadable-${NodeCrypto.randomUUID()}`,
            ).catch((error: unknown) => {
              if (!isNodeError(error, "ENOENT")) throw error;
            });
          await NodeFSP.rename(temporaryPath, policyPath);
        } finally {
          await NodeFSP.rm(temporaryPath, { force: true });
        }
      },
      catch: (cause) =>
        new ScientSkillPolicyError({
          operation: "persist",
          message: "Scient skill policy could not be saved.",
          cause,
        }),
    });
    yield* Ref.update(state, (current) => ({
      ...current,
      snapshot: normalized,
      snapshotIsComplete: true,
      unsaved: false,
    }));
  });

  const update = (transform: (current: ScientSkillPolicySnapshot) => ScientSkillPolicySnapshot) =>
    writePermit.withPermits(1)(
      Ref.get(state).pipe(
        Effect.map(({ snapshot }) => transform(snapshot)),
        Effect.flatMap(persist),
      ),
    );

  const inspectProjectLock = (projectRoot: string) =>
    Effect.tryPromise({
      try: () => readProjectSkillLock(projectRoot),
      catch: (cause) =>
        new ScientSkillPolicyError({
          operation: "trustProjectLock",
          message: "The project skill lock could not be inspected.",
          cause,
        }),
    });

  const readState = Effect.map(
    Ref.get(state),
    ({ snapshot, snapshotIsComplete }): ScientSkillPolicyState => ({
      snapshot,
      snapshotIsComplete,
    }),
  );
  return ScientSkillPolicy.of({
    readState,
    snapshot: Effect.map(readState, ({ snapshot }) => snapshot),
    snapshotIsComplete: Effect.map(readState, ({ snapshotIsComplete }) => snapshotIsComplete),
    setUserSkillActivation: Effect.fn("ScientSkillPolicy.setUserSkillActivation")(
      function (release, active, invocationPolicy) {
        return update((current) => ({
          ...current,
          userSkills: [
            ...current.userSkills.filter(
              (entry) => preferenceKey(entry.release) !== preferenceKey(release),
            ),
            { release, active, invocationPolicy },
          ],
        }));
      },
    ),
    pluginOwners: Effect.map(Ref.get(state), ({ owners }) => owners),
    settlePluginChoices: Effect.fn("ScientSkillPolicy.settlePluginChoices")(function ({
      installed,
      uninstalled,
      complete,
    }) {
      const waiting = new Set(uninstalled.map(({ owner }) => owner));
      const adopters = new Map([
        ...uninstalled.flatMap(({ plugin, owner, adopts }) =>
          adopts ? [[plugin, owner] as const] : [],
        ),
        ...[...installed].flatMap(([plugin, { owner, adopts }]) =>
          adopts ? [[plugin, owner] as const] : [],
        ),
      ]);
      return writePermit.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          const userSkills: UserSkillActivation[] = [];
          const parked: ParkedSkillChoice[] = [];
          const used = new Set<string>();
          const use = (activation: UserSkillActivation) => {
            used.add(preferenceKey(activation.release));
            userSkills.push(activation);
          };
          for (const activation of current.snapshot.userSkills) {
            const plugin = pluginPackageOf(activation.release);
            const owner =
              plugin === undefined
                ? undefined
                : (current.owners.get(plugin) ?? adopters.get(plugin));
            const holder = plugin === undefined ? undefined : installed.get(plugin);
            if (plugin === undefined || (holder !== undefined && holder.owner === owner))
              use(activation);
            else if (owner !== undefined && waiting.has(owner))
              parked.push({ ...activation, owner });
            // Of a plugin whose record can't be read now. Nothing here may have them meanwhile.
            else if (!complete && holder === undefined) use(activation);
            else if (!complete)
              parked.push({ ...activation, ...(owner === undefined ? {} : { owner }) });
          }
          for (const { owner: marked, ...activation } of current.parked) {
            const plugin = pluginPackageOf(activation.release);
            if (plugin === undefined) continue;
            const owner = marked ?? adopters.get(plugin);
            if (owner !== undefined && installed.get(plugin)?.owner === owner) {
              if (!used.has(preferenceKey(activation.release))) use(activation);
            } else if ((owner !== undefined && waiting.has(owner)) || !complete)
              parked.push({ ...activation, ...(owner === undefined ? {} : { owner }) });
          }
          const owners = new Map([
            ...(complete ? [] : current.owners),
            ...[...installed].map(([plugin, { owner }]) => [plugin, owner] as const),
          ]);
          const { userSkills: ordered } = normalizeSnapshot({ ...current.snapshot, userSkills });
          const next = {
            ...current,
            snapshot: { ...current.snapshot, userSkills: ordered },
            owners,
            parked,
          };
          const filed = (of: Pick<typeof current, "snapshot" | "owners" | "parked">) =>
            JSON.stringify([
              of.snapshot.userSkills,
              markedOwners(of.snapshot.userSkills, of.owners),
              of.parked,
            ]);
          const unsaved = current.unsaved || filed(next) !== filed(current);
          yield* Ref.set(state, { ...next, unsaved });
          // A file that could not be read is not replaced by what is left without it.
          if (unsaved && current.snapshotIsComplete) yield* persist(next.snapshot);
        }),
      );
    }),
    setProjectSkillPreference: Effect.fn("ScientSkillPolicy.setProjectSkillPreference")(
      function (projectId, name, active, invocationPolicy) {
        return update((current) => ({
          ...current,
          projectSkills: [
            ...current.projectSkills.filter(
              (entry) => entry.projectId !== projectId || entry.name !== name,
            ),
            { projectId, name, active, invocationPolicy },
          ],
        }));
      },
    ),
    trustProjectLock: Effect.fn("ScientSkillPolicy.trustProjectLock")(function* (projectRoot) {
      const lock = yield* inspectProjectLock(projectRoot);
      if (lock.status !== "valid") {
        return yield* new ScientSkillPolicyError({
          operation: "trustProjectLock",
          message:
            lock.status === "absent"
              ? "This project has no skill activation lock to trust."
              : lock.message,
        });
      }
      const receipt: ProjectSkillTrustReceipt = {
        projectId: lock.projectId,
        rootPath: lock.rootPath,
        lockDigest: lock.lockDigest,
      };
      yield* update((current) => ({
        ...current,
        trustedProjects: [
          ...current.trustedProjects.filter((entry) => entry.rootPath !== receipt.rootPath),
          receipt,
        ],
      }));
      return receipt;
    }),
    revokeProjectTrust: Effect.fn("ScientSkillPolicy.revokeProjectTrust")(function* (projectRoot) {
      const rootPath = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(NodePath.resolve(projectRoot)),
        catch: (cause) =>
          new ScientSkillPolicyError({
            operation: "revokeProjectTrust",
            message: "The project root could not be resolved.",
            cause,
          }),
      });
      yield* update((current) => ({
        ...current,
        trustedProjects: current.trustedProjects.filter((entry) => entry.rootPath !== rootPath),
      }));
    }),
  });
});

export const layer = Layer.effect(ScientSkillPolicy, make());
