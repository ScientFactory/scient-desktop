// oxlint-disable effecttsgo/node-builtin-import -- this is the app-private managed Python filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  ComputeToolkitId,
  type ComputeToolkitId as ComputeToolkitIdType,
} from "@scientfactory/compute";
import * as Schema from "effect/Schema";

import type { ManagedPythonPurpose } from "./managed-python/specifications.ts";
import { ComputeRecipe } from "./ComputeRecipe.ts";

export const ManagedPythonSelection = Schema.Literals(["managed", "existing"]);
export type ManagedPythonSelection = typeof ManagedPythonSelection.Type;

const ManagedPythonGeneration = Schema.Struct({
  generationId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  executableRelativePath: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
  toolkitIds: Schema.Array(ComputeToolkitId).check(Schema.isMaxLength(64)),
  toolkitRevision: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  pythonVersion: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  provisionerVersion: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  activatedAtEpochMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  interpreterRelativePath: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(1024))),
  recipe: Schema.optional(ComputeRecipe),
});
export type ManagedPythonGeneration = typeof ManagedPythonGeneration.Type;

export const ManagedPythonEnvironmentRecord = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  selection: ManagedPythonSelection,
  /** The person picked this Python, as opposed to it being selected by setting it up. */
  chosen: Schema.optional(Schema.Boolean),
  active: ManagedPythonGeneration,
  previous: Schema.NullOr(ManagedPythonGeneration),
});
export type ManagedPythonEnvironmentRecord = typeof ManagedPythonEnvironmentRecord.Type;

export interface ManagedPythonEnvironmentStatus {
  readonly record: ManagedPythonEnvironmentRecord;
  readonly executable: string;
  readonly available: boolean;
  /** Set when an unavailable environment still points into another profile's location. */
  readonly movedFrom?: string;
}

const ManagedPythonEnvironmentFailureReason = Schema.Literals([
  "invalid-request",
  "cancelled",
  "provision-failed",
  "verification-failed",
  "activation-failed",
  "remove-failed",
]);
export type ManagedPythonEnvironmentFailureReason =
  typeof ManagedPythonEnvironmentFailureReason.Type;

