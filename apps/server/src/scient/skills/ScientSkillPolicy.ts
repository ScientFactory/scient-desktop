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
import { AgentPluginIdentity } from "@t3tools/contracts/scient/extensions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { pluginPackageOf, preferenceKey } from "./ScientSkillEffectivePolicy.ts";
import * as ServerConfig from "../../config.ts";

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
  removedPlugin: Schema.optional(AgentPluginIdentity),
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
  /**
   * The Agent Plugins package it was made for, noted when that is removed. Choices are found by
   * the plugin's name, which another plugin can have.
   */
  readonly removedPlugin?: AgentPluginIdentity | undefined;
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
  /**
   * Rewrites the choices for the skills of the Agent Plugins package with this name, or drops them
   * (`undefined`). At once in memory: a failure means only that the file still has the old ones.
   */
  readonly rewritePluginChoices: (
    pluginId: string,
    rewrite: (choice: UserSkillActivation) => UserSkillActivation | undefined,
  ) => Effect.Effect<void, ScientSkillPolicyError>;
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
    rewritePluginChoices: () => Effect.void,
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

const make = Effect.fn("ScientSkillPolicy.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const policyPath = NodePath.join(config.stateDir, "scient-skills.json");

  const load = Effect.tryPromise({
    try: async (): Promise<ScientSkillPolicySnapshot> => {
      let stat;
      try {
        stat = await NodeFSP.lstat(policyPath);
      } catch (error) {
        if (isNodeError(error, "ENOENT")) return EMPTY_POLICY;
        throw error;
      }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_POLICY_BYTES) {
        throw new Error("Scient skill policy must be a regular file no larger than 1 MiB.");
      }
      const decoded = decodePersistedPolicy(await NodeFSP.readFile(policyPath, "utf8"));
      if (Exit.isFailure(decoded)) throw new Error("Scient skill policy is invalid.");
      const value = decoded.value;
      return normalizeSnapshot({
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
    },
    catch: (cause) =>
      new ScientSkillPolicyError({
        operation: "load",
        message: "Scient skill policy could not be loaded.",
        cause,
      }),
  }).pipe(
    Effect.map((snapshot) => ({ snapshot, complete: true })),
    Effect.catch((error) =>
      Effect.logWarning(error.message, { cause: error.cause }).pipe(
        Effect.as({ snapshot: EMPTY_POLICY, complete: false }),
      ),
    ),
  );

  const initial = yield* load;
  const state = yield* Ref.make({
    snapshot: initial.snapshot,
    snapshotIsComplete: initial.complete,
  });
  const writePermit = yield* Semaphore.make(1);

  const persist = Effect.fn("ScientSkillPolicy.persist")(function* (
    next: ScientSkillPolicySnapshot,
  ) {
    const normalized = normalizeSnapshot(next);
    const encoded = yield* encodePersistedPolicy({
      formatVersion: 4,
      userSkills: [...normalized.userSkills],
      projectSkills: [...normalized.projectSkills],
      trustedProjects: [...normalized.trustedProjects],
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
    yield* Ref.set(state, { snapshot: normalized, snapshotIsComplete: true });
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

  const readState = Ref.get(state);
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
    rewritePluginChoices: Effect.fn("ScientSkillPolicy.rewritePluginChoices")(
      function (pluginId, rewrite) {
        return writePermit.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            const userSkills = current.snapshot.userSkills.flatMap((choice) => {
              if (pluginPackageOf(choice.release) !== pluginId) return [choice];
              const next = rewrite(choice);
              return next === undefined ? [] : [next];
            });
            const before = current.snapshot.userSkills;
            if (
              userSkills.length === before.length &&
              userSkills.every((choice, index) => choice === before[index])
            )
              return;
            const snapshot = { ...current.snapshot, userSkills };
            yield* Ref.set(state, { ...current, snapshot });
            yield* persist(snapshot);
          }),
        );
      },
    ),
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