export class ManagedPythonEnvironmentError extends Schema.TaggedError<ManagedPythonEnvironmentError>()(
  "ManagedPythonEnvironmentError",
  {
    reason: ManagedPythonEnvironmentFailureReason,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type ManagedPythonProvisionPhase =
  | "downloading"
  | "installing-python"
  | "installing-packages"
  | "verifying";

export interface ManagedPythonProvisionProgress {
  readonly phase: ManagedPythonProvisionPhase;
  readonly downloadedBytes: number | null;
  readonly totalBytes: number | null;
}

export interface ManagedPythonProvisionInput {
  readonly recipe?: ComputeRecipe;
  readonly specDirectory?: string;
  /** Final, fresh app-owned generation directory. Do not build elsewhere and move a venv. */
  readonly targetRoot: string;
  /** Reuse the previously verified private interpreter unless repairing it. */
  readonly interpreterRelativePath?: string | undefined;
  readonly freshInterpreter?: boolean | undefined;
  readonly toolkitIds: ReadonlyArray<ComputeToolkitIdType>;
  readonly toolkitRevision: string;
  readonly pythonVersion: string;
  readonly provisionerVersion: string;
  readonly signal: AbortSignal;
  readonly onProgress?: ((progress: ManagedPythonProvisionProgress) => void) | undefined;
}

export interface ManagedPythonProvisionResult {
  /** Executable location relative to targetRoot, such as `environment/bin/python`. */
  readonly executableRelativePath: string;
  readonly interpreterRelativePath?: string;
}

export interface ManagedPythonVerifyInput {
  readonly executable: string;
  readonly toolkitIds: ReadonlyArray<ComputeToolkitIdType>;
  readonly pythonVersion: string;
  readonly signal: AbortSignal;
  readonly onProgress?: ((progress: ManagedPythonProvisionProgress) => void) | undefined;
}

export interface ManagedPythonEnvironmentDependencies {
  readonly provision: (input: ManagedPythonProvisionInput) => Promise<ManagedPythonProvisionResult>;
  readonly verify: (input: ManagedPythonVerifyInput) => Promise<void>;
  readonly now?: (() => number) | undefined;
  readonly generationId?: (() => string) | undefined;
  readonly commitState?:
    | ((statePath: string, record: ManagedPythonEnvironmentRecord) => Promise<void>)
    | undefined;
  /** Injectable so partial deletion and retry can be tested without permission tricks. */
  readonly removeTree?: ((root: string) => Promise<void>) | undefined;
}

export interface ManagedPythonEnvironmentInstallInput {
  readonly recipe?: ComputeRecipe;
  readonly specDirectory?: string;
  readonly toolkitIds: ReadonlyArray<ComputeToolkitIdType>;
  readonly toolkitRevision: string;
  readonly pythonVersion: string;
  readonly provisionerVersion: string;
  /** Used only when no prior managed record exists; updates preserve its selection. */
  readonly selectionAfterInstall?: ManagedPythonSelection;
  readonly signal: AbortSignal;
  readonly onProgress?: ((progress: ManagedPythonProvisionProgress) => void) | undefined;
}

export interface ManagedPythonEnvironmentPaths {
  readonly environmentsRoot: string;
  readonly managedRoot: string;
  readonly statePath: string;
}

const decodeRecord = Schema.decodeUnknownSync(ManagedPythonEnvironmentRecord);
const encodeRecord = Schema.encodeSync(Schema.fromJsonString(ManagedPythonEnvironmentRecord));

function managedPurposeNoun(purpose: ManagedPythonPurpose): string {
  if (purpose === "bridge-host") return "private Python host";
  return purpose === "matlab-connection"
    ? "MATLAB connection helper"
    : "managed Python environment";
}

export function managedPythonEnvironmentPaths(
  computeDir: string,
  purpose: ManagedPythonPurpose = "python",
): ManagedPythonEnvironmentPaths {
  const environmentsRoot = NodePath.join(computeDir, "environments");
  const managedRoot = NodePath.join(environmentsRoot, purpose);
  return {
    environmentsRoot,
    managedRoot,
    statePath: NodePath.join(managedRoot, "active.json"),
  };
}

export function isContained(root: string, candidate: string, path = NodePath): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function validGenerationId(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(value);
}

function generationRoot(managedRoot: string, generationId: string): string | null {
  if (!validGenerationId(generationId)) return null;
  const candidate = NodePath.join(managedRoot, `generation-${generationId}`);
  return isContained(managedRoot, candidate) ? candidate : null;
}

function executablePath(root: string, relativePath: string): string | null {
  if (NodePath.isAbsolute(relativePath) || relativePath.includes("\0")) return null;
  const candidate = NodePath.resolve(root, relativePath);
  return isContained(root, candidate) && candidate !== NodePath.resolve(root) ? candidate : null;
}

async function managedDirectorySafety(
  paths: ManagedPythonEnvironmentPaths,
  purpose: ManagedPythonPurpose,
): Promise<{
  readonly environmentsPresent: boolean;
  readonly managedPresent: boolean;
}> {
  const inspectDirectory = async (directory: string, label: string): Promise<boolean> => {
    const stat = await NodeFSP.lstat(directory).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return null;
      throw cause;
    });
    if (stat === null) return false;
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ManagedPythonEnvironmentError({
        reason: "activation-failed",
        message: `The ${label} path is not a private app-owned directory.`,
      });
    }
    return true;
  };

  const realpathPresent = async (directory: string): Promise<string | null> => {
    try {
      return await NodeFSP.realpath(directory);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      throw cause;
    }
  };

  const environmentsPresent = await inspectDirectory(
    paths.environmentsRoot,
    "managed environments",
  );
  if (!environmentsPresent) return { environmentsPresent: false, managedPresent: false };
  const managedPresent = await inspectDirectory(paths.managedRoot, managedPurposeNoun(purpose));
  if (!managedPresent) return { environmentsPresent: true, managedPresent: false };
  // Removal renames the managed root to a sibling tombstone before deleting it.
  // Inspect/status can run in that window; a vanished path is absence, not failure.
  const canonicalEnvironments = await realpathPresent(paths.environmentsRoot);
  if (canonicalEnvironments === null) {
    return { environmentsPresent: false, managedPresent: false };
  }
  const canonicalManaged = await realpathPresent(paths.managedRoot);
  if (canonicalManaged === null) {
    return { environmentsPresent: true, managedPresent: false };
  }
  if (
    canonicalManaged === canonicalEnvironments ||
    !isContained(canonicalEnvironments, canonicalManaged)
  ) {
    throw new ManagedPythonEnvironmentError({
      reason: "activation-failed",
      message: `The ${managedPurposeNoun(purpose)} directory escaped the app-owned environments root.`,
    });
  }
  return { environmentsPresent: true, managedPresent: true };
}

async function ensureManagedDirectories(
  paths: ManagedPythonEnvironmentPaths,
  purpose: ManagedPythonPurpose,
): Promise<void> {
  await NodeFSP.mkdir(paths.environmentsRoot, { recursive: true, mode: 0o700 });
  await NodeFSP.mkdir(paths.managedRoot, { recursive: true, mode: 0o700 });
  const safety = await managedDirectorySafety(paths, purpose);
  if (!safety.managedPresent) {
    throw new ManagedPythonEnvironmentError({
      reason: "activation-failed",
      message: `Scient could not prepare its private ${managedPurposeNoun(purpose)} directory.`,
    });
  }
}

async function defaultCommitState(
  statePath: string,
  record: ManagedPythonEnvironmentRecord,
): Promise<void> {
  const temporary = `${statePath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(temporary, `${encodeRecord(record)}\n`, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temporary, statePath);
  } catch (cause) {
    await NodeFSP.rm(temporary, { force: true }).catch(() => undefined);
    throw cause;
  }
}

async function canonicalGeneration(
  managedRoot: string,
  generation: ManagedPythonGeneration,
): Promise<{ readonly generation: ManagedPythonGeneration; readonly executable: string } | null> {
  const lexicalRoot = generationRoot(managedRoot, generation.generationId);
  if (lexicalRoot === null) return null;
  const lexicalExecutable = executablePath(lexicalRoot, generation.executableRelativePath);
  if (lexicalExecutable === null) return null;
  try {
    const canonicalManagedRoot = await NodeFSP.realpath(managedRoot);
    const canonicalRoot = await NodeFSP.realpath(lexicalRoot);
    const canonicalExecutable = await NodeFSP.realpath(lexicalExecutable);
    if (
      !isContained(canonicalManagedRoot, canonicalRoot) ||
      !(await isGenerationInterpreter(
        managedRoot,
        canonicalRoot,
        canonicalExecutable,
        generation.interpreterRelativePath,
      ))
    ) {
      return null;
    }
    // Keep the lexical virtual-environment launcher. Its symlink may resolve to
    // the generation's private base Python, but invoking the resolved target
    // directly would discard the venv and therefore its locked packages.
    return { generation, executable: lexicalExecutable };
  } catch {
    return null;
  }
}

async function isGenerationInterpreter(
  managedRoot: string,
  root: string,
  executable: string,
  relative?: string,
): Promise<boolean> {
  if (isContained(root, executable)) return true;
  if (relative === undefined) return false;
  const sharedRoot = NodePath.resolve(managedRoot, "..", "..", "interpreters", "python");
  const candidate = executablePath(sharedRoot, relative);
  if (candidate === null) return false;
  const canonicalShared = await NodeFSP.realpath(sharedRoot);
  return (
    (await NodeFSP.lstat(sharedRoot)).isDirectory() &&
    isContained(canonicalShared, executable) &&
    (await NodeFSP.realpath(candidate)) === executable
  );
}

async function readRecord(
  paths: ManagedPythonEnvironmentPaths,
): Promise<ManagedPythonEnvironmentRecord | null> {
  try {
    return decodeRecord(JSON.parse(await NodeFSP.readFile(paths.statePath, "utf8")));
  } catch {
    return null;
  }
}

/**
 * A copied profile keeps absolute launcher links and `pyvenv.cfg` homes into the old location. A
 * managed environment never points outside its own compute directory otherwise.
 */
async function movedFrom(computeDir: string, executable: string): Promise<string | null> {
  const prefix = NodePath.dirname(NodePath.dirname(executable));
  const config = await NodeFSP.readFile(NodePath.join(prefix, "pyvenv.cfg"), "utf8").catch(
    () => "",
  );
  const home = /^\s*home\s*=\s*(.+?)\s*$/mu.exec(config)?.[1] ?? null;
  const link = await NodeFSP.readlink(executable).catch(() => null);
  const target = link === null ? null : NodePath.resolve(NodePath.dirname(executable), link);
  for (const candidate of [home, target]) {
    if (candidate !== null && NodePath.isAbsolute(candidate) && !isContained(computeDir, candidate))
      return candidate;
  }
  return null;
}

async function readStatus(
  paths: ManagedPythonEnvironmentPaths,
  purpose: ManagedPythonPurpose,
): Promise<ManagedPythonEnvironmentStatus | null> {
  if (!(await managedDirectorySafety(paths, purpose)).managedPresent) return null;
  const record = await readRecord(paths);
  if (record === null) return null;
  const root = generationRoot(paths.managedRoot, record.active.generationId);
  const executable =
    root === null ? null : executablePath(root, record.active.executableRelativePath);
  if (executable === null) return null;
  const active = await canonicalGeneration(paths.managedRoot, record.active);
  const previous =
    record.previous === null ? null : await canonicalGeneration(paths.managedRoot, record.previous);
  const moved =
    active === null ? await movedFrom(NodePath.dirname(paths.environmentsRoot), executable) : null;
  return {
    record: { ...record, previous: previous?.generation ?? null },
    executable,
    available: active !== null,
    ...(moved === null ? {} : { movedFrom: moved }),
  };
}

/**
 * Python environments embed absolute paths: provision into the fresh final generation, never
 * stage-and-rename. Publish discovery only after exact-executable verification and atomic state
 * replacement; never alter project/system environments.
 */
export function makeManagedPythonEnvironmentManager(
  computeDir: string,
  dependencies: ManagedPythonEnvironmentDependencies,
  purpose: ManagedPythonPurpose = "python",
  options: { readonly trackUsage?: boolean } = {},
) {
  const now = dependencies.now ?? Date.now;
  const nextGenerationId = dependencies.generationId ?? (() => NodeCrypto.randomUUID());
  const commitState = dependencies.commitState ?? defaultCommitState;
  const removeTree =
    dependencies.removeTree ??
    ((root: string) => NodeFSP.rm(root, { recursive: true, force: true }));
  const paths = managedPythonEnvironmentPaths(computeDir, purpose);
  const users = new Map<string, number>();
  const preparing = new Set<string>();
  let pendingSelection: ManagedPythonSelection | undefined;
  let metadataTail: Promise<unknown> = Promise.resolve();
  const metadata = <A>(operation: () => Promise<A>): Promise<A> => {
    const result = metadataTail.then(operation);
    metadataTail = result.catch(() => undefined);
    return result;
  };
  let collection: Promise<void> = Promise.resolve();
  let collecting = false;
  let collectionRequested = false;
  const collect = (): Promise<void> => {
    if (!options.trackUsage) return Promise.resolve();
    collectionRequested = true;
    if (collecting) return collection;
    collecting = true;
    collection = (async () => {
      do {
        collectionRequested = false;
        const retired = await metadata(async () => {
          if (!(await managedDirectorySafety(paths, purpose)).managedPresent) return [];
          const record = await readRecord(paths);
          // Without trustworthy activation metadata, no generation is proven obsolete.
          if (!record) return [];
          const keep = new Set([
            ...preparing,
            ...users.keys(),
            record?.active.generationId,
            record?.previous?.generationId,
          ]);
          const retired: string[] = [];
          for (const entry of await NodeFSP.readdir(paths.managedRoot)) {
            if (!entry.startsWith("generation-") || keep.has(entry.slice("generation-".length)))
              continue;
            const target = NodePath.join(paths.managedRoot, `.retired-${NodeCrypto.randomUUID()}`);
            await NodeFSP.rename(NodePath.join(paths.managedRoot, entry), target);
            retired.push(target);
          }
          return retired;
        });
        for (const root of retired) await removeTree(root);
      } while (collectionRequested);
    })().finally(() => {
      collecting = false;
    });
    return collection;
  };
  const scheduleCollection = () => {
    void collect().catch(() => undefined);
  };
  // Reservations precede process creation and outlive physical process cleanup.
  const acquire = async (executable: string): Promise<() => void> => {
    const canonicalRoot = await NodeFSP.realpath(paths.managedRoot).catch(() => paths.managedRoot);
    const canonicalDirectory = await NodeFSP.realpath(NodePath.dirname(executable)).catch(() =>
      NodePath.dirname(executable),
    );
    const candidate = NodePath.join(canonicalDirectory, NodePath.basename(executable));
    const lexical = isContained(paths.managedRoot, NodePath.resolve(executable));
    const root = lexical ? paths.managedRoot : canonicalRoot;
    const requested = lexical ? NodePath.resolve(executable) : candidate;
    if (!isContained(root, requested)) return () => undefined;
    return metadata(async () => {
      const relative = NodePath.relative(root, requested);
      const entry = relative.split(NodePath.sep)[0] ?? "";
      if (
        !entry.startsWith("generation-") ||
        !(await NodeFSP.realpath(executable).catch(() => null))
      )
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message:
            "This Python environment is no longer available. Refresh runtimes and try again.",
        });
      const id = entry.slice("generation-".length);
      users.set(id, (users.get(id) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const count = (users.get(id) ?? 1) - 1;
        if (count === 0) users.delete(id);
        else users.set(id, count);
        scheduleCollection();
      };
    });
  };

  let mutationTail: Promise<void> = Promise.resolve();
  const serialize = async <A>(operation: () => Promise<A>): Promise<A> => {
    const previous = mutationTail;
    let release!: () => void;
    mutationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const inspect = async (): Promise<ManagedPythonEnvironmentStatus | null> =>
    await readStatus(paths, purpose);
  const assertUnused = () =>
    metadata(async () => {
      if (users.size > 0)
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message: "Stop sessions using Scient-managed Python before removing it.",
        });
    });

  // A tombstone is a committed logical removal, never a rollback candidate:
  // recursive deletion may already have removed arbitrary files when it fails.
  const cleanupRemovals = async (): Promise<boolean> => {
    if (!(await managedDirectorySafety(paths, purpose)).environmentsPresent) return false;
    const entries = (await NodeFSP.readdir(paths.environmentsRoot)).filter((entry) =>
      new RegExp(`^${purpose}\\.removing-[0-9a-f-]{36}$`, "u").test(entry),
    );
    for (const entry of entries) {
      await removeTree(NodePath.join(paths.environmentsRoot, entry)).catch((cause) => {
        throw new ManagedPythonEnvironmentError({
          reason: "remove-failed",
          message: `The ${managedPurposeNoun(purpose)} was removed from use, but some files could not be deleted. Scient retries cleanup at startup. You can install a new environment without restoring these files.`,
          cause,
        });
      });
    }
    return entries.length > 0;
  };

  const cleanupAbandoned = async (record: ManagedPythonEnvironmentRecord | null): Promise<void> => {
    const safety = await managedDirectorySafety(paths, purpose);
    if (!safety.environmentsPresent) return;
    const keep = new Set(
      record === null
        ? []
        : [
            `generation-${record.active.generationId}`,
            ...(record.previous === null ? [] : [`generation-${record.previous.generationId}`]),
          ],
    );
    if (safety.managedPresent) {
      const entries = await NodeFSP.readdir(paths.managedRoot);
      await Promise.all(
        entries
          .filter(
            (entry) =>
              (entry.startsWith("generation-") && !keep.has(entry)) ||
              entry.startsWith(".retired-"),
          )
          .map((entry) =>
            NodeFSP.rm(NodePath.join(paths.managedRoot, entry), {
              recursive: true,
              force: true,
            }).catch(() => undefined),
          ),
      );
    }
    await cleanupRemovals().catch(() => undefined);
  };

  const reconcile = () =>
    serialize(async () => {
      const current = await readStatus(paths, purpose);
      if (current === null) {
        const hasActivationMetadata = await NodeFSP.lstat(paths.statePath).then(
          () => true,
          (cause: NodeJS.ErrnoException) => {
            if (cause.code === "ENOENT") return false;
            throw cause;
          },
        );
        // Existing but unreadable metadata does not prove any generation obsolete.
        // Leave recovery/removal to an explicit action, as background collection does.
        if (hasActivationMetadata) return null;
      }
      await cleanupAbandoned(current?.record ?? null);
      return current;
    });

  const install = (input: ManagedPythonEnvironmentInstallInput, freshInterpreter = false) => {
    const toolkitIds = [...input.toolkitIds];
    return serialize(async () => {
      if (input.signal.aborted) {
        throw new ManagedPythonEnvironmentError({
          reason: "cancelled",
          message: "The managed Python setup was cancelled before it started.",
        });
      }
      if (
        (purpose === "python" && toolkitIds.length === 0) ||
        new Set(toolkitIds).size !== toolkitIds.length
      ) {
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message: "Choose at least one distinct Toolkit for the managed Python environment.",
        });
      }
      if (
        input.toolkitRevision.trim().length === 0 ||
        input.pythonVersion.trim().length === 0 ||
        input.provisionerVersion.trim().length === 0
      ) {
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message: "Managed Python version metadata must be present before setup starts.",
        });
      }

      await ensureManagedDirectories(paths, purpose);
      const existing = await readStatus(paths, purpose);
      const generationId = nextGenerationId();
      const candidateRoot = generationRoot(paths.managedRoot, generationId);
      if (candidateRoot === null) {
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message: "The managed Python generation identifier was invalid.",
        });
      }
      preparing.add(generationId);
      await NodeFSP.mkdir(candidateRoot, { recursive: false, mode: 0o700 }).catch((cause) => {
        preparing.delete(generationId);
        throw new ManagedPythonEnvironmentError({
          reason: "provision-failed",
          message: "Scient could not prepare a fresh managed Python generation.",
          cause,
        });
      });

      let committed = false;
      try {
        const provisioned = await dependencies
          .provision({
            ...(input.recipe ? { recipe: input.recipe } : {}),
            ...(input.specDirectory ? { specDirectory: input.specDirectory } : {}),
            targetRoot: candidateRoot,
            interpreterRelativePath: existing?.record.active.interpreterRelativePath,
            freshInterpreter,
            toolkitIds,
            toolkitRevision: input.toolkitRevision,
            pythonVersion: input.pythonVersion,
            provisionerVersion: input.provisionerVersion,
            signal: input.signal,
            onProgress: input.onProgress,
          })
          .catch((cause) => {
            if (input.signal.aborted) {
              throw new ManagedPythonEnvironmentError({
                reason: "cancelled",
                message: "The managed Python setup was cancelled.",
                cause,
              });
            }
            throw new ManagedPythonEnvironmentError({
              reason: "provision-failed",
              message: `Scient could not provision the ${managedPurposeNoun(purpose)}.`,
              cause,
            });
          });
        if (input.signal.aborted) {
          throw new ManagedPythonEnvironmentError({
            reason: "cancelled",
            message: "The managed Python setup was cancelled.",
          });
        }

        const lexicalExecutable = executablePath(candidateRoot, provisioned.executableRelativePath);
        if (lexicalExecutable === null) {
          throw new ManagedPythonEnvironmentError({
            reason: "verification-failed",
            message: "The provisioner returned an executable outside its managed generation.",
          });
        }
        const canonicalRoot = await NodeFSP.realpath(candidateRoot).catch((cause) => {
          throw new ManagedPythonEnvironmentError({
            reason: "verification-failed",
            message: "The managed Python generation was not present after provisioning.",
            cause,
          });
        });
        const canonicalExecutable = await NodeFSP.realpath(lexicalExecutable).catch((cause) => {
          throw new ManagedPythonEnvironmentError({
            reason: "verification-failed",
            message: "The managed Python executable was not present after provisioning.",
            cause,
          });
        });
        const canonicalManagedRoot = await NodeFSP.realpath(paths.managedRoot).catch((cause) => {
          throw new ManagedPythonEnvironmentError({
            reason: "verification-failed",
            message: "The managed Python directory was not present after provisioning.",
            cause,
          });
        });
        if (
          !isContained(canonicalManagedRoot, canonicalRoot) ||
          !(await isGenerationInterpreter(
            paths.managedRoot,
            canonicalRoot,
            canonicalExecutable,
            provisioned.interpreterRelativePath,
          ))
        ) {
          throw new ManagedPythonEnvironmentError({
            reason: "verification-failed",
            message: "The managed Python executable escaped its app-owned generation.",
          });
        }

        await dependencies
          .verify({
            executable: lexicalExecutable,
            toolkitIds,
            pythonVersion: input.pythonVersion,
            signal: input.signal,
            onProgress: input.onProgress,
          })
          .catch((cause) => {
            if (input.signal.aborted) {
              throw new ManagedPythonEnvironmentError({
                reason: "cancelled",
                message: "The managed Python setup was cancelled before activation.",
                cause,
              });
            }
            throw new ManagedPythonEnvironmentError({
              reason: "verification-failed",
              message: `The ${managedPurposeNoun(purpose)} did not pass verification.`,
              cause,
            });
          });
        if (input.signal.aborted) {
          throw new ManagedPythonEnvironmentError({
            reason: "cancelled",
            message: "The managed Python setup was cancelled before activation.",
          });
        }

        const active: ManagedPythonGeneration = {
          ...(input.recipe ? { recipe: input.recipe } : {}),
          generationId,
          executableRelativePath: provisioned.executableRelativePath,
          toolkitIds,
          toolkitRevision: input.toolkitRevision,
          pythonVersion: input.pythonVersion,
          provisionerVersion: input.provisionerVersion,
          activatedAtEpochMs: now(),
          ...(provisioned.interpreterRelativePath === undefined
            ? {}
            : { interpreterRelativePath: provisioned.interpreterRelativePath }),
        };
        const record = await metadata(async () => {
          const latest = await readRecord(paths);
          const record: ManagedPythonEnvironmentRecord = {
            schemaVersion: 1,
            selection:
              latest?.selection ?? pendingSelection ?? input.selectionAfterInstall ?? "managed",
            ...(latest?.chosen === undefined ? {} : { chosen: latest.chosen }),
            active,
            previous: existing?.record.active ?? null,
          };
          await commitState(paths.statePath, record).catch((cause) => {
            throw new ManagedPythonEnvironmentError({
              reason: "activation-failed",
              message: `Scient could not activate the verified ${managedPurposeNoun(purpose)}.`,
              cause,
            });
          });
          pendingSelection = undefined;
          return record;
        });
        committed = true;
        // Usage-aware bindings collect only unreserved retired generations.
        // Other bindings retain them until startup reconciliation.
        return {
          record,
          executable: lexicalExecutable,
          available: true,
        } satisfies ManagedPythonEnvironmentStatus;
      } finally {
        preparing.delete(generationId);
        if (!committed) {
          await NodeFSP.rm(candidateRoot, { recursive: true, force: true }).catch(() => undefined);
        }
        if (committed) scheduleCollection();
      }
    });
  };

  const select = (selection: ManagedPythonSelection) =>
    metadata(async () => {
      const current = await readStatus(paths, purpose);
      if (current === null) {
        if (selection === "existing") {
          pendingSelection = selection;
          return null;
        }
        throw new ManagedPythonEnvironmentError({
          reason: "invalid-request",
          message:
            purpose === "matlab-connection"
              ? "Set up the MATLAB connection helper before selecting it."
              : "Set up Scientific Python before selecting it.",
        });
      }
      const chosen = selection === "managed";
      if (current.record.selection === selection && current.record.chosen === chosen)
        return current;
      const record = { ...current.record, selection, chosen };
      await commitState(paths.statePath, record).catch((cause) => {
        throw new ManagedPythonEnvironmentError({
          reason: "activation-failed",
          message:
            purpose === "matlab-connection"
              ? "Scient could not change the selected MATLAB connection helper."
              : "Scient could not change the selected Python environment.",
          cause,
        });
      });
      return { ...current, record } satisfies ManagedPythonEnvironmentStatus;
    });

  const remove = () =>
    serialize(async () => {
      await collection.catch(() => undefined);
      return metadata(async () => {
        if (users.size > 0)
          throw new ManagedPythonEnvironmentError({
            reason: "invalid-request",
            message: "Stop sessions using Scient-managed Python before removing it.",
          });
        const safety = await managedDirectorySafety(paths, purpose);
        if (!safety.managedPresent) return cleanupRemovals();

        const tombstone = NodePath.join(
          paths.environmentsRoot,
          `${purpose}.removing-${NodeCrypto.randomUUID()}`,
        );
        await NodeFSP.rename(paths.managedRoot, tombstone).catch((cause) => {
          throw new ManagedPythonEnvironmentError({
            reason: "remove-failed",
            message: `Scient could not prepare the ${managedPurposeNoun(purpose)} for removal.`,
            cause,
          });
        });
        await cleanupRemovals();
        return true;
      });
    });

  return {
    inspect,
    install,
    repair: (input: ManagedPythonEnvironmentInstallInput) => install(input, true),
    reconcile,
    remove,
    select,
    acquire,
    collect,
    assertUnused,
  } as const;
}
