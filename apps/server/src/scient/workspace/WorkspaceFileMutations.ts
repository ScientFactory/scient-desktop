// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
/** All manuscript namespace changes share durable native ownership and original intent receipts. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type {
  ProjectDeleteFileInput,
  ProjectDeleteFileResult,
  ProjectRenameFileInput,
  ProjectRenameFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
  ProjectListFileVersionsInput,
  ProjectListFileVersionsResult,
  ProjectDiscardFileVersionInput,
  ProjectDiscardFileVersionResult,
  ProjectFilePublicationAttention,
  ProjectResolveFileMutationInput,
  ProjectResolveFileMutationResult,
} from "@t3tools/contracts/project";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import {
  WorkspaceBinaryFileError,
  WorkspaceFilePathEscapeError,
  WorkspaceFileSystemOperationError,
  type WorkspaceFileChangedError,
  type WorkspaceFileSystemError,
  type WorkspaceFileSystem,
} from "../../workspace/WorkspaceFileSystem.ts";
import type * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { withinDeadline } from "./Deadline.ts";
import {
  bindNativeFilePublication,
  bindNativeFilePublicationParent,
  observedDirectoryBinding,
  ensureNativePrivateRetentionDirectory,
  nativeFilePublicationCapabilities,
  hasNativeFileAuthority,
  withNativeFilePublicationLease,
  removeNativeRetainedEntry,
  type NativeFileBinding,
  type NativeFilePublicationLease,
  type NativeFileLeaseBinding,
} from "./NativeFilePublication.ts";
import {
  assertPrivateRetention,
  assertRootBinding,
  bytesRevision,
  directoryIdentity,
  hostDirectoryIdentity,
  durableJson,
  fileIdentity,
  fileRevision,
  inspectGuardedFile,
  isPlainTemporaryOf,
  mutateRetainedFile,
  plainTemporaryName,
  prepareRetainedDirectory,
  publicationLeaseBindings,
  decodeRetainedRecord,
  readRetainedRecord,
  peersIntact,
  replaceByRename,
  replacesTextOnly,
  replaceableText,
  type MutationPoint,
  type RetainedRecord,
  retainedFileNames,
  retainedMutationReceipt,
  retainedStorageBytes,
  retainedPaths,
  retainedViewPath,
  sameIdentity,
  syncDirectory,
  RetainedMutationError,
  type RetainedMutationInput,
  type RetainedMutationResult,
  type RetainedMutationHooks,
} from "./RetainedFileMutation.ts";
import {
  discardFileVersion as discardKeptVersion,
  FILE_HISTORY_TOTAL_BYTES,
  isFileHistoryVersion,
  keepFileVersion,
  listFileVersions as listKeptVersions,
  moveFileHistory,
} from "./FileHistory.ts";
import {
  isNodeError,
  WorkspaceFileExistsError,
  WorkspaceFileRevisionConflictError,
  WorkspaceFileTargetChangedError,
  WorkspaceFileRecoveryRequiredError,
  WorkspaceFileMutationUnavailableError,
  WorkspaceFileMutationIntentConflictError,
} from "./WorkspaceFileErrors.ts";

const isWorkspaceFileRevisionConflictError = Schema.is(WorkspaceFileRevisionConflictError);
const isWorkspaceFileExistsError = Schema.is(WorkspaceFileExistsError);
/** By tag: the error's module imports this one, so its schema isn't ready at load. */
const isBinaryFileRefusal = (cause: unknown): cause is WorkspaceBinaryFileError =>
  typeof cause === "object" &&
  cause !== null &&
  "_tag" in cause &&
  cause._tag === "WorkspaceBinaryFileError";
const decodeRefusalRecord = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      outcome: Schema.Literal("unchanged"),
      reason: Schema.String,
    }),
  ),
);
const decodeMutationIntentRecord = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ intent: Schema.String })),
);

export interface WorkspaceWriteTargetInspection {
  readonly relativePath: string;
  readonly canonicalRelativePath: string;
  readonly traversesSymlink: boolean;
  readonly existingContents?: "absent" | "matching" | "different";
}
type WorkspaceInspectWriteTargetInput = Pick<ProjectWriteFileInput, "cwd" | "relativePath"> & {
  readonly expectedBytes?: Uint8Array;
};
export interface WorkspaceFileReadSettlement {
  readonly currentMissing: boolean;
}
export interface WorkspaceCreateBinaryFileInput {
  readonly cwd: string;
  readonly relativePath: string;
  readonly bytes: Uint8Array;
  readonly mutationId?: string;
  readonly rejectSymlinks?: true;
}
export interface WorkspaceWriteBinaryFileInput extends WorkspaceCreateBinaryFileInput {
  readonly createOnly?: true;
  readonly expectedRevision?: string;
  readonly expectedMutationEpoch?: string;
  readonly keepPreviousVersion?: true;
}
export type WorkspaceMutationError =
  | WorkspaceFileSystemError
  | WorkspaceFileTargetChangedError
  | WorkspaceFileRecoveryRequiredError
  | WorkspaceFileMutationUnavailableError
  | WorkspaceFileMutationIntentConflictError;
type MutationError = WorkspaceMutationError | WorkspacePaths.WorkspacePathsError;
export interface WorkspaceRetainedFileMethods {
  readonly prepareRetainedDirectory: (input: {
    readonly cwd: string;
    readonly retentionDirectory: string;
  }) => Effect.Effect<string, MutationError>;
  readonly replaceFileRetained: (
    input: RetainedMutationInput,
  ) => Effect.Effect<RetainedMutationResult, MutationError>;
  readonly removeFileRetained: (
    input: Omit<RetainedMutationInput, "bytes">,
  ) => Effect.Effect<RetainedMutationResult, MutationError>;
  readonly registerRetainedFileHistory: (input: {
    readonly cwd: string;
    readonly retentionDirectory: string;
  }) => Effect.Effect<void, MutationError>;
  /** At most how many folders one native lease binds for a retained write of any of
   * `relativePaths` now; writes nothing. Checked against the lease limit before a
   * group starts, so an unleaseable write is refused first. Zero without native. */
  readonly retainedWriteFolders: (input: {
    readonly cwd: string;
    readonly retentionDirectory: string;
    readonly relativePaths: ReadonlyArray<string>;
  }) => Effect.Effect<number, MutationError>;
}
export interface WorkspaceFileMutationMethods extends WorkspaceRetainedFileMethods {
  readonly inspectWriteTarget: (
    input: WorkspaceInspectWriteTargetInput,
  ) => Effect.Effect<WorkspaceWriteTargetInspection, MutationError>;
  // A save made with T3's `ifRevisions` is refused when the file no longer holds that text.
  readonly writeFile: (
    input: ProjectWriteFileInput & { readonly batchMember?: true },
  ) => Effect.Effect<ProjectWriteFileResult, MutationError | WorkspaceFileChangedError>;
  readonly renameFile: (
    input: ProjectRenameFileInput,
  ) => Effect.Effect<ProjectRenameFileResult, MutationError>;
  readonly deleteFile: (
    input: ProjectDeleteFileInput,
  ) => Effect.Effect<ProjectDeleteFileResult, MutationError>;
  readonly createBinaryFile: (
    input: WorkspaceCreateBinaryFileInput,
  ) => Effect.Effect<ProjectWriteFileResult, MutationError>;
  readonly writeBinaryFile: (input: WorkspaceWriteBinaryFileInput) => Effect.Effect<
    ProjectWriteFileResult & {
      /** With `expectedMutationEpoch`: the epoch this write alone led to, stale if others changed it. */
      readonly publicationEpoch?: string;
    },
    MutationError
  >;
  readonly listFileVersions: (
    input: ProjectListFileVersionsInput,
  ) => Effect.Effect<ProjectListFileVersionsResult, MutationError>;
  readonly discardFileVersion: (
    input: ProjectDiscardFileVersionInput,
  ) => Effect.Effect<ProjectDiscardFileVersionResult, MutationError>;
  readonly withSettledFileRead: <A, E, R>(
    input: { readonly cwd: string; readonly relativePath: string },
    read: (
      attention: ProjectFilePublicationAttention | null,
      settlement: WorkspaceFileReadSettlement,
    ) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | MutationError, R>;
  readonly withSettledWorkspaceRead: <A, E, R>(
    input: { readonly cwd: string; readonly relativePath?: string },
    read: (
      attention: ProjectFilePublicationAttention | null,
      settlement: WorkspaceFileReadSettlement,
    ) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | MutationError, R>;
  /**
   * A token every save in the app advances. One of `scope: "declared"` follows only what can reach
   * the workspace by its own path or what `watchOutsideReads` learned; ask for it only when every
   * file read is declared there. A token keeps its scope wherever it is checked.
   */
  readonly getMutationEpoch: (input: {
    readonly cwd: string;
    readonly relativePaths?: ReadonlyArray<string>;
    readonly scope?: "declared";
  }) => Effect.Effect<string, MutationError>;
  /**
   * Called before a program starts. `settle` takes every file it read, inside the workspace too
   * (`null`: unknown), and answers whether nothing it may depend on changed meanwhile: a file in
   * those folders, or which files exist anywhere. Later such changes advance the declared epoch.
   */
  readonly watchOutsideReads: (input: { readonly cwd: string }) => Effect.Effect<
    {
      readonly settle: (
        files: ReadonlyArray<string> | null,
      ) => Effect.Effect<boolean, MutationError>;
    },
    MutationError
  >;
  readonly withWorkspacePublicationFence: <A, E, R>(
    input: { readonly cwd: string; readonly expectedEpoch: string },
    commit: () => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | MutationError, R>;
  readonly resolveFileMutation: (
    input: ProjectResolveFileMutationInput,
  ) => Effect.Effect<ProjectResolveFileMutationResult, MutationError>;
}
export const revisionForBytes = bytesRevision;
const Identity = Schema.Struct({ dev: Schema.String, ino: Schema.String });
const Reference = Schema.Struct({
  version: Schema.Literal(1),
  recordDirectory: Schema.String,
  target: Schema.optionalKey(Schema.String),
  requestedPath: Schema.optionalKey(Schema.String),
  mutationId: Schema.optionalKey(Schema.String),
  intent: Schema.optionalKey(Schema.String),
});
const Review = Schema.Struct({
  version: Schema.Literal(1),
  rootPath: Schema.String,
  target: Schema.String,
  rootIdentity: Identity,
  parentIdentity: Identity,
  revision: Schema.NullOr(Schema.String),
});
const JournalHeader = Schema.Struct({
  target: Schema.optionalKey(Schema.String),
  mutationId: Schema.optionalKey(Schema.String),
  requestedPath: Schema.optionalKey(Schema.String),
});
const decodeReference = Schema.decodeUnknownSync(Schema.fromJsonString(Reference));
const decodeReview = Schema.decodeUnknownSync(Schema.fromJsonString(Review));
const decodeHeader = Schema.decodeUnknownSync(Schema.fromJsonString(JournalHeader));
type Stored = {
  directory: string;
  record: Awaited<ReturnType<typeof readRetainedRecord>> | null;
  target: string | null;
  requestedPath: string | null;
  mutationId: string;
};
const within = (root: string, target: string) => {
  const relative = NodePath.relative(root, target);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
};
/** Stands for every folder where what a build read outside its workspace is unknown. */
const ANYWHERE = "*";
/**
 * Counts every publication that makes a file name appear or disappear, in any folder. A build
 * can depend on a file it looked for and did not find, and no record names those.
 */
const NAMES = "names";
/** Marks an epoch token that follows declared reads only. */
const DECLARED = "declared:";
const isDeclared = (token: string) => token.startsWith(DECLARED);
/**
 * This process run's plain publication count, shared by every workspace file service
 * instance so their epochs agree. The nonce names the run. A workspace's declared epoch follows
 * the count at the last publication that could reach what its builds read; its other one, all.
 */
const plainRun = {
  nonce: NodeCrypto.randomUUID(),
  generation: 0,
  /** The count at the last publication under each folder, and (`directly`) right inside it. */
  folders: new Map<string, number>(),
  /** The count at the last write through a file with other names, which may be anywhere. */
  everywhere: 0,
  /** What each root's builds depend on besides it, and the count when each was learned. */
  outside: new Map<string, Map<string, number>>(),
};
/**
 * A folder by its path and its identity: one folder can have two paths (a bind mount), and a
 * path can get a new folder (a branch switch).
 */
const folderKeys = async (folder: string) => {
  const identity = await hostDirectoryIdentity(folder).catch(() => null);
  // A path alone cannot rule out a second mount on a volume without file IDs.
  return identity === null ? [ANYWHERE] : [folder, `${identity.dev}:${identity.ino}`];
};
const directly = (key: string) => (key === ANYWHERE ? key : `in ${key}`);
/** Every key a publication at `target` counts under. */
const publicationKeys = async (target: string) => {
  const parent = NodePath.dirname(target);
  const keys: string[] = [];
  for (let folder = parent; ; folder = NodePath.dirname(folder)) {
    const current = await folderKeys(folder);
    if (folder === parent) keys.push(...current.map(directly));
    keys.push(...current);
    if (NodePath.dirname(folder) === folder) return keys;
  }
};
const lastPublication = (key: string) =>
  key === ANYWHERE
    ? plainRun.generation
    : Math.max(plainRun.everywhere, plainRun.folders.get(key) ?? 0);
interface PlainStanding {
  readonly declared: boolean;
  /** Whether anything but the holder's own changes moved the epoch. */
  readonly moved: () => boolean;
  readonly generation: () => number;
  readonly through: (change: () => void) => void;
}
/** Temporary files of saves in flight in this process, which no sweep may take. */
const liveTemporaries = new Set<string>();

/** A save's temporary file is someone's leftover once untouched this long; before, it may be in use. */
const LEFTOVER_TEMPORARY_AGE_MS = 10 * 60_000;
const OLDER_RECORDS_SCAN_MS = 5_000;
const OLDER_WORK_WRITE_WAIT_MS = 30_000;
const OLDER_WORK_LIMIT_MS = 120_000;
const OLDER_WORK_READ_WAIT_MS = 5_000;
/** How many files' last saves are remembered; a forgotten one only keeps one extra copy. */
const LAST_SAVED_FILES = 1024;
/** Writing over a file holds its earlier bytes in memory, which must stay reasonable. */
const IN_PLACE_MAX_BYTES = 128n * 1024n * 1024n;

/** A plain publication failed before it could change the target. */
class PlainPublicationUnchangedError extends Schema.TaggedError<PlainPublicationUnchangedError>()(
  "PlainPublicationUnchangedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "A plain publication failed before changing its target.";
  }
}

const isPlainPublicationUnchangedError = Schema.is(PlainPublicationUnchangedError);

const isExistsError = Schema.is(WorkspaceFileExistsError);
const isRevisionConflict = Schema.is(WorkspaceFileRevisionConflictError);

const keyFor = (id: string) =>
  `mutation-${NodeCrypto.createHash("sha256").update(id).digest("hex")}`;

export type WorkspacePublicationEvent =
  | { readonly _tag: "Claimed"; readonly mutationId: string; readonly holders: number }
  | { readonly _tag: "Waiting"; readonly root: string };

export const makeWorkspaceFileMutations = Effect.fnUntraced(function* (deps: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly workspacePaths: WorkspacePaths.WorkspacePaths["Service"];
  readonly workspaceEntries: WorkspaceEntries.WorkspaceEntries["Service"];
  readonly readFile: WorkspaceFileSystem["Service"]["readFile"];
  /** Read at each use: a host can accept its helper after these methods are made. */
  readonly nativePublicationHelper?: string | undefined;
  readonly resolveRetentionStorageDirectory: () => Promise<string>;
  readonly retentionDirectoryFor: (canonicalRoot: string, parentPath: string) => Promise<string>;
  /** For plain reads only: also resolves drives whose native realpath fails. */
  readonly realpathForRead?: (target: string) => Promise<string>;
  readonly retentionLimitBytes?: number | null;
  /** Where earlier versions of overwritten files go. */
  readonly fileHistoryDirectory?: string;
  /** How long a save's temporary file stays untouched before it counts as a leftover. */
  readonly leftoverTemporaryAgeMs?: number;
  /** Only for tests of the native publication Overleaf still uses, until it is removed. */
  readonly nativeSaves?: boolean;
  readonly retainedHooks?: RetainedMutationHooks;
  /** Passive receipts never delay ownership or make publication depend on an observer. */
  readonly publicationEvents?: Queue.Enqueue<WorkspacePublicationEvent>;
  /**
   * The host's write denial for Git's own folders, checked at every resolution, including the
   * one under the mutation lock, so a link swapped in after authorization cannot reach them.
   */
  readonly isProtectedPath?: (absolutePath: string) => Promise<boolean>;
}) {
  const { workspacePaths, workspaceEntries } = deps;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const errorFor = (
    input: { cwd: string; relativePath: string },
    target: string,
    cause: unknown,
  ): WorkspaceMutationError => {
    const fields = {
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
      resolvedPath: target,
    };
    if (
      isWorkspaceFileRevisionConflictError(cause) ||
      isWorkspaceFileExistsError(cause) ||
      isBinaryFileRefusal(cause)
    )
      return cause;
    if (cause instanceof RetainedMutationError) {
      if (cause.reason === "intent")
        return new WorkspaceFileMutationIntentConflictError({
          ...fields,
          publicationOutcome: "unchanged",
        });
      if (cause.reason === "unavailable")
        return new WorkspaceFileMutationUnavailableError({
          ...fields,
          publicationOutcome: "unchanged",
          ...(cause.refusal ? { reason: cause.refusal } : {}),
        });
      if (cause.reason === "target")
        return new WorkspaceFileTargetChangedError({ ...fields, publicationOutcome: "unchanged" });
      return new WorkspaceFileRecoveryRequiredError({
        ...fields,
        recoveryId: cause.recoveryId,
        retainedPaths: [...cause.retainedPaths],
        publicationOutcome: "retained-attention",
        cause,
      });
    }
    if (isPlainPublicationUnchangedError(cause))
      return new WorkspaceFileSystemOperationError({
        ...fields,
        operationPath: target,
        operation: "atomic-write-file",
        cause: cause.cause,
        publicationOutcome: "unchanged",
      });
    return new WorkspaceFileSystemOperationError({
      ...fields,
      operationPath: target,
      operation: "retained-publication",
      cause,
    });
  };
  // Interruption may abort queued acquisition, but its finalizer waits for owned native work and leases to retire.
  const owned = <A>(
    input: { cwd: string; relativePath: string },
    target: string,
    run: (signal: AbortSignal) => Promise<A>,
  ) =>
    Effect.callback<A, WorkspaceMutationError>((resume, signal) => {
      const retired = Promise.resolve()
        .then(() => run(signal))
        .then(
          (value) => {
            resume(Effect.succeed(value));
          },
          (cause) => {
            resume(Effect.fail(errorFor(input, target, cause)));
          },
        );
      return Effect.promise(() => retired);
    });
  const helperFor = () => {
    if (!deps.nativePublicationHelper)
      throw new RetainedMutationError(
        "unavailable",
        "Native publication helper is not configured.",
        "native-capability",
      );
    return deps.nativePublicationHelper;
  };
  const preparePrivateDirectory: WorkspaceRetainedFileMethods["prepareRetainedDirectory"] = (
    input,
  ) =>
    owned({ cwd: input.cwd, relativePath: "." }, input.retentionDirectory, async () => {
      if (!NodePath.isAbsolute(input.retentionDirectory))
        throw new RetainedMutationError(
          "unavailable",
          "Host retention must use an absolute configured directory.",
          "storage",
        );
      try {
        return await ensureNativePrivateRetentionDirectory(helperFor(), input.retentionDirectory);
      } catch (cause) {
        throw new RetainedMutationError(
          "unavailable",
          "Native private retention provisioning refused before payload or namespace admission.",
          "storage",
          [],
          { cause },
        );
      }
    });
  const resolveTarget = Effect.fn("WorkspaceFileSystem.resolveMutationTarget")(function* (
    input: { cwd: string; relativePath: string },
    history = false,
    realpath: (target: string) => Promise<string> = NodeFSP.realpath,
  ) {
    const named = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const resolved = yield* Effect.tryPromise({
      try: async () => {
        const root = await realpath(input.cwd),
          requestedPath = NodePath.join(root, named.relativePath);
        let candidate = named.absolutePath;
        const missing: string[] = [];
        for (;;) {
          try {
            const canonical = await realpath(candidate),
              target = NodePath.join(canonical, ...missing);
            if (history && !within(root, target))
              return {
                root,
                target: requestedPath,
                physicalTarget: target,
                requestedPath,
                named,
                relativePath: named.relativePath,
                traversesSymlink: true,
              };
            return {
              root,
              target,
              physicalTarget: target,
              requestedPath,
              named,
              relativePath: NodePath.relative(root, target).replaceAll(NodePath.sep, "/"),
              traversesSymlink: target !== requestedPath,
            };
          } catch (e) {
            if (!isNodeError(e, "ENOENT") && !isNodeError(e, "ENOTDIR")) throw e;
            try {
              if ((await NodeFSP.lstat(candidate)).isSymbolicLink()) {
                if (history)
                  return {
                    root,
                    target: requestedPath,
                    physicalTarget: requestedPath,
                    requestedPath,
                    named,
                    relativePath: named.relativePath,
                    traversesSymlink: true,
                  };
                throw new RetainedMutationError(
                  "target",
                  "Dangling alias cannot authorize a new target.",
                  "binding",
                );
              }
            } catch (statError) {
              if (!isNodeError(statError, "ENOENT") && !isNodeError(statError, "ENOTDIR"))
                throw statError;
            }
            const parent = NodePath.dirname(candidate);
            if (parent === candidate) throw e;
            missing.unshift(NodePath.basename(candidate));
            candidate = parent;
          }
        }
      },
      catch: (cause) => errorFor(input, named.absolutePath, cause),
    });
    if (!within(resolved.root, resolved.target))
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: resolved.root,
        resolvedPath: resolved.target,
      });
    // History reads may name Git's folders; only a mutation target is denied. The path as
    // named is checked too: a `.git/config` link resolves away the `.git`.
    const isProtectedPath = deps.isProtectedPath;
    if (
      !history &&
      isProtectedPath !== undefined &&
      (yield* Effect.tryPromise({
        try: async () =>
          (await isProtectedPath(resolved.target)) ||
          (await isProtectedPath(resolved.requestedPath)),
        catch: (cause) => errorFor(input, resolved.target, cause),
      }))
    )
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: resolved.root,
        resolvedPath: resolved.target,
      });
    return resolved;
  });
  type Resolved = Effect.Success<ReturnType<typeof resolveTarget>>;
  type GuardedSnapshot = Awaited<ReturnType<typeof inspectGuardedFile>>;
  type PlainIntent = Pick<
    RetainedMutationInput,
    | "id"
    | "kind"
    | "condition"
    | "expectedRevision"
    | "bytes"
    | "guardMaxBytes"
    | "expectedMutationEpoch"
    | "executable"
  >;
  interface PlainFields {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly resolvedPath: string;
    readonly publicationOutcome: "unchanged";
  }
  const readOptional = async <A>(path: string, decode: (value: string) => A): Promise<A | null> => {
    try {
      return decode(await NodeFSP.readFile(path, "utf8"));
    } catch (e) {
      if (isNodeError(e, "ENOENT")) return null;
      throw e;
    }
  };
  /** A finished kept record: a version 2 journal at `done` with no discard under
   * way; its target, mutation id, outcome and revision never change. Anything
   * else may still change and is settled or treated as unknown. */
  const finished = (entry: Stored) =>
    entry.record?.version === 2 &&
    entry.record.phase === "done" &&
    (entry.record.discarding ?? []).length === 0;
  /** The name of a copy's view, as `retainedViewPath` makes it. */
  const viewName = (target: string, leaf: (typeof retainedFileNames)[number]) => {
    const extension = NodePath.extname(target);
    return `view-${leaf}${/^\.[a-zA-Z0-9]{1,16}$/u.test(extension) ? extension : ".txt"}`;
  };
  /** Whether a legacy discard's tombstone stands while its copy or view is still there. */
  const legacyDiscardPending = async (
    directory: string,
    target: string,
    leaf: (typeof retainedFileNames)[number],
  ) => {
    const present = (name: string) =>
      NodeFSP.lstat(NodePath.join(directory, name)).then(
        () => true,
        (e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return false;
          throw e;
        },
      );
    return (
      (await present(`discard-${leaf}.json`)) &&
      ((await present(leaf)) || (await present(viewName(target, leaf))))
    );
  };
  const removeKept = async (lease: NativeFilePublicationLease, directory: string, name: string) => {
    const path = NodePath.join(directory, name);
    await deps.retainedHooks?.removal?.("before", path);
    await removeNativeRetainedEntry(lease, directory, name);
    await deps.retainedHooks?.removal?.("after", path);
  };
  /**
   * Removes discarded copies, each before its view (a view made meanwhile is
   * then removed too, or never made), and syncs the folder. Each removal may
   * already have happened.
   */
  const removeDiscarded = async (
    lease: NativeFilePublicationLease,
    directory: string,
    target: string,
    leaves: ReadonlyArray<(typeof retainedFileNames)[number]>,
  ) => {
    for (const leaf of leaves)
      for (const name of [leaf, viewName(target, leaf)]) await removeKept(lease, directory, name);
  };
  /** Finishes a version 2 discard: its removals, then (only then) the mark goes. */
  const finishDiscard = async (
    lease: NativeFilePublicationLease,
    directory: string,
    record: RetainedRecord,
  ) => {
    if (record.version !== 2) return;
    await removeDiscarded(lease, directory, record.target, record.discarding ?? []);
    const { discarding: _, ...rest } = record;
    await durableJson(NodePath.join(directory, "record.json"), {
      ...rest,
      generation: record.generation + 1,
    });
  };
  /** Finished records already read, keyed by place with their prior stand. A finished
   * journal changes only by rename (new inode/ctime), so an unchanged stand reuses
   * the read instead of re-decoding every journal on each write. */
  const finishedRecords = new Map<string, { readonly stand: string; readonly stored: Stored }>();
  /**
   * How a record's folders and journal stand: each folder still a private
   * directory (as `assertPrivateRetention` requires), with its inode, mode and
   * times, and the journal's inode, size and times. Null when anything else.
   */
  const recordStand = async (indexed: string, directory: string) => {
    const parts: string[] = [];
    for (const folder of new Set([indexed, directory])) {
      const stat = await NodeFSP.lstat(folder, { bigint: true }).catch(() => null);
      if (
        stat === null ||
        !stat.isDirectory() ||
        (process.getuid !== undefined && stat.uid !== BigInt(process.getuid())) ||
        (HostProcess.Platform.defaultValue() !== "win32" && (stat.mode & 0o077n) !== 0n)
      )
        return null;
      parts.push(`${stat.dev}:${stat.ino}:${stat.mode}:${stat.mtimeNs}:${stat.ctimeNs}`);
    }
    const journal = await NodeFSP.lstat(NodePath.join(directory, "record.json"), {
      bigint: true,
    }).catch(() => null);
    if (journal === null || !journal.isFile()) return null;
    parts.push(`${journal.ino}:${journal.size}:${journal.mtimeNs}:${journal.ctimeNs}`);
    return parts.join("/");
  };
  const recordsIn = async (storage: string): Promise<Stored[]> => {
    let entries;
    try {
      await assertPrivateRetention(storage, deps.nativePublicationHelper);
      entries = await NodeFSP.readdir(storage, { withFileTypes: true });
    } catch (e) {
      if (isNodeError(e, "ENOENT")) return [];
      throw e;
    }
    const records: Stored[] = [];
    /** A folder that is gone holds no record: one bad record can't stop every project's reads. */
    const standing = (folder: string) =>
      assertPrivateRetention(folder, deps.nativePublicationHelper).then(
        () => true,
        (cause: unknown) => {
          if (isNodeError(cause, "ENOENT") || isNodeError(cause, "ENOTDIR")) return false;
          throw cause;
        },
      );
    const readRecord = async (entry: (typeof entries)[number]): Promise<Stored | null> => {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,100}$/u.test(entry.name)) return null;
      const indexed = NodePath.join(storage, entry.name);
      const known = finishedRecords.get(indexed);
      if (known && (await recordStand(indexed, known.stored.directory)) === known.stand) {
        return known.stored;
      }
      if (!(await standing(indexed))) return null;
      const reference = await readOptional(
        NodePath.join(indexed, "reference.json"),
        decodeReference,
      );
      const directory = reference?.recordDirectory ?? indexed;
      // A deleted folder took the referenced record with it; nothing is left to settle.
      if (!(await standing(directory))) return null;
      // Taken before the read: a change after it moves this on.
      const stand = await recordStand(indexed, directory);
      const text = await readOptional(NodePath.join(directory, "record.json"), (value) => value);
      if (text === null) {
        if (reference) {
          const refusalPath = NodePath.join(
            await deps.resolveRetentionStorageDirectory(),
            "mutation-identities",
            keyFor(reference.mutationId ?? entry.name),
            "refusal.json",
          );
          const refusal = await readOptional(refusalPath, (value) => decodeRefusalRecord(value));
          if (!refusal)
            return {
              directory,
              record: null,
              target: reference.target ?? null,
              requestedPath: reference.requestedPath ?? null,
              mutationId: reference.mutationId ?? entry.name,
            };
        }
        return null;
      }
      let record: Stored["record"] = null,
        header: typeof JournalHeader.Type = {};
      try {
        record = decodeRetainedRecord(text);
      } catch {
        try {
          header = decodeHeader(text);
        } catch {
          /* Unknown authority is explicit attention, never replay permission. */
        }
      }
      const stored: Stored = {
        directory,
        record,
        target: record?.target ?? reference?.target ?? header.target ?? null,
        requestedPath:
          record?.version === 2
            ? (record.requestedPath ?? reference?.requestedPath ?? null)
            : (reference?.requestedPath ?? header.requestedPath ?? null),
        mutationId:
          record?.version === 2
            ? record.mutationId
            : (reference?.mutationId ?? header.mutationId ?? entry.name),
      };
      if (stand !== null && finished(stored)) finishedRecords.set(indexed, { stand, stored });
      else finishedRecords.delete(indexed);
      return stored;
    };
    // Fresh checks on both sides of ownership, with bounded independent reads instead of serial round trips.
    const batchSize = HostProcess.Platform.defaultValue() === "win32" ? 1 : 16;
    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const batch = await Promise.allSettled(
        entries.slice(offset, offset + batchSize).map(readRecord),
      );
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason;
        if (result.value !== null) records.push(result.value);
      }
    }
    return records;
  };
  const allRecords = async (): Promise<Stored[]> => {
    let parents;
    try {
      await assertPrivateRetention(
        await deps.resolveRetentionStorageDirectory(),
        deps.nativePublicationHelper,
      );
      parents = await NodeFSP.readdir(await deps.resolveRetentionStorageDirectory(), {
        withFileTypes: true,
      });
    } catch (e) {
      if (isNodeError(e, "ENOENT")) return [];
      throw e;
    }
    const records: Stored[] = [];
    for (const parent of parents)
      if (
        parent.isDirectory() &&
        (/^\d+-\d+$/u.test(parent.name) || parent.name === "mutation-identities")
      )
        records.push(
          ...(await recordsIn(
            NodePath.join(await deps.resolveRetentionStorageDirectory(), parent.name),
          )),
        );
    return [...new Map(records.map((record) => [record.directory, record])).values()];
  };
  const retainedTreeBytes = async (path: string): Promise<number> => {
    let stat;
    try {
      stat = await NodeFSP.lstat(path);
    } catch (cause) {
      if (isNodeError(cause, "ENOENT")) return 0;
      throw cause;
    }
    let bytes = stat.size;
    if (stat.isDirectory()) {
      for (const name of await NodeFSP.readdir(path))
        bytes += await retainedTreeBytes(NodePath.join(path, name));
    }
    return bytes; // Admission observation, not a hard filesystem quota against later outside writes.
  };
  const isForTarget = (entry: Stored, resolved: Resolved) =>
    entry.target === null ||
    entry.target === resolved.target ||
    entry.requestedPath === resolved.requestedPath ||
    (entry.record?.version === 2 && entry.record.destination === resolved.target);
  const forTarget = (records: ReadonlyArray<Stored>, resolved: Resolved) =>
    records.filter((entry) => isForTarget(entry, resolved));
  const nearestParent = async (root: string, target: string) => {
    let parent = NodePath.dirname(target);
    for (;;) {
      try {
        if ((await NodeFSP.realpath(parent)) !== parent)
          throw new RetainedMutationError(
            "target",
            "Canonical publication parent changed.",
            "parent-binding",
          );
        // A structural sync may leave an ordinary file where an old directory stood.
        // Bind its containing directory so settled reads can prove the child absent.
        if ((await NodeFSP.lstat(parent)).isFile() && parent !== root && within(root, parent)) {
          parent = NodePath.dirname(parent);
          continue;
        }
        await directoryIdentity(parent, deps.nativePublicationHelper);
        return bindNativeFilePublicationParent(helperFor(), root, NodePath.relative(root, parent));
      } catch (e) {
        if (!isNodeError(e, "ENOENT") && !isNodeError(e, "ENOTDIR")) throw e;
        if (parent === root || !within(root, parent)) throw e;
        parent = NodePath.dirname(parent);
      }
    }
  };
  const validBinding = async (binding: NativeFileBinding, directory: string) => {
    try {
      const fresh = await bindNativeFilePublication(helperFor(), {
        rootPath: binding.rootPath,
        parentRelativePath: binding.parentRelativePath,
        recordPath: directory,
      });
      return (
        sameIdentity(fresh.rootIdentity, binding.rootIdentity) &&
        sameIdentity(fresh.parentIdentity, binding.parentIdentity) &&
        sameIdentity(fresh.recordIdentity, binding.recordIdentity)
      );
    } catch {
      return false;
    }
  };
  /** Lease for kept-record work: hold a folder exclusively only when work may change
   * it (unfinished records, plus finished ones `writesFinished` names). Read-only
   * finished records and view-only adds are not held, so the lease does not grow
   * with every record ever kept past the 256-folder native limit. */
  const bindingsFor = async (
    base: ReadonlyArray<NativeFileLeaseBinding>,
    records: ReadonlyArray<Stored>,
    writesFinished: (entry: Stored) => boolean,
  ) => {
    const bindings: NativeFileLeaseBinding[] = [...base];
    const privateDirectories: string[] = [];
    for (const entry of records) {
      const { directory, record } = entry;
      if (finished(entry) && !writesFinished(entry)) continue;
      // Private records are also mutation parents: journal fsync, compensation, views and tombstones stay owned.
      privateDirectories.push(directory);
      if (record?.version !== 2 || record.phase === "done") continue;
      if (record.binding && (await validBinding(record.binding, directory)))
        bindings.push(record.binding);
      if (record.destinationBinding && (await validBinding(record.destinationBinding, directory)))
        bindings.push(record.destinationBinding);
    }
    return publicationLeaseBindings(helperFor(), bindings, privateDirectories);
  };
  /** Finishes every unfinished record; whether there was one (the records then changed). */
  const settle = async (
    records: ReadonlyArray<Stored>,
    lease: NativeFilePublicationLease,
    skipDirectory?: string,
  ) => {
    let settled = false;
    for (const { directory, record, mutationId } of records) {
      if (!record || directory === skipDirectory) continue;
      if (record.version === 1) {
        // A legacy discard leaves a durable tombstone (`discard-<copy>.json`) before
        // its removals: one a crash interrupted is finished here, under this lease.
        // A removal that fails stays for the next settlement or an explicit discard
        // (the copy stays listed): it never fails the work that found it.
        try {
          const pending: (typeof retainedFileNames)[number][] = [];
          for (const leaf of retainedFileNames)
            if (await legacyDiscardPending(directory, record.target, leaf)) pending.push(leaf);
          if (pending.length > 0) {
            settled = true;
            await removeDiscarded(lease, directory, record.target, pending);
          }
        } catch {
          settled = true;
        }
        continue;
      }
      if (record.phase === "done") {
        // A discard a crash interrupted: this lease holds the record, so finish it.
        // As above, one that fails stays marked (and listed) for a later try.
        if ((record.discarding ?? []).length > 0) {
          settled = true;
          await finishDiscard(lease, directory, record).catch(() => undefined);
        }
        continue;
      }
      settled = true;
      if (
        !record.binding ||
        !(await validBinding(record.binding, directory)) ||
        (record.destinationBinding && !(await validBinding(record.destinationBinding, directory)))
      ) {
        await durableJson(NodePath.join(directory, "record.json"), {
          ...record,
          phase: "done",
          outcome: "attention",
          failure: "target",
          generation: record.generation + 1,
        });
        continue;
      }
      try {
        await mutateRetainedFile(
          {
            cwd: record.binding.rootPath,
            relativePath: NodePath.relative(record.binding.rootPath, record.target),
            retentionDirectory: NodePath.dirname(directory),
            id: NodePath.basename(directory),
            mutationId,
            expectedRevision: record.expected,
            nativePublicationHelper: helperFor(),
            kind: record.kind,
            condition: record.condition,
            executable: record.executable,
            ...(record.guardMaxBytes === null ? {} : { guardMaxBytes: record.guardMaxBytes }),
            ...(record.peerGuards ? { peerGuards: record.peerGuards } : {}),
            ...(record.expectedMutationEpoch === undefined
              ? {}
              : { expectedMutationEpoch: record.expectedMutationEpoch }),
            ...(record.destination === null ? {} : { destination: record.destination }),
            ...(record.visibleRetentionPath === null
              ? {}
              : { visibleRetentionPath: record.visibleRetentionPath }),
            binding: record.binding,
            ...(record.destinationBinding ? { destinationBinding: record.destinationBinding } : {}),
            lease,
          },
          record.target,
        );
      } catch {
        const current = await readRetainedRecord(directory, deps.nativePublicationHelper);
        if (current.version === 2 && current.phase !== "done")
          await durableJson(NodePath.join(directory, "record.json"), {
            ...current,
            phase: "done",
            outcome: "attention",
            failure: "recovery",
            generation: current.generation + 1,
          });
      }
    }
    return settled;
  };
  const withOwnership = async <A>(
    base: ReadonlyArray<NativeFileLeaseBinding>,
    discover: () => Promise<Stored[]>,
    body: (records: Stored[], lease: NativeFilePublicationLease) => Promise<A>,
    signal: AbortSignal,
    writesFinished: (entry: Stored) => boolean,
  ) => {
    for (;;) {
      const before = await discover(),
        bindings = await bindingsFor(base, before, writesFinished);
      const held = new Set(
        bindings
          .filter((binding) => binding.mode === "exclusive")
          .map((binding) => `${binding.parentIdentity.dev}:${binding.parentIdentity.ino}`),
      );
      const result = await withNativeFilePublicationLease(
        helperFor(),
        bindings,
        async (lease) => {
          const records = await discover(),
            required = await bindingsFor(base, records, writesFinished);
          if (
            required.some(
              (binding) =>
                binding.mode === "exclusive" &&
                !held.has(`${binding.parentIdentity.dev}:${binding.parentIdentity.ino}`),
            )
          )
            return { reacquire: true as const };
          return { reacquire: false as const, value: await body(records, lease) };
        },
        { mode: "shared", signal },
      );
      if (!result.reacquire) return result.value;
      if (signal.aborted)
        throw new RetainedMutationError(
          "unavailable",
          "Publication acquisition cancelled before namespace work.",
          "cancelled",
        );
    }
  };
  const reviewed = async (entry: Stored, resolved: Resolved) => {
    const review = await readOptional(NodePath.join(entry.directory, "review.json"), decodeReview);
    if (!review) return false;
    try {
      const parent = await nearestParent(resolved.root, resolved.target);
      return (
        review.rootPath === resolved.root &&
        review.target === resolved.target &&
        sameIdentity(review.rootIdentity, parent.rootIdentity) &&
        sameIdentity(review.parentIdentity, parent.parentIdentity)
      );
    } catch {
      return false;
    }
  };
  const requiresAttention = (entry: Stored) => {
    const record = entry.record;
    if (
      !record ||
      record.version === 1 ||
      record.phase !== "done" ||
      record.sourceMutation === undefined
    )
      return true;
    // A completed receipt grants no permission to mutate or reapply its old binding.
    // Older successful creates linked the stage, and mount device IDs may change;
    // neither makes a retired success an unresolved operation. Fresh publications
    // still qualify today's binding and bytes, and modern creates isolate writers.
    return !(
      (record.outcome === "done" && record.failure === null) ||
      (record.outcome === "skipped" && record.sourceMutation === false)
    );
  };
  const bindingCurrent = async (binding: NativeFileLeaseBinding) => {
    const parentPath = NodePath.join(binding.rootPath, binding.parentRelativePath);
    try {
      return (
        (await NodeFSP.realpath(binding.rootPath)) === binding.rootPath &&
        (await NodeFSP.realpath(parentPath)) === parentPath &&
        sameIdentity(
          await directoryIdentity(binding.rootPath, deps.nativePublicationHelper),
          binding.rootIdentity,
        ) &&
        sameIdentity(
          await directoryIdentity(parentPath, deps.nativePublicationHelper),
          binding.parentIdentity,
        )
      );
    } catch {
      return false;
    }
  };
  const ordinaryParents = async (root: string, target: string) => {
    let parent = root;
    for (const name of NodePath.relative(root, NodePath.dirname(target))
      .split(NodePath.sep)
      .filter(Boolean)) {
      parent = NodePath.join(parent, name);
      const stat = await NodeFSP.lstat(parent).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return null;
        throw cause;
      });
      if (!stat) return true;
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
    return true;
  };
  const proveMissing = async (
    resolved: Resolved,
    rootBinding: NativeFileLeaseBinding,
    capturedParent: NativeFileLeaseBinding | null,
  ) => {
    if (
      !capturedParent ||
      resolved.traversesSymlink ||
      resolved.target !== resolved.requestedPath ||
      !hasNativeFileAuthority(await nativeFilePublicationCapabilities(helperFor()))
    )
      return false;
    try {
      if (
        !(await bindingCurrent(rootBinding)) ||
        !(await bindingCurrent(capturedParent)) ||
        !(await ordinaryParents(resolved.root, resolved.requestedPath))
      )
        return false;
      const absent = async () =>
        NodeFSP.lstat(resolved.requestedPath).then(
          () => false,
          (cause: NodeJS.ErrnoException) => {
            if (cause.code === "ENOENT") return true;
            throw cause;
          },
        );
      if (!(await absent())) return false;
      const currentParent = await nearestParent(resolved.root, resolved.requestedPath);
      if (
        !sameIdentity(currentParent.rootIdentity, capturedParent.rootIdentity) ||
        !sameIdentity(currentParent.parentIdentity, capturedParent.parentIdentity) ||
        currentParent.parentRelativePath !== capturedParent.parentRelativePath
      )
        return false;
      return (
        (await absent()) &&
        (await ordinaryParents(resolved.root, resolved.requestedPath)) &&
        (await bindingCurrent(capturedParent)) &&
        (await bindingCurrent(rootBinding))
      );
    } catch {
      return false;
    }
  };
  const attentionFor = async (
    records: ReadonlyArray<Stored>,
    resolved: Resolved,
  ): Promise<ProjectFilePublicationAttention | null> => {
    const unresolved: Stored[] = [];
    for (const entry of forTarget(records, resolved))
      if ((await requiresAttention(entry)) && !(await reviewed(entry, resolved)))
        unresolved.push(entry);
    const first = unresolved[0];
    if (!first) return null;
    const paths: string[] = [];
    for (const entry of unresolved)
      for (const path of await retainedPaths(entry.directory))
        paths.push(
          await retainedViewPath(
            entry.directory,
            NodePath.basename(path) as (typeof retainedFileNames)[number],
            entry.target ?? resolved.target,
            deps.nativePublicationHelper,
          ),
        );
    return {
      recoveryId: first.mutationId,
      mutationId: first.mutationId,
      retainedPaths: paths,
      message:
        "This retired publication requires explicit acceptance of the displayed current revision. Retained versions remain available.",
    };
  };
  const withParent = async <A>(
    resolved: Resolved,
    body: (
      records: Stored[],
      lease: NativeFilePublicationLease,
      rootBinding: NativeFileLeaseBinding,
      parentBinding: NativeFileLeaseBinding | null,
    ) => Promise<A>,
    signal: AbortSignal,
    /** The finished records the body changes (see `bindingsFor`). */
    writesFinished: (entry: Stored) => boolean,
  ) => {
    const binding = await observedDirectoryBinding(helperFor(), resolved.root),
      parent = await nearestParent(resolved.root, resolved.requestedPath).catch(() => null);
    const discover = async () => forTarget(await allRecords(), resolved);
    return withOwnership(
      [
        { ...binding, mode: "exclusive" },
        ...(parent ? [{ ...parent, mode: "exclusive" as const }] : []),
      ],
      discover,
      async (records, lease) => {
        if (!(await bindingCurrent(binding)))
          throw new RetainedMutationError(
            "target",
            "Current root authority changed while waiting for ownership.",
            "root-binding",
          );
        // The lease keeps others' records as they are: only settlement changes them.
        const settled = await settle(records, lease);
        return body(settled ? await discover() : records, lease, binding, parent);
      },
      signal,
      writesFinished,
    );
  };
  const ensureParents = async (
    root: string,
    target: string,
    identityBinding: NativeFileLeaseBinding,
    admissionBinding: NativeFileLeaseBinding,
    signal: AbortSignal,
  ) => {
    const wanted = NodePath.dirname(target);
    for (;;) {
      const parent = await nearestParent(root, target),
        current = NodePath.join(root, parent.parentRelativePath);
      if (current === wanted) return;
      const name = NodePath.relative(current, wanted).split(NodePath.sep)[0]!;
      const bindings = await publicationLeaseBindings(helperFor(), [parent, identityBinding]);
      await withNativeFilePublicationLease(
        helperFor(),
        bindings,
        async (lease) => {
          if (
            !(await bindingCurrent(admissionBinding)) ||
            !sameIdentity(parent.rootIdentity, admissionBinding.rootIdentity)
          )
            throw new RetainedMutationError(
              "target",
              "Directory preparation cannot rebind admitted root or parent authority.",
              "parent-binding",
            );
          const rootCapabilities = await nativeFilePublicationCapabilities(helperFor(), root);
          const parentCapabilities = await nativeFilePublicationCapabilities(helperFor(), current);
          if (
            !hasNativeFileAuthority(rootCapabilities) ||
            !rootCapabilities.publicationLease ||
            !rootCapabilities.exclusiveMove ||
            !rootCapabilities.exclusiveLink ||
            !hasNativeFileAuthority(parentCapabilities) ||
            !parentCapabilities.publicationLease ||
            !parentCapabilities.exclusiveMove ||
            !parentCapabilities.exclusiveLink
          )
            throw new RetainedMutationError(
              "unavailable",
              "Fresh native directory-preparation qualification failed before mkdir.",
              "parent-binding",
            );
          const reply = await lease.runDirectory({ binding: parent, operation: "mkdir", name });
          if (
            reply.outcome !== "applied" ||
            reply.code !== 0 ||
            Object.values(reply.flush).some((code) => code > 0)
          ) {
            const directory = NodePath.join(current, name);
            // Another first-party actor may already have created this exact canonical directory.
            if (reply.outcome !== "unchanged" || (await NodeFSP.realpath(directory)) !== directory)
              throw new RetainedMutationError(
                "target",
                "Native workspace parent creation refused.",
                "parent-binding",
              );
            await directoryIdentity(directory, deps.nativePublicationHelper);
          }
        },
        { mode: "exclusive", signal },
      );
    }
  };
  // Plain publication retains no previous version and is the fallback without native authority or
  // atomic native create support. Overleaf retention always requires native publication; ordinary
  // revision/identity checks and flushed temporary writes still apply.
  /**
   * The returned call goes right before the change, from where every earlier epoch of a workspace
   * it reaches is stale, and right after it: a build elsewhere that started in between may have
   * read the old bytes.
   */
  const plainPublication = async (
    targets: ReadonlyArray<string>,
    /** `changesNames`: anything but new contents in a file that stays. */
    { changesNames }: { readonly changesNames: boolean },
  ) => {
    const keys = new Set((await Promise.all(targets.map(publicationKeys))).flat());
    if (changesNames) keys.add(NAMES);
    /** `everywhere`: the change reaches folders nobody can name. */
    return ({ everywhere = false } = {}) => {
      plainRun.generation += 1;
      for (const key of keys) plainRun.folders.set(key, plainRun.generation);
      if (everywhere || keys.has(ANYWHERE)) plainRun.everywhere = plainRun.generation;
    };
  };
  /**
   * The count `root`'s epoch stands at. The holder makes its own changes `through` it, so it
   * follows those alone: once anything else moves the epoch it stays behind, and so does any
   * token made from it. A build's inputs may then have changed too.
   */
  const plainStanding = async (root: string, declared: boolean): Promise<PlainStanding> => {
    const keys = declared ? await folderKeys(root) : [];
    // No wait in here, so nothing lands between a comparison and the change after it.
    const latest = () => {
      if (!declared) return plainRun.generation;
      let count = Math.max(...keys.map(lastPublication));
      for (const [key, learned] of plainRun.outside.get(root) ?? []) {
        const published = lastPublication(key);
        if (published > learned) count = Math.max(count, published);
      }
      return count;
    };
    let generation = latest();
    const moved = () => latest() !== generation;
    return {
      declared,
      moved,
      generation: () => generation,
      through: (change: () => void) => {
        const alone = !moved();
        change();
        if (alone) generation = latest();
      },
    };
  };
  const watchOutsideReads: WorkspaceFileMutationMethods["watchOutsideReads"] = Effect.fn(
    "WorkspaceFileSystem.watchOutsideReads",
  )(function* (input) {
    const started = plainRun.generation;
    const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
    const settle = async (files: ReadonlyArray<string> | null) => {
      const root = await NodeFSP.realpath(normalized);
      const folders = new Set<string>();
      /** A linked file is read where it is; its neighbors by name are where it was named. */
      const locate = async (file: string) => {
        const named = await NodeFSP.realpath(NodePath.dirname(file)).catch(() => ANYWHERE);
        folders.add(named);
        folders.add(await NodeFSP.realpath(file).then(NodePath.dirname, () => named));
      };
      if (files === null) folders.add(ANYWHERE);
      else {
        // The recorder includes distribution files and can be much larger than the evidence cap.
        const inputs = [...new Set(files)];
        const batchSize = 16;
        for (let start = 0; start < inputs.length; start += batchSize) {
          await Promise.all(inputs.slice(start, start + batchSize).map(locate));
          if (folders.has(ANYWHERE)) break;
        }
      }
      const keys = [NAMES];
      for (const folder of folders)
        if (folder === ANYWHERE) keys.push(ANYWHERE);
        // One inside the workspace can have a second path outside it (a bind mount).
        else keys.push(...(await folderKeys(folder)).map(directly));
      // No wait from here on, so a save lands either in this answer or in the root's epoch.
      const learned = plainRun.outside.get(root) ?? new Map<string, number>();
      plainRun.outside.set(root, learned);
      for (const key of keys) if (!learned.has(key)) learned.set(key, plainRun.generation);
      return keys.every((key) => lastPublication(key) <= started);
    };
    return {
      settle: (files) =>
        Effect.tryPromise({
          try: () => settle(files),
          catch: (cause) => errorFor({ cwd: input.cwd, relativePath: "." }, normalized, cause),
        }),
    };
  });
  /**
   * Plain hosts always name this process run, so no epoch from an earlier run (even one
   * captured before any plain save) is accepted again after a restart. Native hosts add it
   * only once this run has published plainly, keeping their epochs stable across restarts.
   */
  const plainEpochComponent = (standing: PlainStanding, alwaysNameRun = false) => {
    const generation = standing.generation();
    return generation === 0 && !alwaysNameRun ? "" : `plain:${plainRun.nonce}:${generation}\n`;
  };
  const epochToken = (standing: PlainStanding, digest: string) =>
    standing.declared ? `${DECLARED}${digest}` : digest;
  /** Mutation ids of plain operations in flight: their intent and how many requests hold it. */
  const plainClaims = new Map<string, { readonly fingerprint: string; holders: number }>();
  const intentConflict = (id: string) =>
    new RetainedMutationError(
      "intent",
      "Mutation identity was reused for a changed target, condition or bytes.",
      id,
    );
  /** Refuses an id held in flight for a different intent. */
  const assertUnclaimed = (id: string, fingerprint: string) => {
    const held = plainClaims.get(id);
    if (held !== undefined && held.fingerprint !== fingerprint) throw intentConflict(id);
  };
  /**
   * Claims an id for one intent until every request holding it (an original and its
   * retries) has ended; a different intent using it meanwhile is refused.
   */
  const claimPlain = (id: string, fingerprint: string) => {
    assertUnclaimed(id, fingerprint);
    const held = plainClaims.get(id) ?? { fingerprint, holders: 0 };
    held.holders += 1;
    plainClaims.set(id, held);
    if (deps.publicationEvents)
      Queue.offerUnsafe(deps.publicationEvents, {
        _tag: "Claimed",
        mutationId: id,
        holders: held.holders,
      });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.holders -= 1;
      if (held.holders === 0 && plainClaims.get(id) === held) plainClaims.delete(id);
    };
  };
  const plainReceipts = new Map<
    string,
    { readonly fingerprint: string; readonly result: RetainedMutationResult }
  >();
  const plainFingerprint = (resolved: Resolved, intent: PlainIntent) =>
    JSON.stringify({
      root: resolved.root,
      target: resolved.target,
      requestedPath: resolved.requestedPath,
      kind: intent.kind,
      condition: intent.condition,
      expected: intent.expectedRevision,
      desired: intent.bytes == null ? null : bytesRevision(intent.bytes),
      executable: intent.executable ?? false,
      guardMaxBytes: intent.guardMaxBytes ?? null,
      expectedMutationEpoch: intent.expectedMutationEpoch ?? null,
    });
  const fingerprintOf = (intent: Readonly<Record<string, unknown>>) => JSON.stringify(intent);
  /** A retried intent replays its receipt; its identity cannot be reused for another change. */
  const replayPlain = (id: string, fingerprint: string) => {
    const stored = plainReceipts.get(id);
    if (stored === undefined) return undefined;
    if (stored.fingerprint !== fingerprint)
      throw new RetainedMutationError(
        "intent",
        "Mutation identity was reused for a changed target, condition or bytes.",
        id,
      );
    return stored.result;
  };
  const rememberPlain = (id: string, fingerprint: string, result: RetainedMutationResult) => {
    plainReceipts.delete(id);
    plainReceipts.set(id, { fingerprint, result });
    if (plainReceipts.size > 512) plainReceipts.delete(plainReceipts.keys().next().value!);
  };
  /** A native move or delete cannot reuse an identity a plain publication already answered. */
  const refuseIdentityClaimedPlainly = (
    input: { cwd: string; relativePath: string },
    target: string,
    id: string,
  ) =>
    plainReceipts.has(id) || plainClaims.has(id)
      ? Effect.fail(
          errorFor(
            input,
            target,
            new RetainedMutationError(
              "intent",
              "Mutation identity was reused for a changed target, condition or bytes.",
              id,
            ),
          ),
        )
      : Effect.void;
  /**
   * A publishing call failed: return if the desired bytes are in place, report a known
   * refusal if the target is exactly as before, and otherwise keep the outcome unknown.
   */
  const settlePublicationFailure = async (
    target: string,
    desired: string,
    before: GuardedSnapshot,
    cause: unknown,
  ) => {
    let current: GuardedSnapshot;
    try {
      current = await inspectGuardedFile(target, undefined, deps.nativePublicationHelper);
    } catch {
      throw cause;
    }
    if (current?.revision === desired) return;
    if (
      before === null
        ? current === null
        : current !== null &&
          sameIdentity(current.identity, before.identity) &&
          current.revision === before.revision
    )
      throw new PlainPublicationUnchangedError({ cause });
    throw cause;
  };
  const publishPlainly = async (
    resolved: Resolved,
    intent: PlainIntent,
    snapshot: GuardedSnapshot,
    fields: PlainFields,
    /** Where the epoch this write was admitted at stands. */
    standing: PlainStanding | null,
    published: () => Promise<void>,
  ) => {
    if (intent.bytes == null)
      throw new RetainedMutationError("unavailable", "A plain publication needs bytes.", intent.id);
    const bytes = intent.bytes,
      desired = bytesRevision(bytes);
    // Until the publishing call the target is untouched, so a failure is a known refusal.
    const beforeChange = beforePublication;
    const directory = NodePath.dirname(resolved.target);
    const folderUnchanged = async () => {
      if ((await beforeChange(() => NodeFSP.realpath(directory))) !== directory)
        throw new RetainedMutationError(
          "target",
          "The target folder changed before a plain publication.",
          intent.id,
        );
    };
    await beforeChange(() => NodeFSP.mkdir(directory, { recursive: true }));
    await folderUnchanged();
    const exclusive = intent.kind === "create" || intent.condition === "absent";
    const replaced = snapshot ? await beforeChange(() => NodeFSP.stat(resolved.target)) : null;
    const publication = await beforeChange(() =>
      plainPublication([resolved.target], { changesNames: exclusive || !snapshot }),
    );
    let publishing = false,
      everywhere = false;
    const advance = () => {
      if (standing) standing.through(() => publication({ everywhere }));
      else publication({ everywhere });
    };
    /** Goes right before the target may change: what these bytes were made from may be stale. */
    const stillAdmitted = () => {
      if (standing?.moved()) throw epochMoved(intent.id);
    };
    const mode = replaced ? Number(replaced.mode) & 0o7777 : intent.executable ? 0o777 : 0o666;
    await sweepTemporaries(resolved.target);
    const temporary = NodePath.join(
      directory,
      plainTemporaryName(NodePath.basename(resolved.target)),
    );
    liveTemporaries.add(temporary);
    try {
      // A replacement that can't be made yet is no failure: the file may still take the bytes.
      let refused: unknown =
        replaced && replaced.nlink > 1
          ? Object.assign(new Error("A replacement would leave the file's other names behind."), {
              code: "EMLINK",
            })
          : null;
      await beforeChange(async () => {
        const handle = await NodeFSP.open(temporary, "wx", mode);
        try {
          await handle.writeFile(bytes);
          if (snapshot && HostProcess.Platform.defaultValue() !== "win32") await handle.chmod(mode);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }).catch((cause: unknown) => {
        const stage = isPlainPublicationUnchangedError(cause) ? cause.cause : cause;
        if (exclusive || !snapshot || !replacementRefused(stage)) throw cause;
        refused ??= stage;
      });
      // Narrow the window for another program: check the folder and guarded bytes again last.
      await folderUnchanged();
      if (intent.condition === "revision" && snapshot) {
        const now = await beforeChange(() =>
          inspectGuardedFile(resolved.target, intent.guardMaxBytes, deps.nativePublicationHelper),
        );
        if (now === null || !sameIdentity(now.identity, snapshot.identity))
          throw new RetainedMutationError(
            "target",
            "The guarded target changed before a plain publication.",
            intent.id,
          );
        if (now.revision !== snapshot.revision)
          throw new WorkspaceFileRevisionConflictError({
            ...fields,
            currentRevision:
              intent.guardMaxBytes === undefined ? now.revision : now.leadingRevision,
          });
      }
      if (snapshot && !exclusive)
        await beforeChange(() =>
          keepEarlierVersion(resolved.target, snapshot, intent.guardMaxBytes),
        );
      stillAdmitted();
      // From here the target may change, so every epoch captured earlier is stale.
      publishing = true;
      advance();
      if (!exclusive) {
        try {
          if (refused !== null) throw refused;
          // Checked before each try, since a held file can keep this waiting.
          await replaceByRename(temporary, resolved.target, async (from, to) => {
            if (intent.condition === "revision" && snapshot) {
              const now = await inspectGuardedFile(
                resolved.target,
                intent.guardMaxBytes,
                deps.nativePublicationHelper,
              );
              if (now?.revision !== snapshot.revision)
                throw new RetainedMutationError("target", "The file changed.", intent.id);
            }
            stillAdmitted();
            return NodeFSP.rename(from, to);
          });
        } catch (cause) {
          try {
            if (!snapshot || !replacementRefused(cause)) throw cause;
            await writeOverInPlace(resolved.target, bytes, snapshot, intent, cause, (linked) => {
              stillAdmitted();
              if (!linked) return;
              everywhere = true;
              advance();
            });
          } catch (failure) {
            await settlePublicationFailure(resolved.target, desired, snapshot, failure);
          }
        }
      } else {
        try {
          await NodeFSP.link(temporary, resolved.target);
        } catch (cause) {
          if (isNodeError(cause, "EEXIST")) throw new WorkspaceFileExistsError(fields);
          if (linkUnsupported(cause)) {
            // Inputs may have changed while the volume was refusing the link.
            stillAdmitted();
            await writeExclusivelyInPlace(resolved.target, bytes, mode, fields);
          } else await settlePublicationFailure(resolved.target, desired, null, cause);
        }
      }
    } finally {
      if (publishing) advance();
      await NodeFSP.rm(temporary, { force: true }).catch(() => swept.delete(resolved.target));
      liveTemporaries.delete(temporary);
    }
    lastSaved.delete(resolved.target);
    lastSaved.set(resolved.target, desired);
    for (const oldest of lastSaved.keys()) {
      if (lastSaved.size <= LAST_SAVED_FILES) break;
      lastSaved.delete(oldest);
    }
    await published();
    await syncDirectory(directory);
  };
  /** A program holding the file, a folder refusing new files, or other names for the file. */
  const replacementRefused = (cause: unknown) =>
    ["EPERM", "EACCES", "EBUSY", "EMLINK"].some((code) => isNodeError(cause, code));
  /** What Scient last wrote to each file, which tells its own autosaves from outside changes. */
  const lastSaved = new Map<string, string>();
  /** Targets whose folder was swept; leftovers only come from an earlier run or a failed removal. */
  const swept = new Set<string>();
  /**
   * Removes temporary files a killed save left beside `target`, by this release or an earlier
   * one. Bytes that differ from the file stay unless its history took them: they may be the only
   * copy of text that never reached it. One changed recently may be another process's save.
   */
  const sweepTemporaries = async (target: string) => {
    if (swept.has(target)) return;
    swept.add(target);
    if (swept.size > LAST_SAVED_FILES) swept.delete(swept.values().next().value!);
    const directory = NodePath.dirname(target),
      basename = NodePath.basename(target);
    try {
      const now = await runPromise(Clock.currentTimeMillis);
      for (const name of await NodeFSP.readdir(directory)) {
        const path = NodePath.join(directory, name);
        if (!isPlainTemporaryOf(name, basename) || liveTemporaries.has(path)) continue;
        const stat = await NodeFSP.lstat(path);
        if (!stat.isFile()) continue;
        if (now - stat.mtimeMs < (deps.leftoverTemporaryAgeMs ?? LEFTOVER_TEMPORARY_AGE_MS)) {
          swept.delete(target);
          continue;
        }
        const revision = stat.size === 0 ? null : await fileRevision(path);
        if (revision !== null && revision !== (await fileRevision(target))) {
          const kept =
            deps.fileHistoryDirectory !== undefined &&
            (await keepFileVersion({
              directory: deps.fileHistoryDirectory,
              target,
              source: path,
              revision,
              ownSave: false,
              now: Math.floor(stat.mtimeMs),
            }));
          if (!kept) continue;
        }
        await NodeFSP.unlink(path);
      }
    } catch (cause) {
      swept.delete(target);
      await runPromise(Effect.logWarning("Could not tidy a save's leftover temporary file", cause));
    }
  };
  /**
   * Scient's own autosave can go without a copy, since the person's text is in the editor.
   * Text from anywhere else is only replaced once it is safely in the history.
   */
  const keepEarlierVersion = async (
    target: string,
    snapshot: NonNullable<GuardedSnapshot>,
    guardMaxBytes: number | undefined,
    { always = false } = {},
  ) => {
    const directory = deps.fileHistoryDirectory;
    if (directory === undefined) return;
    let ownSave = false;
    try {
      const whole = guardMaxBytes === undefined || snapshot.byteLength <= guardMaxBytes;
      const revision = whole ? snapshot.revision : await fileRevision(target);
      if (revision === null) return;
      ownSave = !always && lastSaved.get(target) === revision;
      await keepFileVersion({
        directory,
        target,
        revision,
        ownSave,
        now: await runPromise(Clock.currentTimeMillis),
      });
      if (!ownSave && (await NodeFSP.stat(target)).size > FILE_HISTORY_TOTAL_BYTES)
        throw new Error("This file is too large to keep a copy of before replacing it.");
    } catch (cause) {
      if (!ownSave) throw cause;
      await runPromise(Effect.logWarning("Could not keep a file's earlier version", cause));
    }
  };
  /** A kept copy must outlive a power loss before the original changes; it is Scient's own. */
  const flushCopy = async (copy: string) => {
    await NodeFSP.chmod(copy, 0o600);
    const handle = await NodeFSP.open(copy, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  const overwrite = async (handle: NodeFSP.FileHandle, bytes: Uint8Array) => {
    let written = 0;
    while (written < bytes.byteLength)
      written += (await handle.write(bytes, written, bytes.byteLength - written, written))
        .bytesWritten;
    await handle.truncate(bytes.byteLength);
    await handle.sync();
  };
  /**
   * For a file that can't be replaced: write through its own handle, which the programs that
   * refuse a replacement usually allow. Only the admitted bytes are overwritten, read through
   * that handle, and only once they are safe in the file history. A file that can't be kept
   * there is left alone, and the save fails with the original refusal.
   */
  const writeOverInPlace = async (
    target: string,
    bytes: Uint8Array,
    admitted: NonNullable<GuardedSnapshot>,
    intent: PlainIntent,
    refusal: unknown,
    /** Called right before the change, with whether the file has other hard links. */
    beforeWriting: (linked: boolean) => void,
  ) => {
    const changed = () =>
      new RetainedMutationError("target", "The file changed before it was written.", intent.id);
    const handle = await NodeFSP.open(
      target,
      NodeFS.constants.O_RDWR | (NodeFS.constants.O_NOFOLLOW ?? 0),
    ).catch((cause: unknown) => {
      throw isNodeError(cause, "ELOOP") || isNodeError(cause, "ENOENT") ? changed() : cause;
    });
    try {
      // Windows can't refuse a link on opening, so the name must still be this very file.
      const opened = await handle.stat({ bigint: true });
      const named = await NodeFSP.lstat(target, { bigint: true });
      if (
        !opened.isFile() ||
        !named.isFile() ||
        opened.dev !== named.dev ||
        opened.ino !== named.ino ||
        !sameIdentity(
          HostProcess.Platform.defaultValue() === "win32"
            ? await fileIdentity(target, deps.nativePublicationHelper)
            : { dev: String(opened.dev), ino: String(opened.ino) },
          admitted.identity,
        )
      )
        throw changed();
      if (opened.size > IN_PLACE_MAX_BYTES) throw refusal;
      // Read one byte past its size, so a file growing meanwhile can't take more memory.
      const room = Buffer.alloc(Number(opened.size) + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await handle.read(room, length, room.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
        if (length === room.length) throw changed();
      }
      const earlier = room.subarray(0, length);
      const guarded =
        intent.guardMaxBytes === undefined
          ? earlier
          : earlier.subarray(0, intent.guardMaxBytes + 1);
      if (bytesRevision(guarded) !== admitted.revision) throw changed();
      // These bytes can't come back from a failed write unless they are safely elsewhere.
      if (
        deps.fileHistoryDirectory !== undefined &&
        !(await keepFileVersion({
          directory: deps.fileHistoryDirectory,
          target,
          revision: bytesRevision(earlier),
          ownSave: false,
          now: await runPromise(Clock.currentTimeMillis),
        }))
      )
        throw refusal;
      beforeWriting((await handle.stat({ bigint: true })).nlink > 1n);
      try {
        await overwrite(handle, bytes);
      } catch (cause) {
        await overwrite(handle, earlier).catch(() => undefined);
        throw cause;
      }
    } finally {
      await handle.close();
    }
  };
  /** Link support is missing: Windows reports EISDIR for hard links on exFAT. */
  const linkUnsupported = (cause: unknown) =>
    ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].some((code) => isNodeError(cause, code)) ||
    (HostProcess.Platform.defaultValue() === "win32" && isNodeError(cause, "EISDIR"));
  /**
   * For volumes without hard links: create the name exclusively and write into it. A reader
   * may briefly see it incomplete, but it can never replace another file.
   */
  const writeExclusivelyInPlace = async (
    target: string,
    bytes: Uint8Array,
    mode: number,
    fields: PlainFields,
  ) => {
    let handle;
    try {
      handle = await NodeFSP.open(target, "wx", mode);
    } catch (cause) {
      if (isNodeError(cause, "EEXIST")) throw new WorkspaceFileExistsError(fields);
      throw new PlainPublicationUnchangedError({ cause });
    }
    let created: { dev: string; ino: string } | null = null;
    try {
      const stat = await handle.stat({ bigint: true });
      created = { dev: String(stat.dev), ino: String(stat.ino) };
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
    } catch (cause) {
      await handle.close().catch(() => undefined);
      // Only the file this call created is removed; then the target is as before.
      const current = await fileIdentity(target, deps.nativePublicationHelper).catch(() => null);
      if (created !== null && current !== null && sameIdentity(current, created)) {
        await NodeFSP.rm(target, { force: true });
        throw new PlainPublicationUnchangedError({ cause });
      }
      throw cause;
    }
  };
  const epochMoved = (id: string) =>
    new RetainedMutationError(
      "target",
      "Workspace mutation epoch changed before byte publication.",
      id,
    );
  /** OS failures before the publication boundary leave the target untouched. */
  const beforePublication = async <A>(step: () => Promise<A>) => {
    try {
      return await step();
    } catch (cause) {
      if (
        cause instanceof RetainedMutationError ||
        isPlainPublicationUnchangedError(cause) ||
        isExistsError(cause) ||
        isRevisionConflict(cause)
      )
        throw cause;
      throw new PlainPublicationUnchangedError({ cause });
    }
  };
  /**
   * Admits and performs a plain byte publication. The caller holds this host's ownership
   * for the root; `epoch` makes a token of where its epoch stands.
   */
  const admitPlain = async (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    intent: PlainIntent,
    epoch: (standing: PlainStanding) => Promise<string>,
    verify?: (snapshot: GuardedSnapshot) => Promise<void>,
  ): Promise<RetainedMutationResult> => {
    const fingerprint = plainFingerprint(resolved, intent);
    const replayed = replayPlain(intent.id, fingerprint);
    if (replayed) return replayed;
    const release = claimPlain(intent.id, fingerprint);
    try {
      return await admitClaimed(input, resolved, intent, fingerprint, epoch, verify);
    } finally {
      release();
    }
  };
  const admitClaimed = async (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    intent: PlainIntent,
    fingerprint: string,
    epoch: (standing: PlainStanding) => Promise<string>,
    verify?: (snapshot: GuardedSnapshot) => Promise<void>,
  ): Promise<RetainedMutationResult> => {
    const expected = intent.expectedMutationEpoch;
    const standing =
      expected === undefined
        ? null
        : await beforePublication(() => plainStanding(resolved.root, isDeclared(expected)));
    if (standing && (await beforePublication(() => epoch(standing))) !== expected)
      throw epochMoved(intent.id);
    const snapshot = await beforePublication(() =>
      inspectGuardedFile(
        resolved.target,
        intent.guardMaxBytes,
        deps.nativePublicationHelper,
        replacesTextOnly(intent),
      ),
    );
    const fields: PlainFields = {
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
      resolvedPath: resolved.target,
      publicationOutcome: "unchanged",
    };
    const receipt = async (sourceMutation: boolean) => {
      const result: RetainedMutationResult = {
        outcome: "done",
        recordDirectory: "",
        retainedPath: null,
        retainedRevision: null,
        retainedIdentity: null,
        mutationId: intent.id,
        revision: bytesRevision(intent.bytes!),
        sourceMutation,
        ...(standing ? { publicationEpoch: await epoch(standing) } : {}),
      };
      rememberPlain(intent.id, fingerprint, result);
      return result;
    };
    // Text replaces only a whole file of UTF-8 text: any other file was shown decoded, or not at
    // all. A save made against another version gets the conflict below, which shows the change.
    if (
      replacesTextOnly(intent) &&
      snapshot &&
      !replaceableText(snapshot, intent.guardMaxBytes!) &&
      snapshot.revision === intent.expectedRevision
    )
      throw new WorkspaceBinaryFileError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: resolved.target,
      });
    // A lost reply can leave the requested bytes already on disk; converge without writing.
    if (
      intent.condition !== "absent" &&
      intent.bytes != null &&
      snapshot &&
      (intent.guardMaxBytes === undefined || snapshot.byteLength <= intent.guardMaxBytes) &&
      snapshot.revision === bytesRevision(intent.bytes) &&
      sameIdentity(
        snapshot.identity,
        await beforePublication(() => fileIdentity(resolved.target, deps.nativePublicationHelper)),
      )
    )
      return receipt(false);
    if (
      intent.condition === "revision" &&
      (!snapshot ||
        snapshot.revision !== intent.expectedRevision ||
        (intent.guardMaxBytes !== undefined &&
          (snapshot.byteLength > intent.guardMaxBytes || snapshot.binary)))
    ) {
      if (snapshot)
        throw new WorkspaceFileRevisionConflictError({
          ...fields,
          currentRevision:
            intent.guardMaxBytes === undefined ? snapshot.revision : snapshot.leadingRevision,
        });
      throw new RetainedMutationError(
        "target",
        "The guarded target is not a current ordinary file.",
        intent.id,
      );
    }
    if (
      intent.condition === "absent" &&
      (await beforePublication(() => fileIdentity(resolved.target, deps.nativePublicationHelper)))
    )
      throw new WorkspaceFileExistsError(fields);
    if (verify) await beforePublication(() => verify(snapshot));
    let result: RetainedMutationResult | undefined;
    await publishPlainly(resolved, intent, snapshot, fields, standing, async () => {
      result = await receipt(true);
    });
    return result!;
  };
  const qualifyBytePublication = async (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    intent: Pick<
      RetainedMutationInput,
      | "kind"
      | "condition"
      | "expectedRevision"
      | "bytes"
      | "guardMaxBytes"
      | "expectedMutationEpoch"
      | "id"
      | "executable"
    >,
    signal: AbortSignal,
    allowPlain: boolean,
  ): Promise<RetainedMutationResult | undefined> => {
    if (intent.kind !== "write" && intent.kind !== "create") return;
    const capabilities = await nativeFilePublicationCapabilities(helperFor(), resolved.root);
    if (
      !hasNativeFileAuthority(capabilities) ||
      !capabilities.publicationLease ||
      !capabilities.exclusiveMove ||
      !capabilities.exclusiveLink
    )
      throw new RetainedMutationError(
        "unavailable",
        "This host has not qualified byte-publication ownership.",
        intent.id,
      );
    const existingParent = await nearestParent(resolved.root, resolved.target);
    const parentCapabilities = await nativeFilePublicationCapabilities(
      helperFor(),
      NodePath.join(existingParent.rootPath, existingParent.parentRelativePath),
    );
    const creation =
      intent.kind === "create" ||
      intent.condition === "absent" ||
      (intent.kind === "write" &&
        intent.condition === "unguarded" &&
        (await fileIdentity(resolved.target, deps.nativePublicationHelper)) === null);
    const qualified = creation
      ? (capabilities.atomicCreateMetadata && parentCapabilities.atomicCreateMetadata) ||
        (capabilities.windowsMoveInstall === true && parentCapabilities.windowsMoveInstall === true)
      : capabilities.atomicExchange || capabilities.windowsMoveInstall === true;
    // Plain and native intents share mutation ids: a plain one claims its id before waiting,
    // and a native one refuses an id held for a different intent.
    const fingerprint = plainFingerprint(resolved, intent);
    if (!(!qualified && allowPlain)) {
      if (allowPlain) assertUnclaimed(intent.id, fingerprint);
      return admitByteRoot(input, resolved, intent, signal, allowPlain, qualified, existingParent);
    }
    const release = claimPlain(intent.id, fingerprint);
    try {
      return await admitByteRoot(
        input,
        resolved,
        intent,
        signal,
        allowPlain,
        qualified,
        existingParent,
      );
    } finally {
      release();
    }
  };
  const admitByteRoot = async (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    intent: PlainIntent,
    signal: AbortSignal,
    allowPlain: boolean,
    qualified: boolean,
    existingParent: NativeFileLeaseBinding,
  ): Promise<RetainedMutationResult | undefined> => {
    return withRoot(
      resolved.root,
      async (
        _root,
        records,
        rootBinding,
        parentBinding,
      ): Promise<RetainedMutationResult | undefined> => {
        const attention = await attentionFor(records, resolved);
        if (attention)
          throw new RetainedMutationError(
            "recovery",
            attention.message,
            attention.recoveryId,
            attention.retainedPaths,
          );
        if (!qualified && allowPlain)
          return admitPlain(
            input,
            resolved,
            intent,
            (standing) => epochFor(resolved.root, records, standing),
            async (snapshot) => {
              if (
                !(await bindingCurrent(rootBinding)) ||
                (parentBinding && !(await bindingCurrent(parentBinding))) ||
                (snapshot &&
                  !sameIdentity(
                    snapshot.identity,
                    await fileIdentity(resolved.target, deps.nativePublicationHelper),
                  ))
              )
                throw new RetainedMutationError(
                  "target",
                  "Current byte-publication authority changed during qualification.",
                  intent.id,
                );
            },
          );
        // A native intent cannot reuse an identity a plain publication already answered.
        if (allowPlain) {
          const replayed = replayPlain(intent.id, plainFingerprint(resolved, intent));
          if (replayed) return replayed;
        }
        if (
          intent.expectedMutationEpoch !== undefined &&
          (await epochLike(intent.expectedMutationEpoch, resolved.root, records)) !==
            intent.expectedMutationEpoch
        )
          throw epochMoved(intent.id);
        if (qualified) {
          if (!(await bindingCurrent(rootBinding)) || !(await bindingCurrent(existingParent)))
            throw new RetainedMutationError(
              "target",
              "Byte-publication authority changed during fresh admission.",
              intent.id,
            );
          return;
        }
        const snapshot = await inspectGuardedFile(
          resolved.target,
          intent.guardMaxBytes,
          deps.nativePublicationHelper,
        );
        const fields = {
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: resolved.target,
          publicationOutcome: "unchanged" as const,
        };
        if (
          intent.condition === "revision" &&
          (!snapshot ||
            snapshot.revision !== intent.expectedRevision ||
            (intent.guardMaxBytes !== undefined &&
              (snapshot.byteLength > intent.guardMaxBytes || snapshot.binary)))
        ) {
          if (snapshot)
            throw new WorkspaceFileRevisionConflictError({
              ...fields,
              currentRevision:
                intent.guardMaxBytes === undefined ? snapshot.revision : snapshot.leadingRevision,
            });
          throw new RetainedMutationError(
            "target",
            "The guarded target is not a current ordinary file.",
            intent.id,
          );
        }
        if (
          intent.condition === "absent" &&
          (await fileIdentity(resolved.target, deps.nativePublicationHelper))
        )
          throw new WorkspaceFileExistsError(fields);
        if (
          !(await bindingCurrent(rootBinding)) ||
          (parentBinding && !(await bindingCurrent(parentBinding))) ||
          (snapshot &&
            !sameIdentity(
              snapshot.identity,
              await fileIdentity(resolved.target, deps.nativePublicationHelper),
            ))
        )
          throw new RetainedMutationError(
            "target",
            "Current byte-publication authority changed during qualification.",
            intent.id,
          );
        if (
          intent.kind === "write" &&
          intent.condition !== "absent" &&
          intent.bytes != null &&
          snapshot?.revision === bytesRevision(intent.bytes)
        )
          return;
        throw new RetainedMutationError(
          "unavailable",
          "This host does not support the required atomic file publication operation.",
          intent.id,
        );
      },
      signal,
      resolved.relativePath,
    );
  };
  /** Byte intents, native or plain, hold their id from admission until publication ends. */
  const withByteClaim = async <A>(
    resolved: Resolved,
    intent: PlainIntent,
    retentionOverride: string | undefined,
    run: () => Promise<A>,
  ) => {
    if ((intent.kind !== "write" && intent.kind !== "create") || retentionOverride !== undefined)
      return run();
    const release = claimPlain(intent.id, plainFingerprint(resolved, intent));
    try {
      return await run();
    } finally {
      release();
    }
  };
  const publish = Effect.fn("WorkspaceFileSystem.publishRetainedIntent")(function* (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    intent: Omit<RetainedMutationInput, "cwd" | "relativePath" | "retentionDirectory">,
    destination?: Resolved,
    retentionOverride?: string,
  ) {
    return yield* owned(input, resolved.target, (signal) =>
      withByteClaim(resolved, intent, retentionOverride, async () => {
        const helper = helperFor();
        let capabilities;
        try {
          capabilities = await nativeFilePublicationCapabilities(helper);
        } catch (cause) {
          throw new RetainedMutationError(
            "unavailable",
            "Native capability admission failed before namespace work.",
            intent.id,
            [],
            { cause },
          );
        }
        if (
          !hasNativeFileAuthority(capabilities) ||
          !capabilities.publicationLease ||
          !capabilities.exclusiveMove ||
          !capabilities.exclusiveLink
        )
          throw new RetainedMutationError(
            "unavailable",
            "This host has not qualified the required publication authority primitives.",
            intent.id,
          );
        const mutationId = retentionOverride
          ? `overleaf-${NodeCrypto.createHash("sha256").update(`${retentionOverride}\0${intent.id}`).digest("hex")}`
          : (intent.mutationId ?? intent.id);
        const admissionParent = await nearestParent(resolved.root, resolved.target);
        const admissionDestination = destination
          ? await nearestParent(destination.root, destination.target)
          : null;
        const plain = await qualifyBytePublication(
          input,
          resolved,
          intent,
          signal,
          retentionOverride === undefined,
        );
        if (plain) return plain;
        const id = retentionOverride ? intent.id : keyFor(mutationId);
        const indexRoot = await ensureNativePrivateRetentionDirectory(
          helper,
          NodePath.join(await deps.resolveRetentionStorageDirectory(), "mutation-identities"),
        );
        const identityDirectory = await prepareRetainedDirectory(
          indexRoot,
          keyFor(mutationId),
          helper,
        );
        const identityBinding = await observedDirectoryBinding(helper, identityDirectory);
        const fingerprint = bytesRevision(
          Buffer.from(
            JSON.stringify({
              root: resolved.root,
              target: resolved.target,
              requestedPath: resolved.requestedPath,
              destination: destination?.target ?? intent.destination ?? null,
              requestedDestination:
                destination?.requestedPath ?? intent.requestedDestination ?? null,
              kind: intent.kind,
              condition: intent.condition,
              expected: intent.expectedRevision,
              desired: intent.bytes == null ? null : bytesRevision(intent.bytes),
              executable: intent.executable ?? false,
              guardMaxBytes: intent.guardMaxBytes ?? null,
              expectedMutationEpoch: intent.expectedMutationEpoch ?? null,
            }),
          ),
        );
        const identityPath = NodePath.join(identityDirectory, "reference.json");
        const preflight = await withNativeFilePublicationLease(
          helper,
          await publicationLeaseBindings(helper, [identityBinding]),
          async () => {
            const immutable = await readOptional(
              NodePath.join(identityDirectory, "intent.json"),
              (text) => decodeMutationIntentRecord(text),
            );
            if (immutable && immutable.intent !== fingerprint)
              throw new RetainedMutationError(
                "intent",
                "Mutation identity was reused for a changed target, condition or bytes.",
                mutationId,
              );
            if (
              await readOptional(NodePath.join(identityDirectory, "refusal.json"), (text) => text)
            )
              throw new RetainedMutationError(
                "unavailable",
                "This intent was durably refused before publication; a reviewed new intent needs a new identity.",
                mutationId,
              );
            const original = await readOptional(identityPath, decodeReference);
            if (original) {
              let terminal;
              try {
                terminal = await retainedMutationReceipt(
                  original.recordDirectory,
                  deps.nativePublicationHelper,
                );
              } catch {
                throw new RetainedMutationError(
                  "recovery",
                  "The original intent has retained directory-preparation attention.",
                  mutationId,
                  await retainedPaths(original.recordDirectory),
                );
              }
              if (terminal) return terminal;
            }
            if (!immutable)
              await durableJson(NodePath.join(identityDirectory, "intent.json"), {
                intent: fingerprint,
              });
            return null;
          },
          { mode: "exclusive", signal },
        );
        if (preflight) return preflight;
        if (
          !(await bindingCurrent(admissionParent)) ||
          (admissionDestination && !(await bindingCurrent(admissionDestination)))
        )
          throw new RetainedMutationError(
            "target",
            "Admitted namespace authority changed before directory preparation.",
            mutationId,
          );
        const existingParent = admissionParent;
        const existingDestination = admissionDestination;
        if (
          existingDestination &&
          existingDestination.parentIdentity.dev !== existingParent.parentIdentity.dev
        )
          throw new RetainedMutationError(
            "unavailable",
            "Cross-volume rename cannot preserve an exclusive retained object.",
            mutationId,
          );
        await deps.retentionDirectoryFor(
          resolved.root,
          NodePath.join(existingParent.rootPath, existingParent.parentRelativePath),
        );
        if (
          deps.retentionLimitBytes != null &&
          (intent.bytes?.byteLength ?? 0) + 16384 > deps.retentionLimitBytes
        ) {
          await withNativeFilePublicationLease(
            helper,
            await publicationLeaseBindings(helper, [identityBinding]),
            () =>
              durableJson(NodePath.join(identityDirectory, "refusal.json"), {
                version: 1,
                outcome: "unchanged",
                reason: "storage",
              }),
            { mode: "exclusive", signal },
          );
          throw new RetainedMutationError(
            "unavailable",
            "Retained storage cannot admit even the desired object without retiring unresolved history.",
            mutationId,
          );
        }
        const missingParents =
          NodePath.join(resolved.root, existingParent.parentRelativePath) !==
            NodePath.dirname(resolved.target) ||
          (existingDestination !== null &&
            destination !== undefined &&
            NodePath.join(destination.root, existingDestination.parentRelativePath) !==
              NodePath.dirname(destination.target));
        if (missingParents) {
          await withNativeFilePublicationLease(
            helper,
            await publicationLeaseBindings(helper, [identityBinding]),
            async () => {
              await durableJson(NodePath.join(identityDirectory, "record.json"), {
                version: "directory-preparation",
                target: resolved.target,
                requestedPath: resolved.requestedPath,
                mutationId,
              });
              await durableJson(identityPath, {
                version: 1,
                recordDirectory: identityDirectory,
                target: resolved.target,
                requestedPath: resolved.requestedPath,
                mutationId,
                intent: fingerprint,
              });
            },
            { mode: "exclusive", signal },
          );
        }
        // Directory preparation is journaled before its first protected mkdir. A crash retains attention.
        try {
          await ensureParents(
            resolved.root,
            resolved.target,
            identityBinding,
            admissionParent,
            signal,
          );
          if (destination && admissionDestination)
            await ensureParents(
              destination.root,
              destination.target,
              identityBinding,
              admissionDestination,
              signal,
            );
        } catch (cause) {
          if (missingParents)
            throw new RetainedMutationError(
              "recovery",
              "Native directory preparation retired with durable attention.",
              mutationId,
              [],
              { cause },
            );
          throw cause;
        }
        try {
          const storage = await deps.retentionDirectoryFor(
            resolved.root,
            NodePath.dirname(resolved.target),
          );
          await assertPrivateRetention(storage, deps.nativePublicationHelper);
          const directory = await prepareRetainedDirectory(
            retentionOverride ?? storage,
            id,
            helper,
          );
          const indexed = retentionOverride
            ? await prepareRetainedDirectory(storage, keyFor(mutationId), helper)
            : directory;
          const binding = await bindNativeFilePublication(helper, {
            rootPath: resolved.root,
            parentRelativePath: NodePath.relative(resolved.root, NodePath.dirname(resolved.target)),
            recordPath: directory,
          });
          const destinationBinding = destination
            ? await bindNativeFilePublication(helper, {
                rootPath: destination.root,
                parentRelativePath: NodePath.relative(
                  destination.root,
                  NodePath.dirname(destination.target),
                ),
                recordPath: directory,
              })
            : undefined;
          const indexBinding = await observedDirectoryBinding(helper, indexed);
          const epochBindings =
            intent.expectedMutationEpoch === undefined
              ? []
              : [await observedDirectoryBinding(helper, resolved.root)];
          const budgetBindings =
            deps.retentionLimitBytes == null
              ? []
              : [
                  {
                    ...(await observedDirectoryBinding(
                      helper,
                      await deps.resolveRetentionStorageDirectory(),
                    )),
                    mode: "exclusive" as const,
                  },
                ];
          const base = [
            binding,
            await observedDirectoryBinding(helper, directory),
            identityBinding,
            indexBinding,
            ...epochBindings,
            ...budgetBindings,
            ...(destinationBinding ? [destinationBinding] : []),
          ];
          const discover = async () => [
            ...new Map(
              [
                ...(await recordsIn(storage)),
                ...(intent.expectedMutationEpoch === undefined
                  ? forTarget(await allRecords(), resolved)
                  : await recordsUnderRoot(resolved.root)),
              ].map((entry) => [entry.directory, entry]),
            ).values(),
          ];
          return await withOwnership(
            base,
            discover,
            async (records, lease) => {
              const original = await readOptional(identityPath, decodeReference);
              if (
                original &&
                (original.intent !== fingerprint || original.mutationId !== mutationId)
              )
                throw new RetainedMutationError(
                  "intent",
                  "Mutation identity was reused for a changed target, condition or bytes.",
                  mutationId,
                );
              if (original) {
                if (original.recordDirectory !== identityDirectory) {
                  const receipt = await retainedMutationReceipt(
                    original.recordDirectory,
                    deps.nativePublicationHelper,
                  );
                  if (receipt) return receipt; // Original receipt survives later D and explicit review/discard.
                  if (original.recordDirectory !== directory)
                    throw new RetainedMutationError(
                      "recovery",
                      "The original publication has unknown authority; it cannot be adopted at a rebound parent.",
                      mutationId,
                      await retainedPaths(original.recordDirectory),
                    );
                }
              }
              const current = await runPromise(resolveTarget(input));
              if (current.target !== resolved.target || current.root !== resolved.root)
                throw new RetainedMutationError(
                  "target",
                  "Alias changed while waiting for native ownership.",
                  mutationId,
                );
              if (
                !(await bindingCurrent(admissionParent)) ||
                (admissionDestination && !(await bindingCurrent(admissionDestination)))
              )
                throw new RetainedMutationError(
                  "target",
                  "Admitted root or physical parent changed before publication.",
                  mutationId,
                );
              if (destination) {
                const currentDestination = await runPromise(
                  resolveTarget({ cwd: input.cwd, relativePath: destination.named.relativePath }),
                );
                if (
                  currentDestination.target !== destination.target ||
                  currentDestination.root !== destination.root
                )
                  throw new RetainedMutationError(
                    "target",
                    "Destination alias changed while waiting for native ownership.",
                    mutationId,
                  );
              }
              const settled = await settle(records, lease, directory);
              const standing = await plainStanding(
                resolved.root,
                isDeclared(intent.expectedMutationEpoch ?? ""),
              );
              if (
                intent.expectedMutationEpoch !== undefined &&
                (await epochFor(
                  resolved.root,
                  (await recordsUnderRoot(resolved.root)).filter(
                    (entry) =>
                      entry.directory !== directory && entry.directory !== identityDirectory,
                  ),
                  standing,
                )) !== intent.expectedMutationEpoch
              )
                throw new RetainedMutationError(
                  "target",
                  "Workspace mutated after binary publication admission.",
                  mutationId,
                );
              const earlier = records.filter(
                (entry) =>
                  entry.mutationId === mutationId &&
                  entry.directory !== directory &&
                  entry.directory !== identityDirectory,
              );
              if (earlier.length > 1)
                throw new RetainedMutationError(
                  "recovery",
                  "Multiple retained records claim this intent identity; none may be replayed as a new mutation.",
                  mutationId,
                );
              const prior = earlier[0];
              if (prior) {
                const record = prior.record;
                if (!record || record.version !== 2)
                  throw new RetainedMutationError(
                    "recovery",
                    "An earlier legacy intent has unknown publication authority.",
                    mutationId,
                    await retainedPaths(prior.directory),
                  );
                if (
                  record.target !== resolved.target ||
                  record.destination !== (destination?.target ?? intent.destination ?? null) ||
                  record.kind !== intent.kind ||
                  record.condition !== intent.condition ||
                  record.expected !== intent.expectedRevision ||
                  record.desired !== (intent.bytes == null ? null : bytesRevision(intent.bytes)) ||
                  record.guardMaxBytes !== (intent.guardMaxBytes ?? null) ||
                  (record.expectedMutationEpoch ?? null) !== (intent.expectedMutationEpoch ?? null)
                )
                  throw new RetainedMutationError(
                    "intent",
                    "An earlier retained identity was reused with a different intent.",
                    mutationId,
                  );
                const terminal = await retainedMutationReceipt(
                  prior.directory,
                  deps.nativePublicationHelper,
                );
                if (terminal) return terminal;
                throw new RetainedMutationError(
                  "recovery",
                  "An earlier retained identity is not a terminal publication receipt.",
                  mutationId,
                  await retainedPaths(prior.directory),
                );
              }
              const attention = await attentionFor(settled ? await discover() : records, resolved);
              if (attention && attention.mutationId !== mutationId)
                throw new RetainedMutationError(
                  "recovery",
                  attention.message,
                  attention.recoveryId,
                  attention.retainedPaths,
                );
              const reference = {
                version: 1 as const,
                recordDirectory: directory,
                target: resolved.target,
                requestedPath: resolved.requestedPath,
                mutationId,
                intent: fingerprint,
              };
              if (retentionOverride)
                await durableJson(NodePath.join(indexed, "reference.json"), reference);
              if (deps.retentionLimitBytes != null) {
                // The configured budget belongs to the shared store, not one source parent.
                // Its exclusive lease stays owned until journal and native work retire.
                const retainedBytes = await retainedTreeBytes(
                  await deps.resolveRetentionStorageDirectory(),
                );
                let externalBytes = 0;
                for (const entry of await allRecords()) {
                  if (!within(await deps.resolveRetentionStorageDirectory(), entry.directory))
                    externalBytes += await retainedTreeBytes(entry.directory);
                }
                const targetBytes = await retainedTreeBytes(resolved.target);
                if (
                  retainedBytes +
                    externalBytes +
                    targetBytes +
                    (intent.bytes?.byteLength ?? 0) +
                    16384 >
                  deps.retentionLimitBytes
                ) {
                  if (missingParents)
                    throw new RetainedMutationError(
                      "recovery",
                      "Directory preparation completed but storage could not admit the file publication.",
                      mutationId,
                    );
                  await durableJson(NodePath.join(identityDirectory, "refusal.json"), {
                    version: 1,
                    outcome: "unchanged",
                    reason: "storage",
                  });
                  throw new RetainedMutationError(
                    "unavailable",
                    "The shared retained-object budget cannot safely admit this intent.",
                    mutationId,
                  );
                }
              }
              if (!original || original.recordDirectory === identityDirectory)
                await durableJson(identityPath, reference);
              let sourceMayHaveChanged = false;
              const mutationLease: NativeFilePublicationLease = {
                ...lease,
                run: async (command) => {
                  const previous = sourceMayHaveChanged;
                  sourceMayHaveChanged = true;
                  const reply = await lease.run(command);
                  if (reply.outcome === "unchanged") sourceMayHaveChanged = previous;
                  return reply;
                },
              };
              const completePublicationReceipt = async (
                result: RetainedMutationResult,
              ): Promise<RetainedMutationResult> => {
                if (
                  intent.expectedMutationEpoch === undefined ||
                  result.outcome !== "done" ||
                  result.publicationEpoch !== undefined
                )
                  return result;
                // The expected-epoch root EX lease remains held. Only this exact
                // namespace mutation can have advanced the captured native epoch, and
                // `standing` keeps plain saves elsewhere out of the receipt.
                const terminal = await readRetainedRecord(
                  result.recordDirectory,
                  deps.nativePublicationHelper,
                );
                if (
                  terminal.version !== 2 ||
                  terminal.phase !== "done" ||
                  terminal.expectedMutationEpoch !== intent.expectedMutationEpoch
                )
                  throw new RetainedMutationError(
                    "recovery",
                    "The output receipt lost its exact publication fence.",
                    mutationId,
                    await retainedPaths(directory),
                  );
                lease.assertHeld();
                const publicationEpoch = await epochFor(
                  resolved.root,
                  await recordsUnderRoot(resolved.root),
                  standing,
                );
                await durableJson(NodePath.join(result.recordDirectory, "record.json"), {
                  ...terminal,
                  publicationEpoch,
                  generation: terminal.generation + 1,
                });
                return { ...result, publicationEpoch };
              };
              try {
                return await completePublicationReceipt(
                  await mutateRetainedFile(
                    {
                      ...intent,
                      id,
                      mutationId,
                      cwd: resolved.root,
                      relativePath: resolved.relativePath,
                      requestedPath: resolved.requestedPath,
                      retentionDirectory: retentionOverride ?? storage,
                      nativePublicationHelper: helper,
                      binding,
                      ...(destinationBinding ? { destinationBinding } : {}),
                      lease: mutationLease,
                    },
                    resolved.target,
                    deps.retainedHooks,
                  ),
                );
              } catch (cause) {
                if (cause instanceof RetainedMutationError && cause.reason === "intent")
                  throw cause;
                let admitted;
                try {
                  admitted = await readRetainedRecord(directory, deps.nativePublicationHelper);
                } catch (e) {
                  if (!isNodeError(e, "ENOENT"))
                    throw new RetainedMutationError(
                      "recovery",
                      "Admitted journal authority cannot be decoded safely.",
                      mutationId,
                      [],
                      { cause: e },
                    );
                }
                if (admitted?.version === 2) {
                  if (admitted.phase === "done") {
                    try {
                      // A terminal JSON rename may be visible despite a failed
                      // directory sync. Re-establish durability before accepting it.
                      await syncDirectory(directory);
                      return await completePublicationReceipt(
                        (await retainedMutationReceipt(directory, deps.nativePublicationHelper))!,
                      );
                    } catch (retirement) {
                      throw new RetainedMutationError(
                        "recovery",
                        "The completed namespace mutation has no durable acknowledgement.",
                        mutationId,
                        await retainedPaths(directory),
                        { cause: retirement },
                      );
                    }
                  }
                  await durableJson(NodePath.join(directory, "record.json"), {
                    ...admitted,
                    phase: "done",
                    outcome: "attention",
                    failure: "recovery",
                    generation: admitted.generation + 1,
                  });
                  throw new RetainedMutationError(
                    "recovery",
                    "Admitted native publication retired with retained attention.",
                    mutationId,
                    await retainedPaths(directory),
                    { cause },
                  );
                }
                if (!admitted) {
                  if (sourceMayHaveChanged) {
                    await durableJson(NodePath.join(directory, "record.json"), {
                      version: "native-publication-unknown",
                      target: resolved.target,
                      requestedPath: resolved.requestedPath,
                      mutationId,
                    }).catch(() => undefined); // The already-durable index still names this unknown authority if its journal cannot be restored.
                    throw new RetainedMutationError(
                      "recovery",
                      "Native namespace work lost its terminal journal; only explicit current review may retire it.",
                      mutationId,
                      await retainedPaths(directory),
                      { cause },
                    );
                  }
                  if (missingParents) {
                    await durableJson(identityPath, {
                      version: 1,
                      recordDirectory: identityDirectory,
                      target: resolved.target,
                      requestedPath: resolved.requestedPath,
                      mutationId,
                      intent: fingerprint,
                    });
                    throw new RetainedMutationError(
                      "recovery",
                      "Directory preparation remains retained after a pre-publication refusal.",
                      mutationId,
                      [],
                      { cause },
                    );
                  }
                  await durableJson(NodePath.join(identityDirectory, "refusal.json"), {
                    version: 1,
                    outcome: "unchanged",
                    reason: "native-admission",
                  });
                  throw new RetainedMutationError(
                    "unavailable",
                    "Native publication refused before any namespace displacement.",
                    mutationId,
                    [],
                    { cause },
                  );
                }
                throw cause;
              }
            },
            signal,
            // Besides its own record, a publication only adds views to its path's
            // records still asking for attention.
            () => false,
          );
        } catch (cause) {
          if (
            missingParents &&
            (!(cause instanceof RetainedMutationError) || cause.reason !== "recovery")
          )
            throw new RetainedMutationError(
              "recovery",
              "Directory preparation changed the namespace before publication retired.",
              mutationId,
              [],
              { cause },
            );
          throw cause;
        }
      }),
    );
  });
  const receipt = Effect.fnUntraced(function* (
    input: { cwd: string; relativePath: string },
    resolved: { target: string },
    result: RetainedMutationResult,
  ) {
    if (result.outcome === "done") return result;
    const fields = {
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
      resolvedPath: resolved.target,
    };
    if (result.outcome === "skipped" && result.sourceMutation === false) {
      if (result.failure === "revision" && result.currentRevision)
        return yield* new WorkspaceFileRevisionConflictError({
          ...fields,
          currentRevision: result.currentRevision,
          publicationOutcome: "unchanged",
        });
      if (result.failure === "exists")
        return yield* new WorkspaceFileExistsError({ ...fields, publicationOutcome: "unchanged" });
      if (result.failure === "target")
        return yield* new WorkspaceFileTargetChangedError({
          ...fields,
          publicationOutcome: "unchanged",
        });
      if (result.failure === "unavailable")
        return yield* new WorkspaceFileMutationUnavailableError({
          ...fields,
          publicationOutcome: "unchanged",
        });
    }
    return yield* new WorkspaceFileRecoveryRequiredError({
      ...fields,
      recoveryId: result.mutationId ?? NodePath.basename(result.recordDirectory),
      retainedPaths: [...(result.retainedPaths ?? [])],
      publicationOutcome: "retained-attention",
    });
  });
  const replayTerminal = Effect.fnUntraced(function* (
    input: { cwd: string; relativePath: string; mutationId?: string | undefined },
    intent: Pick<
      RetainedMutationInput,
      | "kind"
      | "condition"
      | "expectedRevision"
      | "bytes"
      | "guardMaxBytes"
      | "expectedMutationEpoch"
      | "executable"
    >,
    destinationRelativePath?: string,
  ) {
    if (!input.mutationId) return null;
    const named = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const namedDestination =
      destinationRelativePath === undefined
        ? null
        : yield* workspacePaths.resolveRelativePathWithinRoot({
            workspaceRoot: input.cwd,
            relativePath: destinationRelativePath,
          });
    return yield* owned(input, named.absolutePath, async (signal) => {
      const identityDirectory = NodePath.join(
        await deps.resolveRetentionStorageDirectory(),
        "mutation-identities",
        keyFor(input.mutationId!),
      );
      try {
        await assertPrivateRetention(identityDirectory, deps.nativePublicationHelper);
      } catch (cause) {
        if (isNodeError(cause, "ENOENT")) return null;
        throw cause;
      }
      const original = await readOptional(
        NodePath.join(identityDirectory, "reference.json"),
        decodeReference,
      );
      if (!original) return null;
      let recorded;
      try {
        recorded = await readRetainedRecord(original.recordDirectory, deps.nativePublicationHelper);
      } catch (cause) {
        throw new RetainedMutationError(
          "recovery",
          "The original intent index has undecodable retained authority.",
          input.mutationId!,
          await retainedPaths(original.recordDirectory),
          { cause },
        );
      }
      if (recorded.version !== 2 || recorded.phase !== "done")
        throw new RetainedMutationError(
          "recovery",
          "The original intent is not terminal; settled recovery must retire it before replay.",
          input.mutationId!,
          await retainedPaths(original.recordDirectory),
        );
      const privateBindings = await publicationLeaseBindings(
        helperFor(),
        [],
        [identityDirectory, original.recordDirectory],
      );
      return withNativeFilePublicationLease(
        helperFor(),
        privateBindings,
        async () => {
          const record = await readRetainedRecord(
            original.recordDirectory,
            deps.nativePublicationHelper,
          );
          if (record.version !== 2 || record.phase !== "done") return null;
          const root = await NodeFSP.realpath(input.cwd);
          const requestedPath = NodePath.join(root, named.relativePath);
          const destination =
            namedDestination === null ? null : NodePath.join(root, namedDestination.relativePath);
          if (
            ((record.requestedPath ?? record.target) !== requestedPath &&
              record.target !== requestedPath) ||
            (record.requestedDestination ?? record.destination) !== destination ||
            record.mutationId !== input.mutationId ||
            record.kind !== intent.kind ||
            record.condition !== intent.condition ||
            record.expected !== intent.expectedRevision ||
            record.guardMaxBytes !== (intent.guardMaxBytes ?? null) ||
            record.executable !== (intent.executable ?? false) ||
            (record.expectedMutationEpoch ?? null) !== (intent.expectedMutationEpoch ?? null) ||
            record.desired !== (intent.bytes == null ? null : bytesRevision(intent.bytes))
          )
            throw new RetainedMutationError(
              "intent",
              "Mutation identity was reused with different publication intent.",
              input.mutationId!,
            );
          try {
            await syncDirectory(original.recordDirectory);
          } catch (cause) {
            throw new RetainedMutationError(
              "recovery",
              "The original receipt could not be made durable before replay.",
              input.mutationId!,
              await retainedPaths(original.recordDirectory),
              { cause },
            );
          }
          return {
            result: (await retainedMutationReceipt(
              original.recordDirectory,
              deps.nativePublicationHelper,
            ))!,
            target: record.target,
            relativePath: named.relativePath,
          };
        },
        { mode: "exclusive", signal },
      );
    });
  });
  const pruneParents = Effect.fnUntraced(function* (
    input: { cwd: string; relativePath: string },
    resolved: Resolved,
    mutationId: string,
  ) {
    let parent = NodePath.dirname(resolved.target);
    while (parent !== resolved.root && within(resolved.root, parent)) {
      const candidate = yield* resolveTarget({
        cwd: resolved.root,
        relativePath: NodePath.relative(resolved.root, parent),
      });
      if (candidate.traversesSymlink) return;
      const empty = yield* Effect.tryPromise({
        try: async () => (await NodeFSP.readdir(parent)).length === 0,
        catch: (cause) => errorFor(input, parent, cause),
      });
      if (!empty) return;
      const result = yield* publish(
        { cwd: resolved.root, relativePath: candidate.relativePath },
        candidate,
        {
          id: keyFor(`${mutationId}:prune:${parent}`),
          expectedRevision: null,
          kind: "prune",
          condition: "unguarded",
        },
      );
      if (result.outcome !== "done") return;
      parent = NodePath.dirname(parent);
    }
  });
  const inspectWriteTarget: WorkspaceFileMutationMethods["inspectWriteTarget"] = Effect.fn(
    "WorkspaceFileSystem.inspectWriteTarget",
  )(function* (input) {
    const resolved = yield* resolveTarget(input);
    const expected = input.expectedBytes;
    const existingContents =
      expected === undefined || resolved.traversesSymlink
        ? undefined
        : yield* Effect.tryPromise({
            try: async () => {
              const stat = await NodeFSP.lstat(resolved.target).catch((cause: unknown) => {
                if (isNodeError(cause, "ENOENT")) return null;
                throw cause;
              });
              if (!stat) return "absent" as const;
              if (!stat.isFile() || stat.size !== expected.byteLength) return "different" as const;
              const current = await inspectGuardedFile(
                resolved.target,
                expected.byteLength,
                deps.nativePublicationHelper,
              );
              return current?.byteLength === expected.byteLength &&
                current.revision === bytesRevision(expected)
                ? ("matching" as const)
                : ("different" as const);
            },
            catch: (cause) => errorFor(input, resolved.target, cause),
          });
    return {
      relativePath: resolved.named.relativePath,
      canonicalRelativePath: resolved.relativePath,
      traversesSymlink: resolved.traversesSymlink,
      ...(existingContents === undefined ? {} : { existingContents }),
    };
  });
  const decodeBase64 = Schema.decodeUnknownEffect(Schema.Uint8ArrayFromBase64);
  const writeBytes = (input: ProjectWriteFileInput) =>
    input.encoding === "base64"
      ? decodeBase64(input.contents).pipe(
          Effect.mapError((cause) =>
            errorFor(input, deps.path.resolve(input.cwd, input.relativePath), cause),
          ),
        )
      : Effect.succeed(new TextEncoder().encode(input.contents));
  const writeFile: WorkspaceFileMutationMethods["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input) {
    const bytes = yield* writeBytes(input),
      id = input.mutationId ?? NodeCrypto.randomUUID();
    const intent = {
      id,
      bytes,
      expectedRevision: input.expectedRevision ?? null,
      kind: input.createOnly ? ("create" as const) : ("write" as const),
      condition: input.createOnly
        ? ("absent" as const)
        : input.expectedRevision !== undefined
          ? ("revision" as const)
          : ("unguarded" as const),
      guardMaxBytes: 1024 * 1024,
    };
    const replay = yield* replayTerminal(input, intent);
    // A batch reconciles a lost response as a whole. Never compensate a previous intent.
    if (input.batchMember && (replay || plainReceipts.has(id))) {
      return yield* new WorkspaceFileMutationIntentConflictError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: deps.path.resolve(input.cwd, input.relativePath),
        publicationOutcome: "unchanged",
      });
    }
    if (replay) {
      yield* receipt(input, replay, replay.result);
      yield* workspaceEntries.refresh(input.cwd);
      return {
        relativePath: replay.relativePath,
        revision: replay.result.revision!,
        mutationId: id,
      };
    }
    const resolved = yield* resolveTarget(input);
    // An ancestor may have become a symlink since the batch was admitted.
    if (input.batchMember && resolved.traversesSymlink)
      return yield* errorFor(
        input,
        resolved.target,
        new Error("The save path resolves through a symbolic link."),
      );
    const replacesFile = yield* Effect.promise(() =>
      NodeFSP.lstat(resolved.target).then(
        () => true,
        () => false,
      ),
    );
    const result = yield* publish(input, resolved, intent);
    // Native publication refuses text over bytes that are not text as a conflict; name it.
    if (
      result.outcome === "skipped" &&
      result.sourceMutation === false &&
      replacesTextOnly(intent)
    ) {
      const current = yield* Effect.promise(() =>
        inspectGuardedFile(
          resolved.target,
          intent.guardMaxBytes,
          deps.nativePublicationHelper,
          true,
        ).catch(() => null),
      );
      if (
        current &&
        !replaceableText(current, intent.guardMaxBytes) &&
        current.revision === input.expectedRevision
      )
        return yield* new WorkspaceBinaryFileError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: resolved.target,
        });
    }
    yield* receipt(input, resolved, result);
    // A concurrent writer can converge to the desired bytes without a publication by us.
    // The batch must never undo such a write.
    if (input.batchMember && result.sourceMutation === false) {
      return yield* new WorkspaceFileRevisionConflictError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: resolved.target,
        currentRevision: result.revision!,
        publicationOutcome: "unchanged",
      });
    }
    // Autosave leaves the indexed paths unchanged and the watcher applies new contents,
    // so only a new path needs the forced rescan a save would otherwise wait for.
    if (!replacesFile) yield* workspaceEntries.refresh(input.cwd);
    return {
      relativePath: resolved.named.relativePath,
      revision: result.revision!,
      ...(input.mutationId ? { mutationId: id } : {}),
    };
  });
  const createBinaryFile: WorkspaceFileMutationMethods["createBinaryFile"] = Effect.fn(
    "WorkspaceFileSystem.createBinaryFile",
  )(function* (input) {
    const id = input.mutationId ?? NodeCrypto.randomUUID(),
      intent = {
        id,
        bytes: input.bytes,
        expectedRevision: null,
        kind: "create" as const,
        condition: "absent" as const,
      };
    const replay = yield* replayTerminal(input, intent);
    if (replay) {
      yield* receipt(input, replay, replay.result);
      return {
        relativePath: replay.relativePath,
        revision: replay.result.revision!,
        mutationId: id,
      };
    }
    const resolved = yield* resolveTarget(input);
    if (input.rejectSymlinks && resolved.traversesSymlink)
      return yield* errorFor(
        input,
        resolved.target,
        new Error("The save path resolves through a symbolic link."),
      );
    const result = yield* publish(input, resolved, intent);
    yield* receipt(input, resolved, result);
    yield* workspaceEntries.refresh(input.cwd);
    return {
      relativePath: resolved.named.relativePath,
      revision: result.revision!,
      ...(input.mutationId ? { mutationId: id } : {}),
    };
  });
  const writeBinaryFile: WorkspaceFileMutationMethods["writeBinaryFile"] = Effect.fn(
    "WorkspaceFileSystem.writeBinaryFile",
  )(function* (input) {
    const id = input.mutationId ?? NodeCrypto.randomUUID();
    const intent = {
      id,
      bytes: input.bytes,
      expectedRevision: input.expectedRevision ?? null,
      kind: input.createOnly ? ("create" as const) : ("write" as const),
      condition: input.createOnly
        ? ("absent" as const)
        : input.expectedRevision === undefined
          ? ("unguarded" as const)
          : ("revision" as const),
      ...(input.expectedMutationEpoch === undefined
        ? {}
        : { expectedMutationEpoch: input.expectedMutationEpoch }),
    };
    const replay = yield* replayTerminal(input, intent);
    if (replay) {
      yield* receipt(input, replay, replay.result);
      yield* workspaceEntries.refresh(input.cwd);
      return {
        relativePath: replay.relativePath,
        revision: replay.result.revision!,
        mutationId: id,
        ...(replay.result.publicationEpoch === undefined
          ? {}
          : { publicationEpoch: replay.result.publicationEpoch }),
      };
    }
    const resolved = yield* resolveTarget(input);
    const result = yield* publish(input, resolved, intent);
    yield* receipt(input, resolved, result);
    yield* workspaceEntries.refresh(input.cwd);
    return {
      relativePath: resolved.named.relativePath,
      revision: result.revision!,
      ...(input.mutationId ? { mutationId: id } : {}),
      ...(result.publicationEpoch === undefined
        ? {}
        : { publicationEpoch: result.publicationEpoch }),
    };
  });
  const renameFile: WorkspaceFileMutationMethods["renameFile"] = Effect.fn(
    "WorkspaceFileSystem.renameFile",
  )(function* (input) {
    const replay = yield* replayTerminal(
      input,
      {
        kind: "rename",
        condition: input.expectedRevision === undefined ? "unguarded" : "revision",
        expectedRevision: input.expectedRevision ?? null,
        ...(input.expectedRevision !== undefined ? { guardMaxBytes: 1024 * 1024 } : {}),
      },
      input.destinationRelativePath,
    );
    if (replay) {
      yield* receipt(input, replay, replay.result);
      yield* workspaceEntries.refresh(input.cwd);
      return {
        relativePath: replay.relativePath,
        destinationRelativePath: input.destinationRelativePath,
        revision: replay.result.revision!,
        mutationId: input.mutationId!,
      };
    }
    const source = yield* resolveTarget(input),
      destination = yield* resolveTarget({
        cwd: input.cwd,
        relativePath: input.destinationRelativePath,
      });
    if (source.target === destination.target)
      return yield* new WorkspaceFileExistsError({
        workspaceRoot: input.cwd,
        relativePath: input.destinationRelativePath,
        resolvedPath: destination.target,
      });
    const id = input.mutationId ?? NodeCrypto.randomUUID();
    yield* refuseIdentityClaimedPlainly(input, source.target, id);
    const result = yield* publish(
      input,
      source,
      {
        id,
        expectedRevision: input.expectedRevision ?? null,
        kind: "rename",
        condition: input.expectedRevision === undefined ? "unguarded" : "revision",
        destination: destination.target,
        requestedDestination: destination.requestedPath,
        ...(input.expectedRevision !== undefined ? { guardMaxBytes: 1024 * 1024 } : {}),
      },
      destination,
    );
    yield* receipt(input, source, result);
    if (input.removeEmptyFolders) yield* pruneParents(input, source, id);
    yield* workspaceEntries.refresh(input.cwd);
    return {
      relativePath: source.named.relativePath,
      destinationRelativePath: destination.named.relativePath,
      revision: result.revision!,
      ...(input.mutationId ? { mutationId: id } : {}),
    };
  });
  const deleteFile: WorkspaceFileMutationMethods["deleteFile"] = Effect.fn(
    "WorkspaceFileSystem.deleteFile",
  )(function* (input) {
    const replay = yield* replayTerminal(input, {
      kind: "delete",
      condition: "revision",
      expectedRevision: input.expectedRevision,
      bytes: null,
      guardMaxBytes: 1024 * 1024,
    });
    if (replay) {
      yield* receipt(input, replay, replay.result);
      yield* workspaceEntries.refresh(input.cwd);
      return { relativePath: replay.relativePath, mutationId: input.mutationId! };
    }
    const resolved = yield* resolveTarget(input),
      id = input.mutationId ?? NodeCrypto.randomUUID();
    yield* refuseIdentityClaimedPlainly(input, resolved.target, id);
    const finalLink = yield* Effect.tryPromise({
      try: async () =>
        NodeFSP.lstat(resolved.requestedPath).then(
          (stat) => stat.isSymbolicLink(),
          (e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return false;
            throw e;
          },
        ),
      catch: (cause) => errorFor(input, resolved.target, cause),
    });
    if (finalLink)
      return yield* new WorkspaceFileTargetChangedError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: resolved.target,
        publicationOutcome: "unchanged",
      });
    const result = yield* publish(input, resolved, {
      id,
      bytes: null,
      expectedRevision: input.expectedRevision,
      kind: "delete",
      condition: "revision",
      guardMaxBytes: 1024 * 1024,
    });
    yield* receipt(input, resolved, result);
    if (input.removeEmptyFolders) yield* pruneParents(input, resolved, id);
    yield* workspaceEntries.refresh(input.cwd);
    return {
      relativePath: resolved.named.relativePath,
      ...(input.mutationId ? { mutationId: id } : {}),
    };
  });
  const pruneRetainedDirectory = Effect.fnUntraced(function* (
    input: RetainedMutationInput,
    resolved: Resolved,
  ): Effect.fn.Return<RetainedMutationResult, MutationError> {
    const entries = yield* Effect.tryPromise({
      try: () => NodeFSP.readdir(resolved.target, { withFileTypes: true }),
      catch: (cause) => errorFor(input, resolved.target, cause),
    });
    for (const entry of entries)
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        const relativePath = NodePath.join(resolved.relativePath, entry.name);
        const child = yield* resolveTarget({ cwd: resolved.root, relativePath });
        if (child.traversesSymlink)
          return yield* new WorkspaceFileTargetChangedError({
            workspaceRoot: input.cwd,
            relativePath,
            resolvedPath: child.target,
            publicationOutcome: "unchanged",
          });
        const pruned = yield* pruneRetainedDirectory(input, child);
        if (pruned.outcome !== "done") return pruned;
      }
    return yield* publish(
      { cwd: resolved.root, relativePath: resolved.relativePath },
      resolved,
      {
        id: keyFor(`${input.id}:directory:${resolved.target}`),
        expectedRevision: null,
        kind: "prune",
        condition: "unguarded",
        // The folder goes as part of the caller's group, under the same checks.
        ...(input.peerGuards ? { peerGuards: input.peerGuards } : {}),
      },
      undefined,
      input.retentionDirectory,
    );
  });
  const replaceFileRetained: WorkspaceRetainedFileMethods["replaceFileRetained"] = Effect.fn(
    "WorkspaceFileSystem.replaceFileRetained",
  )(function* (input) {
    const intent = {
      ...input,
      kind: input.kind ?? (input.bytes === null ? ("delete" as const) : ("write" as const)),
      condition:
        input.condition ??
        (input.expectedRevision === null ? ("absent" as const) : ("revision" as const)),
    };
    const mutationId = `overleaf-${NodeCrypto.createHash("sha256").update(`${input.retentionDirectory}\0${input.id}`).digest("hex")}`;
    const replay = yield* replayTerminal({ ...input, mutationId }, intent);
    if (replay) {
      if (replay.result.outcome === "skipped" && replay.result.failure === "unavailable")
        yield* receipt(input, replay, replay.result);
      return replay.result;
    }
    yield* Effect.tryPromise({
      try: () =>
        assertRootBinding(input.cwd, input.expectedRootIdentity, deps.nativePublicationHelper),
      catch: (cause) => errorFor(input, input.cwd, cause),
    });
    const resolved = yield* resolveTarget(input);
    if (input.bytes !== null && input.expectedRevision === null) {
      const directory = yield* Effect.tryPromise({
        try: async () =>
          NodeFSP.lstat(resolved.target).then(
            (stat) => stat.isDirectory() && !stat.isSymbolicLink(),
            (e: NodeJS.ErrnoException) => {
              if (e.code === "ENOENT") return false;
              throw e;
            },
          ),
        catch: (cause) => errorFor(input, resolved.target, cause),
      });
      if (directory) {
        // Qualified before the folder goes, as the file is again when it is published.
        yield* owned(input, resolved.target, (signal) =>
          qualifyBytePublication(input, resolved, intent, signal, false),
        );
        const pruned = yield* pruneRetainedDirectory(input, resolved);
        if (pruned.outcome !== "done") return pruned;
      }
    }
    const result = yield* publish(input, resolved, intent, undefined, input.retentionDirectory);
    if (result.outcome === "skipped" && result.failure === "unavailable")
      yield* receipt(input, resolved, result);
    yield* workspaceEntries.refresh(input.cwd);
    return result;
  });
  const removeFileRetained: WorkspaceRetainedFileMethods["removeFileRetained"] = (input) =>
    replaceFileRetained({ ...input, bytes: null, kind: "delete", condition: "revision" });
  const registerRetainedFileHistory: WorkspaceRetainedFileMethods["registerRetainedFileHistory"] =
    Effect.fn("WorkspaceFileSystem.registerRetainedFileHistory")(function* (input) {
      const root = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
      yield* owned({ cwd: input.cwd, relativePath: "." }, root, async (signal) => {
        const canonicalRoot = await NodeFSP.realpath(root),
          // A plain step's record has no binding: it finishes itself and is never settled here.
          records = (await recordsIn(input.retentionDirectory)).filter(
            ({ record }) => record?.version !== 2 || record.binding !== null,
          );
        for (const entry of records) {
          const target =
            entry.target && within(canonicalRoot, entry.target)
              ? entry.target
              : NodePath.join(canonicalRoot, ".retained-unknown-authority");
          const parent = await nearestParent(canonicalRoot, target),
            parentPath = NodePath.join(parent.rootPath, parent.parentRelativePath);
          const storage = await deps.retentionDirectoryFor(canonicalRoot, parentPath),
            id = `external-${NodeCrypto.createHash("sha256").update(entry.directory).digest("hex")}`;
          const index = await prepareRetainedDirectory(storage, id, helperFor());
          const rootBinding = await observedDirectoryBinding(helperFor(), canonicalRoot);
          const privateBinding = await observedDirectoryBinding(helperFor(), entry.directory);
          const indexBinding = await observedDirectoryBinding(helperFor(), index);
          const bindings = await bindingsFor(
            [{ ...rootBinding, mode: "exclusive" }, privateBinding, indexBinding],
            [entry],
            () => true,
          );
          await withNativeFilePublicationLease(
            helperFor(),
            bindings,
            async () => {
              await durableJson(NodePath.join(index, "reference.json"), {
                version: 1,
                recordDirectory: entry.directory,
                target: entry.target ?? target,
                requestedPath: entry.requestedPath ?? target,
                mutationId: entry.mutationId,
              });
            },
            { mode: "exclusive", signal },
          );
        }
      });
    });
  /** Counts folders a retained write's leases can bind per written folder: up to
   * `/`, the step's record, shared identity/index records, and each unfinished
   * record held. Canonical spelling; unmade folders count as they will be. This
   * is never less than what the leases bind. */
  const retainedWriteFolders: WorkspaceRetainedFileMethods["retainedWriteFolders"] = Effect.fn(
    "WorkspaceFileSystem.retainedWriteFolders",
  )(function* (input) {
    const root = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
    return yield* Effect.tryPromise({
      try: async () => {
        /** `path` with its standing part resolved as the file system resolves it. */
        const canonical = async (path: string): Promise<string> => {
          try {
            return await NodeFSP.realpath(path);
          } catch (cause) {
            if (!isNodeError(cause, "ENOENT") && !isNodeError(cause, "ENOTDIR")) throw cause;
            const parent = NodePath.dirname(path);
            return parent === path
              ? path
              : NodePath.join(await canonical(parent), NodePath.basename(path));
          }
        };
        const chain = (folder: string, into: Set<string>) => {
          for (let current = folder; ; current = NodePath.dirname(current)) {
            into.add(current);
            if (NodePath.dirname(current) === current) return;
          }
        };
        const canonicalRoot = await canonical(root),
          storage = await canonical(await deps.resolveRetentionStorageDirectory());
        const shared = new Set<string>();
        chain(NodePath.join(await canonical(input.retentionDirectory), "record"), shared);
        chain(NodePath.join(storage, "mutation-identities", "identity"), shared);
        chain(NodePath.join(storage, "folder", "index"), shared);
        for (const entry of await recordsUnderRoot(canonicalRoot)) {
          if (finished(entry)) continue;
          chain(entry.directory, shared);
          chain(NodePath.dirname(entry.target ?? canonicalRoot), shared);
          if (entry.record?.version === 2 && entry.record.destination !== null)
            chain(NodePath.dirname(entry.record.destination), shared);
        }
        // Each written path's folder; and where a folder (not a link) stands in a
        // file's place, every folder below it, each removed by a write of its own
        // (`pruneRetainedDirectory`).
        const written = new Set<string>();
        for (const path of input.relativePaths) {
          const absolute = NodePath.join(canonicalRoot, path);
          const parent = await canonical(NodePath.dirname(absolute));
          written.add(parent);
          const target = NodePath.join(parent, NodePath.basename(absolute));
          const stat = await NodeFSP.lstat(target).catch(() => null);
          if (!stat?.isDirectory()) continue;
          const below = [target];
          for (let folder = below.pop(); folder !== undefined; folder = below.pop()) {
            written.add(folder);
            for (const entry of await NodeFSP.readdir(folder, { withFileTypes: true }))
              if (entry.isDirectory()) below.push(NodePath.join(folder, entry.name));
          }
        }
        let largest = 0;
        for (const folder of written) {
          const folders = new Set(shared);
          chain(folder, folders);
          largest = Math.max(largest, folders.size);
        }
        return largest;
      },
      catch: (cause) => errorFor({ cwd: input.cwd, relativePath: "." }, root, cause),
    });
  });
  const withSettledFileRead: WorkspaceFileMutationMethods["withSettledFileRead"] =
    Effect.fnUntraced(function* <A, E, R>(
      input: { cwd: string; relativePath: string },
      read: (
        attention: ProjectFilePublicationAttention | null,
        settlement: WorkspaceFileReadSettlement,
      ) => Effect.Effect<A, E, R>,
    ) {
      const context = yield* Effect.context<R>();
      const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
      const exit = yield* owned(input, normalized, (signal) =>
        withRoot(
          normalized,
          async (_root, records, rootBinding, parentBinding) => {
            const resolved = await runPromise(resolveTarget(input, true));
            const physicalParent = within(resolved.root, resolved.physicalTarget)
              ? await nearestParent(resolved.root, resolved.physicalTarget)
              : null;
            const currentMissing = await proveMissing(resolved, rootBinding, parentBinding);
            const readExit = await Effect.runPromiseExitWith(context)(
              read(await attentionFor(records, resolved), { currentMissing }),
              { signal },
            );
            const after = await runPromise(resolveTarget(input, true));
            if (
              after.root !== resolved.root ||
              after.target !== resolved.target ||
              after.physicalTarget !== resolved.physicalTarget ||
              (physicalParent && !(await bindingCurrent(physicalParent)))
            )
              throw new RetainedMutationError(
                "target",
                "Captured read alias or physical parent changed before the callback retired.",
                "read-binding",
              );
            if (
              !(await bindingCurrent(rootBinding)) ||
              (parentBinding && !(await bindingCurrent(parentBinding))) ||
              (currentMissing && !(await proveMissing(resolved, rootBinding, parentBinding)))
            )
              throw new RetainedMutationError(
                "target",
                "Captured read authority changed before the callback retired.",
                "read-binding",
              );
            return readExit;
          },
          signal,
          input.relativePath,
        ),
      );
      return Exit.isFailure(exit) ? yield* Effect.failCause(exit.cause) : exit.value;
    });
  const listFileVersions: WorkspaceFileMutationMethods["listFileVersions"] = Effect.fn(
    "WorkspaceFileSystem.listFileVersions",
  )(function* (input) {
    const resolved = yield* resolveTarget(input, true);
    return yield* owned(input, resolved.target, (signal) =>
      withParent(
        resolved,
        async (records) => {
          const versions: ProjectListFileVersionsResult["versions"][number][] = [];
          let retainedBytes = 0;
          for (const entry of records)
            for (const leaf of retainedFileNames) {
              // A copy whose discard has not finished stays listed, so it can be discarded again.
              if (
                entry.record?.version === 2 &&
                entry.record.discarded.includes(leaf) &&
                !(entry.record.discarding ?? []).includes(leaf)
              )
                continue;
              const file = NodePath.join(entry.directory, leaf);
              let stat;
              try {
                stat = await NodeFSP.lstat(file);
              } catch (e) {
                if (isNodeError(e, "ENOENT")) continue;
                throw e;
              }
              if (
                entry.record?.version === 2 &&
                entry.record.outcome === "done" &&
                entry.record.publication === "create" &&
                leaf === "slot" &&
                sameIdentity(
                  await fileIdentity(file, deps.nativePublicationHelper),
                  await fileIdentity(resolved.target, deps.nativePublicationHelper),
                )
              )
                continue;
              retainedBytes += stat.size;
              versions.push({
                versionId: `${keyFor(entry.mutationId)}:${leaf}`,
                mutationId: entry.mutationId,
                retainedPath: await retainedViewPath(
                  entry.directory,
                  leaf,
                  entry.target ?? resolved.target,
                  deps.nativePublicationHelper,
                ),
                revision: stat.isFile() && !stat.isSymbolicLink() ? await fileRevision(file) : null,
                byteLength: stat.size,
                retainedAt:
                  entry.record?.version === 2 ? entry.record.retainedAt : stat.birthtimeMs,
              });
            }
          versions.sort(
            (a, b) => b.retainedAt - a.retainedAt || a.versionId.localeCompare(b.versionId),
          );
          return {
            versions,
            retainedBytes,
            limitBytes: deps.retentionLimitBytes ?? null,
            attention: await attentionFor(records, resolved),
          };
        },
        signal,
        // Listing only adds views.
        () => false,
      ),
    );
  });
  const discardFileVersion: WorkspaceFileMutationMethods["discardFileVersion"] = Effect.fn(
    "WorkspaceFileSystem.discardFileVersion",
  )(function* (input) {
    const resolved = yield* resolveTarget(input, true);
    return yield* owned(input, resolved.target, (signal) =>
      withParent(
        resolved,
        async (records, lease) => {
          const match = /^(mutation-[a-f0-9]{64}):(slot|retained|provisional)$/u.exec(
            input.versionId,
          );
          if (!match)
            throw new RetainedMutationError(
              "intent",
              "Invalid retained version identity.",
              input.versionId,
            );
          const found = records.find((entry) => keyFor(entry.mutationId) === match[1]);
          if (!found)
            throw new RetainedMutationError(
              "target",
              "Retained version is not bound to this target.",
              input.versionId,
            );
          // Only an empty kept folder goes (a single `rmdir`): one with anything in
          // it is refused before the discard marks anything.
          const copy = NodePath.join(found.directory, match[2]!);
          const kept = await NodeFSP.lstat(copy).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== "ENOENT") throw e;
            return null;
          });
          if (kept?.isDirectory() && (await NodeFSP.readdir(copy)).length > 0)
            throw new RetainedMutationError(
              "unavailable",
              "A kept folder with anything in it cannot be discarded.",
              found.mutationId,
              [],
              { refusal: "kept-folder-not-empty" },
            );
          if (found.record?.version === 2) {
            if (found.record.phase !== "done")
              throw new RetainedMutationError(
                "recovery",
                "An active retained object cannot be discarded.",
                found.mutationId,
              );
            const leaf = match[2] as (typeof retainedFileNames)[number];
            // The mark is durable before anything goes; the removals finish under it.
            const marked = {
              ...found.record,
              discarded: [...new Set([...found.record.discarded, leaf])],
              discarding: [...new Set([...(found.record.discarding ?? []), leaf])],
              generation: found.record.generation + 1,
            };
            await durableJson(NodePath.join(found.directory, "record.json"), marked);
            await finishDiscard(lease, found.directory, marked);
            return { versionId: input.versionId };
          }
          // A legacy record: its tombstone is the durable mark, written before the removals.
          await durableJson(NodePath.join(found.directory, `discard-${match[2]}.json`), {
            version: 1,
            discarded: true,
          });
          await removeDiscarded(lease, found.directory, found.target ?? resolved.target, [
            match[2] as (typeof retainedFileNames)[number],
          ]);
          return { versionId: input.versionId };
        },
        signal,
        // Only the record whose copy goes.
        (entry) => input.versionId.startsWith(`${keyFor(entry.mutationId)}:`),
      ),
    );
  });
  const resolveFileMutation: WorkspaceFileMutationMethods["resolveFileMutation"] = Effect.fn(
    "WorkspaceFileSystem.resolveFileMutation",
  )(function* (input) {
    const resolved = yield* resolveTarget(input, true);
    return yield* owned(input, resolved.target, (signal) =>
      withParent(
        resolved,
        async (records, _lease, rootBinding, parentBinding) => {
          const found = records.find((entry) => entry.mutationId === input.recoveryId);
          if (!found || !(await requiresAttention(found)))
            throw new RetainedMutationError(
              "intent",
              "No retained attention exists for this recovery reference.",
              input.recoveryId,
            );
          if (found.target === null)
            throw new RetainedMutationError(
              "recovery",
              "This journal has no provable target; accepting one file cannot resolve unknown workspace authority.",
              found.mutationId,
              await retainedPaths(found.directory),
            );
          const oldReview = await readOptional(
            NodePath.join(found.directory, "review.json"),
            decodeReview,
          );
          if (oldReview) {
            if (
              oldReview.target !== resolved.target ||
              oldReview.revision !== input.currentRevision
            )
              throw new RetainedMutationError(
                "intent",
                "Recovery acceptance identity was reused with a different reviewed revision.",
                input.recoveryId,
              );
            return { recoveryId: input.recoveryId, revision: oldReview.revision };
          }
          if (!(await bindingCurrent(rootBinding)))
            throw new RetainedMutationError(
              "target",
              "Current root authority changed during recovery review.",
              input.recoveryId,
            );
          const binding = await nearestParent(resolved.root, resolved.target),
            before = await fileIdentity(resolved.target, deps.nativePublicationHelper),
            snapshot = await inspectGuardedFile(
              resolved.target,
              undefined,
              deps.nativePublicationHelper,
            );
          const revision = snapshot?.revision ?? null;
          if (input.currentRevision === null) {
            if (!(await proveMissing(resolved, rootBinding, parentBinding)))
              throw new RetainedMutationError(
                "target",
                "Only observed current-root absence can acknowledge missing current.",
                input.recoveryId,
              );
          } else if (
            !before ||
            !snapshot ||
            revision !== input.currentRevision ||
            !sameIdentity(before, snapshot.identity) ||
            !sameIdentity(
              before,
              await fileIdentity(resolved.target, deps.nativePublicationHelper),
            ) ||
            !(await bindingCurrent(binding)) ||
            !(await bindingCurrent(rootBinding))
          )
            throw new RetainedMutationError(
              "target",
              "The exact displayed current file changed; review it again before acceptance.",
              input.recoveryId,
            );
          // Current root/parent authority is explicitly acknowledged; old paths are never restored or reauthorized.
          await durableJson(NodePath.join(found.directory, "review.json"), {
            version: 1,
            rootPath: resolved.root,
            target: resolved.target,
            rootIdentity: binding.rootIdentity,
            parentIdentity: binding.parentIdentity,
            revision,
          });
          return { recoveryId: input.recoveryId, revision };
        },
        signal,
        // Only the record being accepted.
        (entry) => entry.mutationId === input.recoveryId,
      ),
    );
  });
  const recordsUnderRoot = async (root: string) =>
    (await allRecords()).filter(
      (entry) =>
        entry.target === null ||
        within(root, entry.target) ||
        (entry.record?.version === 2 &&
          entry.record.destination !== null &&
          within(root, entry.record.destination)),
    );
  const withRoot = async <A>(
    cwd: string,
    body: (
      root: string,
      records: Stored[],
      rootBinding: NativeFileLeaseBinding,
      parentBinding: NativeFileLeaseBinding | null,
    ) => Promise<A>,
    signal: AbortSignal,
    readPath?: string,
  ) => {
    const root = await NodeFSP.realpath(cwd),
      binding = await observedDirectoryBinding(helperFor(), root);
    const target = readPath === undefined ? null : NodePath.resolve(root, readPath);
    const parent =
      target !== null && within(root, target) && target !== root
        ? await nearestParent(root, target).catch(() => null)
        : null;
    return withOwnership(
      [
        { ...binding, mode: "exclusive" },
        ...(parent ? [{ ...parent, mode: "exclusive" as const }] : []),
      ],
      () => recordsUnderRoot(root),
      async (records, lease) => {
        if (!(await bindingCurrent(binding)))
          throw new RetainedMutationError(
            "target",
            "Current root authority changed while waiting for ownership.",
            "root-binding",
          );
        const settled = await settle(records, lease);
        if (!(await bindingCurrent(binding)))
          throw new RetainedMutationError(
            "target",
            "Current root authority changed during settlement.",
            "root-binding",
          );
        // The root lease keeps every record under it as it is: only settlement changes them.
        return body(root, settled ? await recordsUnderRoot(root) : records, binding, parent);
      },
      signal,
      // Settlement and the epoch only read finished records; a read's attention only
      // adds views to the records still asking for it.
      () => false,
    );
  };
  /** The current epoch in the scope of `token`, to compare with it. */
  const epochLike = async (token: string, root: string, records: ReadonlyArray<Stored>) =>
    epochFor(root, records, await plainStanding(root, isDeclared(token)));
  const epochFor = async (
    root: string,
    records: ReadonlyArray<Stored>,
    standing: PlainStanding,
  ) => {
    const identity = await directoryIdentity(root, deps.nativePublicationHelper),
      hash = NodeCrypto.createHash("sha256");
    hash.update(`${identity.dev}:${identity.ino}\n`);
    hash.update(plainEpochComponent(standing));
    for (const entry of [...records].sort((a, b) => a.directory.localeCompare(b.directory))) {
      const record = entry.record;
      if (!record || record.version === 1) {
        if (!entry.target || !within(root, entry.target))
          throw new RetainedMutationError(
            "recovery",
            "Build input has unknown publication authority.",
            entry.mutationId,
            await retainedPaths(entry.directory),
          );
        const resolved = await runPromise(
          resolveTarget({ cwd: root, relativePath: NodePath.relative(root, entry.target) }, true),
        );
        if (!(await reviewed(entry, resolved)))
          throw new RetainedMutationError(
            "recovery",
            "Build input has unreviewed legacy publication attention.",
            entry.mutationId,
            await retainedPaths(entry.directory),
          );
        hash.update(`${entry.target}\0${entry.mutationId}\0legacy-attention\n`);
        continue;
      }
      if (record.phase !== "done")
        throw new RetainedMutationError(
          "recovery",
          "Build input has unretired publication authority.",
          entry.mutationId,
          await retainedPaths(entry.directory),
        );
      if (await requiresAttention(entry)) {
        const relativePath = NodePath.relative(root, record.target);
        const resolved = await runPromise(resolveTarget({ cwd: root, relativePath }, true));
        if (!(await reviewed(entry, resolved)))
          throw new RetainedMutationError(
            "recovery",
            "Build input has unresolved retained attention.",
            entry.mutationId,
            await retainedPaths(entry.directory),
          );
      }
      // Version discard, view creation, generation counters and review bookkeeping do not mutate sources.
      if (record.sourceMutation === false) continue;
      hash.update(
        `${record.target}\0${record.destination ?? ""}\0${record.mutationId}\0${record.outcome}\0${record.publishedRevision ?? ""}\0${record.publishedIdentity?.dev ?? ""}:${record.publishedIdentity?.ino ?? ""}\n`,
      );
    }
    return epochToken(standing, hash.digest("hex"));
  };
  const getMutationEpoch: WorkspaceFileMutationMethods["getMutationEpoch"] = Effect.fn(
    "WorkspaceFileSystem.getMutationEpoch",
  )(function* (input) {
    // The epoch is workspace-wide so its token can be consumed by the short root publication fence.
    const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
    return yield* owned({ cwd: input.cwd, relativePath: "." }, normalized, (signal) =>
      withRoot(
        normalized,
        async (root, records) =>
          epochFor(root, records, await plainStanding(root, input.scope === "declared")),
        signal,
      ),
    );
  });
  const withSettledWorkspaceRead: WorkspaceFileMutationMethods["withSettledWorkspaceRead"] =
    Effect.fnUntraced(function* <A, E, R>(
      input: { cwd: string; relativePath?: string },
      read: (
        attention: ProjectFilePublicationAttention | null,
        settlement: WorkspaceFileReadSettlement,
      ) => Effect.Effect<A, E, R>,
    ) {
      const context = yield* Effect.context<R>();
      const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
      const exit = yield* owned(
        { cwd: input.cwd, relativePath: input.relativePath ?? "." },
        normalized,
        (signal) =>
          withRoot(
            normalized,
            async (root, records, rootBinding, parentBinding) => {
              let attention: ProjectFilePublicationAttention | null = null,
                currentMissing = false;
              let resolved: Resolved | null = null;
              let physicalParent: NativeFileLeaseBinding | null = null;
              const path = input.relativePath,
                target = path === undefined ? null : NodePath.resolve(root, path);
              if (target !== null && target !== root && within(root, target)) {
                resolved = await runPromise(
                  resolveTarget({ cwd: root, relativePath: NodePath.relative(root, target) }, true),
                );
                physicalParent = within(resolved.root, resolved.physicalTarget)
                  ? await nearestParent(resolved.root, resolved.physicalTarget)
                  : null;
                attention = await attentionFor(records, resolved);
                currentMissing = await proveMissing(resolved, rootBinding, parentBinding);
              }
              const readExit = await Effect.runPromiseExitWith(context)(
                read(attention, { currentMissing }),
                { signal },
              );
              if (resolved) {
                const after = await runPromise(
                  resolveTarget(
                    { cwd: input.cwd, relativePath: NodePath.relative(root, target!) },
                    true,
                  ),
                );
                if (
                  after.root !== resolved.root ||
                  after.target !== resolved.target ||
                  after.physicalTarget !== resolved.physicalTarget ||
                  (physicalParent && !(await bindingCurrent(physicalParent)))
                )
                  throw new RetainedMutationError(
                    "target",
                    "Captured workspace-read alias or physical parent changed before the callback retired.",
                    "read-binding",
                  );
              }
              if (
                !(await bindingCurrent(rootBinding)) ||
                (parentBinding && !(await bindingCurrent(parentBinding))) ||
                (currentMissing &&
                  resolved &&
                  !(await proveMissing(resolved, rootBinding, parentBinding)))
              )
                throw new RetainedMutationError(
                  "target",
                  "Captured workspace-read authority changed before the callback retired.",
                  "read-binding",
                );
              return readExit;
            },
            signal,
            input.relativePath,
          ),
      );
      return Exit.isFailure(exit) ? yield* Effect.failCause(exit.cause) : exit.value;
    });
  const withWorkspacePublicationFence: WorkspaceFileMutationMethods["withWorkspacePublicationFence"] =
    Effect.fnUntraced(function* <A, E, R>(
      input: { cwd: string; expectedEpoch: string },
      commit: () => Effect.Effect<A, E, R>,
    ) {
      const context = yield* Effect.context<R>();
      const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
      const exit = yield* owned({ cwd: input.cwd, relativePath: "." }, normalized, (signal) =>
        withRoot(
          normalized,
          async (root, records) => {
            if ((await epochLike(input.expectedEpoch, root, records)) !== input.expectedEpoch)
              throw new RetainedMutationError(
                "target",
                "Workspace mutated after build admission.",
                "build-fence",
              );
            return Effect.runPromiseExitWith(context)(commit(), { signal });
          },
          signal,
        ),
      );
      return Exit.isFailure(exit) ? yield* Effect.failCause(exit.cause) : exit.value;
    });
  /** Every mutation on a host without native publication authority, behind one lock. */
  function makePlainHostMethods(): WorkspaceFileMutationMethods {
    // Serialize overlapping roots, not unrelated roots, and do not let queued waiters block
    // unrelated nested acquisitions. A callback must never wait for its own or an overlapping root.
    const active = new Set<string>();
    const waiting: { readonly root: string; readonly start: () => void }[] = [];
    const overlaps = (a: string, b: string) => a === b || within(a, b) || within(b, a);
    const pump = () => {
      for (let index = 0; index < waiting.length;) {
        const waiter = waiting[index]!;
        if ([...active].some((key) => overlaps(rootOf(key), waiter.root))) {
          index++;
          continue;
        }
        waiting.splice(index, 1);
        waiter.start();
      }
    };
    const cancelled = () =>
      new RetainedMutationError(
        "unavailable",
        "Publication acquisition cancelled before namespace work.",
        "cancelled",
      );
    /** Runs `run` while owning `root`; a request cancelled while it waits never runs. */
    const owning = async <A>(root: string, signal: AbortSignal, run: () => Promise<A>) => {
      if (signal.aborted) throw cancelled();
      const key = `${root}\0${NodeCrypto.randomUUID()}`;
      await new Promise<void>((resolve, reject) => {
        const waiter = {
          root,
          start: () => {
            signal.removeEventListener("abort", abandon);
            active.add(key);
            resolve();
          },
        };
        const abandon = () => {
          const index = waiting.indexOf(waiter);
          if (index < 0) return;
          waiting.splice(index, 1);
          reject(cancelled());
          pump();
        };
        signal.addEventListener("abort", abandon, { once: true });
        waiting.push(waiter);
        pump();
        if (deps.publicationEvents && waiting.includes(waiter))
          Queue.offerUnsafe(deps.publicationEvents, { _tag: "Waiting", root });
      });
      try {
        return await run();
      } finally {
        active.delete(key);
        pump();
      }
    };
    // `active` holds root keys; overlap is judged on the root part.
    const rootOf = (key: string) => key.slice(0, key.indexOf("\0"));
    const plainEpochOf = async (root: string, standing: PlainStanding) => {
      // The host's own identity: a workspace epoch must not need the native helper.
      const identity = await hostDirectoryIdentity(root);
      return epochToken(
        standing,
        NodeCrypto.createHash("sha256")
          .update(`${identity.dev}:${identity.ino}\n${plainEpochComponent(standing, true)}`)
          .digest("hex"),
      );
    };
    const unavailable = (input: { cwd: string; relativePath?: string }) =>
      Effect.fail(
        errorFor(
          { cwd: input.cwd, relativePath: input.relativePath ?? "." },
          input.cwd,
          new RetainedMutationError(
            "unavailable",
            "Retained file versions need native publication, which this host does not provide.",
            "plain-host",
          ),
        ),
      );
    /** The requested path still resolves as it did before the wait for ownership. */
    const stillResolves = async (
      input: { cwd: string; relativePath: string },
      resolved: Resolved,
      id: string,
    ) => {
      const exit = await runPromise(Effect.exit(resolveTarget(input)));
      if (
        Exit.isFailure(exit) ||
        exit.value.root !== resolved.root ||
        exit.value.target !== resolved.target ||
        exit.value.requestedPath !== resolved.requestedPath
      )
        throw new RetainedMutationError(
          "target",
          "The requested path resolved differently after waiting for ownership.",
          id,
        );
    };
    const publishBytes = Effect.fnUntraced(function* (
      input: { cwd: string; relativePath: string; rejectSymlinks?: true },
      intent: PlainIntent,
    ) {
      const resolved = yield* resolveTarget(input);
      if (input.rejectSymlinks && resolved.traversesSymlink)
        return yield* errorFor(
          input,
          resolved.target,
          new Error("The save path resolves through a symbolic link."),
        );
      const replacesFile = yield* Effect.promise(() =>
        NodeFSP.lstat(resolved.target).then(
          () => true,
          () => false,
        ),
      );
      const result = yield* owned(input, resolved.target, async (signal) => {
        // Claimed before waiting, so a different intent with this id is refused at once.
        const release = claimPlain(intent.id, plainFingerprint(resolved, intent));
        try {
          return await owning(resolved.root, signal, async () => {
            await stillResolves(input, resolved, intent.id);
            return admitPlain(input, resolved, intent, (standing) =>
              plainEpochOf(resolved.root, standing),
            );
          });
        } finally {
          release();
        }
      });
      // The watcher applies new contents, so only a new path needs a rescan.
      if (!replacesFile) yield* workspaceEntries.refresh(input.cwd);
      return { relativePath: resolved.named.relativePath, result };
    });
    const missing = (path: string) =>
      NodeFSP.lstat(path).then(
        () => false,
        (e: unknown) => {
          if (isNodeError(e, "ENOENT") || isNodeError(e, "ENOTDIR")) return true;
          throw e;
        },
      );
    /** Removes a folder holding nothing but empty folders; anything else stays and is reported. */
    const removeEmptyFolders = async (folder: string) => {
      const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => undefined);
      if (entries === undefined) return;
      for (const entry of entries)
        if (entry.isDirectory()) await removeEmptyFolders(NodePath.join(folder, entry.name));
      await NodeFSP.rmdir(folder).catch(() => undefined);
    };
    /** Removes folders a move or delete left empty, up to (not including) the root. */
    const pruneEmptyParents = async (root: string, target: string) => {
      for (let folder = NodePath.dirname(target); within(root, folder) && folder !== root;) {
        try {
          await NodeFSP.rmdir(folder);
        } catch {
          return;
        }
        folder = NodePath.dirname(folder);
      }
    };
    const realpathForRead = deps.realpathForRead ?? NodeFSP.realpath;
    /**
     * Reads run while owning the root, so they never pair a newer epoch with older bytes.
     * `missingOf` names the path whose absence the read should report, if any.
     */
    const ownedRead = Effect.fn("WorkspaceFileMutations.ownedRead")(function* <A, E, R>(
      input: { cwd: string; relativePath?: string },
      missingOf: (root: string) => Promise<boolean>,
      read: (
        attention: ProjectFilePublicationAttention | null,
        settlement: WorkspaceFileReadSettlement,
      ) => Effect.Effect<A, E, R>,
    ) {
      const context = yield* Effect.context<R>();
      const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
      const exit = yield* owned(
        { cwd: input.cwd, relativePath: input.relativePath ?? "." },
        normalized,
        async (signal) => {
          const root = await realpathForRead(normalized);
          // A plain read publishes nothing, so the host's own identity tells it the folder stayed
          // the same; on Windows reads then work even when the native helper is unavailable.
          const identity = await hostDirectoryIdentity(root);
          return owning(root, signal, async () => {
            const exit = await Effect.runPromiseExitWith(context)(
              read(null, { currentMissing: await missingOf(root) }),
              { signal },
            );
            // What was read must not answer for a different folder now at this path.
            const stillRoot = await realpathForRead(normalized)
              .then(async (current) =>
                current === root
                  ? sameIdentity(await hostDirectoryIdentity(root), identity)
                  : false,
              )
              .catch(() => false);
            if (!stillRoot)
              throw new RetainedMutationError(
                "target",
                "The workspace changed while it was being read.",
                "read-binding",
              );
            return exit;
          });
        },
      );
      return Exit.isFailure(exit) ? yield* Effect.failCause(exit.cause) : exit.value;
    });
    const settledFileRead: WorkspaceFileMutationMethods["withSettledFileRead"] = (input, read) =>
      ownedRead(
        input,
        async () => missing((await runPromise(resolveTarget(input, true, realpathForRead))).target),
        read,
      );
    // As the native read: only a path inside the root is checked for absence.
    const settledWorkspaceRead: WorkspaceFileMutationMethods["withSettledWorkspaceRead"] = (
      input,
      read,
    ) =>
      ownedRead(
        input,
        async (root) => {
          const path = input.relativePath;
          const target = path === undefined ? null : NodePath.resolve(root, path);
          if (target === null || target === root || !within(root, target)) return false;
          const resolved = await runPromise(
            resolveTarget(
              { cwd: root, relativePath: NodePath.relative(root, target) },
              true,
              realpathForRead,
            ),
          );
          return missing(resolved.target);
        },
        read,
      );
    /**
     * One file of an Overleaf apply: checked, its earlier bytes kept in the step's folder, then
     * published like any save, under the same ownership. The record only says how far it got.
     * Running a step again looks at the file and finishes it, so a crash needs no recovery.
     */
    const applyStep = async (
      input: RetainedMutationInput,
      resolved: Resolved,
      kind: NonNullable<RetainedMutationInput["kind"]>,
      condition: NonNullable<RetainedMutationInput["condition"]>,
    ): Promise<RetainedMutationResult> => {
      await sweepTemporaries(resolved.target);
      const directory = await prepareRetainedDirectory(
        input.retentionDirectory,
        input.id,
        helperFor(),
      );
      const desired = input.bytes == null ? null : bytesRevision(input.bytes);
      const previous = await readRetainedRecord(directory, deps.nativePublicationHelper).catch(
        (cause: unknown) => {
          if (isNodeError(cause, "ENOENT")) return null;
          throw cause;
        },
      );
      if (
        previous !== null &&
        (previous.target !== resolved.target ||
          previous.expected !== input.expectedRevision ||
          previous.desired !== desired)
      )
        throw new RetainedMutationError(
          "intent",
          "A step's record belongs to a different write.",
          input.id,
        );
      if (previous?.version === 2 && previous.phase === "done")
        return (await retainedMutationReceipt(directory, deps.nativePublicationHelper))!;
      let record: RetainedRecord =
        previous?.version === 2
          ? previous
          : {
              version: 2,
              mutationId: input.mutationId ?? input.id,
              target: resolved.target,
              destination: null,
              kind,
              condition,
              publication: "capture",
              expected: input.expectedRevision,
              desired,
              executable: input.executable ?? false,
              guardMaxBytes: input.guardMaxBytes ?? null,
              ...(input.peerGuards ? { peerGuards: input.peerGuards } : {}),
              binding: null,
              destinationBinding: null,
              phase: "preparing",
              installBoundary: true,
              stagedIdentity: null,
              capturedIdentity: null,
              provisionalIdentity: null,
              publishedIdentity: null,
              publishedRevision: null,
              currentRevision: null,
              sourceMutation: false,
              failure: null,
              visibleRetentionPath: input.visibleRetentionPath ?? null,
              retainedAt: await runPromise(Clock.currentTimeMillis),
              generation: 0,
              discarded: [],
              reviewedBinding: null,
              reviewedRevision: null,
              outcome: null,
            };
      const save = async (patch: Partial<RetainedRecord>) => {
        record = { ...record, ...patch, generation: record.generation + 1 } as RetainedRecord;
        await durableJson(NodePath.join(directory, "record.json"), record);
      };
      const point = async (name: MutationPoint) => deps.retainedHooks?.at?.(name);
      const finish = async (
        outcome: RetainedMutationResult["outcome"],
        failure: RetainedRecord["failure"] = null,
      ) => {
        await save({ phase: "done", outcome, failure });
        await point("done");
        return (await retainedMutationReceipt(directory, deps.nativePublicationHelper))!;
      };
      await save({});
      await point("intent");
      const target = resolved.target;
      const standing = await NodeFSP.lstat(target).then(
        (stat) => stat,
        (cause: unknown) => {
          if (isNodeError(cause, "ENOENT") || isNodeError(cause, "ENOTDIR")) return null;
          throw cause;
        },
      );
      const snapshot = standing?.isFile()
        ? await inspectGuardedFile(target, undefined, deps.nativePublicationHelper)
        : null;
      // A file can take the place of a folder the plan emptied, once the group's checks pass.
      const folderGivesWay =
        standing?.isDirectory() === true && input.bytes != null && input.expectedRevision === null;
      const current = snapshot?.revision ?? null;
      // A crash can come after the bytes landed: the file itself says so.
      if (record.sourceMutation === true && current === desired && current !== record.expected) {
        await save({ publishedRevision: desired });
        return finish("done");
      }
      await save({ currentRevision: current });
      if (standing !== null && snapshot === null && !folderGivesWay)
        return finish("skipped", "target");
      if (condition === "absent" && standing !== null && !folderGivesWay)
        return finish("skipped", "exists");
      if (condition === "revision" && current !== input.expectedRevision)
        return finish("skipped", "revision");
      const kept = NodePath.join(directory, "retained");
      if (snapshot) {
        const limit = input.retentionLimitBytes ?? deps.retentionLimitBytes;
        if (
          limit != null &&
          (await retainedStorageBytes(input.retentionDirectory, deps.nativePublicationHelper)) +
            snapshot.byteLength >
            limit
        )
          throw new RetainedMutationError(
            "unavailable",
            "Retained storage cannot admit this mutation.",
            input.id,
          );
        await NodeFSP.copyFile(target, kept);
        if ((await fileRevision(kept)) !== current) return finish("skipped", "revision");
        await flushCopy(kept);
        await syncDirectory(directory);
        // The step's own copy above is the one that counts; this one shows in the file's menu.
        await keepEarlierVersion(target, snapshot, undefined, { always: true }).catch(
          () => undefined,
        );
      }
      await point("prepared");
      // Last, so a neighbor changed while the copy was made stops the step too.
      if (
        (condition === "revision" && (await fileRevision(target)) !== input.expectedRevision) ||
        !(await peersIntact(input.cwd, target, input.peerGuards ?? []))
      )
        return finish("skipped", "revision");
      await save({ phase: "publishing", sourceMutation: true });
      await point("checked");
      if (input.expectedRevision === null) await point("create-staged");
      const fields = {
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: target,
        publicationOutcome: "unchanged" as const,
      };
      /** The file changed at the last moment: it stays as it is, and the step changed nothing. */
      const settleUntouched = async () => {
        await save({ sourceMutation: false });
        return finish("skipped", "revision");
      };
      if (folderGivesWay) {
        await removeEmptyFolders(target);
        await point("called");
        if ((await fileIdentity(target, deps.nativePublicationHelper)) !== null)
          return finish("skipped", "target");
      }
      try {
        if (input.bytes == null) {
          if ((await fileRevision(target)) !== input.expectedRevision)
            return await settleUntouched();
          // The original itself moves in, so a program still holding it writes into the copy.
          const advance = await plainPublication([target], { changesNames: true });
          advance();
          await replaceByRename(target, kept)
            .catch(async (cause: unknown) => {
              if (!isNodeError(cause, "EXDEV")) throw new PlainPublicationUnchangedError({ cause });
              await NodeFSP.unlink(target);
            })
            .finally(() => advance());
        } else {
          try {
            await publishPlainly(
              resolved,
              {
                id: input.id,
                kind,
                condition,
                expectedRevision: input.expectedRevision,
                bytes: input.bytes,
                ...(input.executable === undefined ? {} : { executable: input.executable }),
              },
              snapshot,
              fields,
              null,
              async () => undefined,
            );
          } finally {
            // Text a sync wrote isn't the editor's own, so the next save keeps a copy of it.
            lastSaved.delete(resolved.target);
          }
          if (HostProcess.Platform.defaultValue() !== "win32" && snapshot) {
            const { mode } = await NodeFSP.stat(target);
            await NodeFSP.chmod(target, input.executable ? mode | 0o111 : mode & ~0o111);
          }
        }
      } catch (cause) {
        if (isRevisionConflict(cause) || cause instanceof RetainedMutationError)
          return await settleUntouched();
        if (!isPlainPublicationUnchangedError(cause)) throw cause;
        await save({ sourceMutation: false });
        return finish("skipped", "unavailable");
      }
      await point("displaced");
      await point("called");
      await point("installed");
      if ((await fileRevision(target)) !== desired) return finish("attention", "recovery");
      await save({ publishedRevision: desired });
      return finish("done");
    };
    const replacePlainly: WorkspaceRetainedFileMethods["replaceFileRetained"] = Effect.fn(
      "WorkspaceFileSystem.replaceFilePlainly",
    )(function* (input) {
      const kind = input.kind ?? (input.bytes === null ? "delete" : "write");
      const condition =
        input.condition ?? (input.expectedRevision === null ? "absent" : "revision");
      yield* Effect.tryPromise({
        try: () =>
          assertRootBinding(input.cwd, input.expectedRootIdentity, deps.nativePublicationHelper),
        catch: (cause) => errorFor(input, input.cwd, cause),
      });
      const resolved = yield* resolveTarget(input);
      const result = yield* owned(input, resolved.target, (signal) =>
        owning(resolved.root, signal, async () => {
          await stillResolves(input, resolved, input.id);
          return applyStep(input, resolved, kind, condition);
        }),
      );
      yield* workspaceEntries.refresh(input.cwd);
      return result;
    });
    const doneReceipt = (id: string, revision: string | null): RetainedMutationResult => ({
      outcome: "done",
      recordDirectory: "",
      retainedPath: null,
      retainedRevision: null,
      retainedIdentity: null,
      mutationId: id,
      revision,
      sourceMutation: true,
    });
    const renamePlain: WorkspaceFileMutationMethods["renameFile"] = Effect.fn(
      "WorkspaceFileSystem.renameFile",
    )(function* (input) {
      const source = yield* resolveTarget(input),
        destinationInput = { cwd: input.cwd, relativePath: input.destinationRelativePath },
        destination = yield* resolveTarget(destinationInput);
      if (source.target === destination.target)
        return yield* new WorkspaceFileExistsError({
          workspaceRoot: input.cwd,
          relativePath: input.destinationRelativePath,
          resolvedPath: destination.target,
        });
      const id = input.mutationId ?? NodeCrypto.randomUUID();
      const fingerprint = fingerprintOf({
        kind: "rename",
        source: source.target,
        destination: destination.target,
        expected: input.expectedRevision ?? null,
      });
      const fields = {
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: source.target,
        publicationOutcome: "unchanged" as const,
      };
      const destinationFields = {
        ...fields,
        relativePath: input.destinationRelativePath,
        resolvedPath: destination.target,
      };
      const result = yield* owned(input, source.target, async (signal) => {
        const release = claimPlain(id, fingerprint);
        try {
          return await owning(source.root, signal, async () => {
            const replayed = replayPlain(id, fingerprint);
            if (replayed) return replayed;
            await stillResolves(input, source, id);
            await stillResolves(destinationInput, destination, id);
            const guard = input.expectedRevision === undefined ? undefined : 1024 * 1024;
            const snapshot = await beforePublication(() =>
              inspectGuardedFile(source.target, guard, deps.nativePublicationHelper),
            );
            if (
              snapshot === null ||
              (await beforePublication(() => NodeFSP.lstat(source.requestedPath))).isSymbolicLink()
            )
              throw new RetainedMutationError(
                "target",
                "The source is not a current ordinary file.",
                id,
              );
            if (
              input.expectedRevision !== undefined &&
              (snapshot.revision !== input.expectedRevision ||
                snapshot.byteLength > guard! ||
                snapshot.binary)
            )
              throw new WorkspaceFileRevisionConflictError({
                ...fields,
                currentRevision: snapshot.leadingRevision,
              });
            if (!(await beforePublication(() => missing(destination.target))))
              throw new WorkspaceFileExistsError(destinationFields);
            const folder = NodePath.dirname(destination.target);
            await beforePublication(() => NodeFSP.mkdir(folder, { recursive: true }));
            if ((await beforePublication(() => NodeFSP.realpath(folder))) !== folder)
              throw new RetainedMutationError(
                "target",
                "The destination folder changed before a plain move.",
                id,
              );
            const advance = await beforePublication(() =>
              plainPublication([source.target, destination.target], { changesNames: true }),
            );
            /** Removes the new name only while it is still the link this move created. */
            const undoLink = async () => {
              const current = await fileIdentity(
                destination.target,
                deps.nativePublicationHelper,
              ).catch(() => null);
              if (current === null || !sameIdentity(current, snapshot.identity)) return false;
              await NodeFSP.unlink(destination.target);
              advance();
              return true;
            };
            advance();
            // A link never replaces a destination; the source is removed only after it.
            try {
              await NodeFSP.link(source.target, destination.target);
            } catch (cause) {
              if (isNodeError(cause, "EEXIST"))
                throw new WorkspaceFileExistsError(destinationFields);
              if (!(await missing(destination.target))) throw cause;
              // Includes volumes without hard links: plain moves need them, as on main.
              throw new PlainPublicationUnchangedError({ cause });
            }
            // The new name must hold the inspected bytes before the old name goes.
            /** The move may have happened: the outcome is unknown, never "unchanged". */
            const unknown = (cause: unknown) =>
              new Error("The moved file's new name could not be confirmed or removed.", { cause });
            let moved: GuardedSnapshot;
            try {
              moved = await inspectGuardedFile(
                destination.target,
                guard,
                deps.nativePublicationHelper,
              );
            } catch (cause) {
              if (await undoLink().catch(() => false))
                throw new PlainPublicationUnchangedError({ cause });
              throw unknown(cause);
            }
            if (
              moved === null ||
              !sameIdentity(moved.identity, snapshot.identity) ||
              moved.revision !== snapshot.revision
            ) {
              if (!(await undoLink().catch(() => false)))
                throw unknown(new Error("The new name no longer holds the moved file."));
              if (moved !== null && sameIdentity(moved.identity, snapshot.identity))
                throw new WorkspaceFileRevisionConflictError({
                  ...fields,
                  currentRevision: moved.leadingRevision,
                });
              throw new RetainedMutationError(
                "target",
                "The source changed while it was being moved.",
                id,
              );
            }
            try {
              await NodeFSP.unlink(source.target);
              advance();
            } catch (cause) {
              // Undo the new name so the move is either complete or did not happen.
              if (await undoLink().catch(() => false))
                throw new PlainPublicationUnchangedError({ cause });
              throw unknown(cause);
            }
            await syncDirectory(folder);
            await syncDirectory(NodePath.dirname(source.target));
            if (input.removeEmptyFolders) await pruneEmptyParents(source.root, source.target);
            if (deps.fileHistoryDirectory !== undefined)
              await moveFileHistory(
                deps.fileHistoryDirectory,
                source.target,
                destination.target,
              ).catch(() => undefined);
            const done = doneReceipt(id, snapshot.leadingRevision);
            rememberPlain(id, fingerprint, done);
            return done;
          });
        } finally {
          release();
        }
      });
      yield* workspaceEntries.refresh(input.cwd);
      return {
        relativePath: source.named.relativePath,
        destinationRelativePath: destination.named.relativePath,
        revision: result.revision!,
        ...(input.mutationId ? { mutationId: id } : {}),
      };
    });
    const deletePlain: WorkspaceFileMutationMethods["deleteFile"] = Effect.fn(
      "WorkspaceFileSystem.deleteFile",
    )(function* (input) {
      const resolved = yield* resolveTarget(input),
        id = input.mutationId ?? NodeCrypto.randomUUID();
      const fingerprint = fingerprintOf({
        kind: "delete",
        target: resolved.target,
        expected: input.expectedRevision,
      });
      yield* owned(input, resolved.target, async (signal) => {
        const release = claimPlain(id, fingerprint);
        try {
          await owning(resolved.root, signal, async () => {
            if (replayPlain(id, fingerprint)) return;
            await stillResolves(input, resolved, id);
            const link = await beforePublication(() =>
              NodeFSP.lstat(resolved.requestedPath).catch((e: unknown) => {
                if (isNodeError(e, "ENOENT")) return null;
                throw e;
              }),
            );
            if (link?.isSymbolicLink())
              throw new RetainedMutationError("target", "The file is a link.", id);
            const snapshot = await beforePublication(() =>
              inspectGuardedFile(resolved.target, 1024 * 1024, deps.nativePublicationHelper),
            );
            if (snapshot === null)
              throw new RetainedMutationError(
                "target",
                "The file is not a current ordinary file.",
                id,
              );
            if (snapshot.revision !== input.expectedRevision || snapshot.byteLength > 1024 * 1024)
              throw new WorkspaceFileRevisionConflictError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: resolved.target,
                publicationOutcome: "unchanged",
                currentRevision: snapshot.leadingRevision,
              });
            await beforePublication(() =>
              keepEarlierVersion(resolved.target, snapshot, 1024 * 1024, { always: true }),
            );
            const advance = await beforePublication(() =>
              plainPublication([resolved.target], { changesNames: true }),
            );
            advance();
            try {
              await NodeFSP.unlink(resolved.target);
            } catch (cause) {
              const still = await fileIdentity(resolved.target, deps.nativePublicationHelper).catch(
                () => null,
              );
              if (still !== null && sameIdentity(still, snapshot.identity))
                throw new PlainPublicationUnchangedError({ cause });
              throw cause;
            } finally {
              advance();
            }
            await syncDirectory(NodePath.dirname(resolved.target));
            if (input.removeEmptyFolders) await pruneEmptyParents(resolved.root, resolved.target);
            rememberPlain(id, fingerprint, doneReceipt(id, null));
          });
        } finally {
          release();
        }
      });
      yield* workspaceEntries.refresh(input.cwd);
      return {
        relativePath: resolved.named.relativePath,
        ...(input.mutationId ? { mutationId: id } : {}),
      };
    });
    return {
      inspectWriteTarget,
      writeFile: Effect.fn("WorkspaceFileSystem.writeFile")(function* (input) {
        const id = input.mutationId ?? NodeCrypto.randomUUID();
        const { relativePath, result } = yield* publishBytes(input, {
          id,
          bytes: yield* writeBytes(input),
          expectedRevision: input.expectedRevision ?? null,
          kind: input.createOnly ? "create" : "write",
          condition: input.createOnly
            ? "absent"
            : input.expectedRevision !== undefined
              ? "revision"
              : "unguarded",
          guardMaxBytes: 1024 * 1024,
        });
        return {
          relativePath,
          revision: result.revision!,
          ...(input.mutationId ? { mutationId: id } : {}),
        };
      }),
      createBinaryFile: Effect.fn("WorkspaceFileSystem.createBinaryFile")(function* (input) {
        const id = input.mutationId ?? NodeCrypto.randomUUID();
        const { relativePath, result } = yield* publishBytes(input, {
          id,
          bytes: input.bytes,
          expectedRevision: null,
          kind: "create",
          condition: "absent",
          ...(input.rejectSymlinks ? { guardMaxBytes: input.bytes.byteLength } : {}),
        });
        return {
          relativePath,
          revision: result.revision!,
          ...(input.mutationId ? { mutationId: id } : {}),
        };
      }),
      writeBinaryFile: Effect.fn("WorkspaceFileSystem.writeBinaryFile")(function* (input) {
        const id = input.mutationId ?? NodeCrypto.randomUUID();
        const { relativePath, result } = yield* publishBytes(input, {
          id,
          bytes: input.bytes,
          expectedRevision: input.expectedRevision ?? null,
          kind: input.createOnly ? "create" : "write",
          condition: input.createOnly
            ? "absent"
            : input.expectedRevision === undefined
              ? "unguarded"
              : "revision",
          ...(input.expectedMutationEpoch === undefined
            ? {}
            : { expectedMutationEpoch: input.expectedMutationEpoch }),
        });
        return {
          relativePath,
          revision: result.revision!,
          ...(input.mutationId ? { mutationId: id } : {}),
          ...(result.publicationEpoch === undefined
            ? {}
            : { publicationEpoch: result.publicationEpoch }),
        };
      }),
      renameFile: renamePlain,
      deleteFile: deletePlain,
      withSettledFileRead: settledFileRead,
      withSettledWorkspaceRead: settledWorkspaceRead,
      watchOutsideReads,
      getMutationEpoch: Effect.fn("WorkspaceFileSystem.getMutationEpoch")(function* (input) {
        const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
        return yield* owned({ cwd: input.cwd, relativePath: "." }, normalized, async (signal) => {
          const root = await NodeFSP.realpath(normalized);
          return owning(root, signal, async () =>
            plainEpochOf(root, await plainStanding(root, input.scope === "declared")),
          );
        });
      }),
      withWorkspacePublicationFence: Effect.fn(
        "WorkspaceFileMutations.withWorkspacePublicationFence",
      )(function* <A, E, R>(
        input: { cwd: string; expectedEpoch: string },
        commit: () => Effect.Effect<A, E, R>,
      ) {
        const context = yield* Effect.context<R>();
        const normalized = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd);
        const exit = yield* owned(
          { cwd: input.cwd, relativePath: "." },
          normalized,
          async (signal) => {
            const root = await NodeFSP.realpath(normalized);
            return owning(root, signal, async () => {
              const standing = await plainStanding(root, isDeclared(input.expectedEpoch));
              if ((await plainEpochOf(root, standing)) !== input.expectedEpoch || standing.moved())
                throw new RetainedMutationError(
                  "target",
                  "Workspace mutated after build admission.",
                  "build-fence",
                );
              return Effect.runPromiseExitWith(context)(commit(), { signal });
            });
          },
        );
        return Exit.isFailure(exit) ? yield* Effect.failCause(exit.cause) : exit.value;
      }),
      listFileVersions: () =>
        Effect.succeed({
          versions: [],
          retainedBytes: 0,
          limitBytes: deps.retentionLimitBytes ?? null,
          attention: null,
        }),
      discardFileVersion: (input) => unavailable(input),
      resolveFileMutation: (input) => unavailable(input),
      prepareRetainedDirectory: (input) => unavailable(input),
      replaceFileRetained: replacePlainly,
      removeFileRetained: (input) =>
        replacePlainly({ ...input, bytes: null, kind: "delete", condition: "revision" }),
      registerRetainedFileHistory: (input) => unavailable(input),
      retainedWriteFolders: () => Effect.succeed(0),
    };
  }
  /** The version menu lists the file history beside any copies from older builds. */
  const withFileHistory = (methods: WorkspaceFileMutationMethods): WorkspaceFileMutationMethods => {
    const directory = deps.fileHistoryDirectory;
    return {
      ...methods,
      writeBinaryFile: Effect.fn("WorkspaceFileSystem.writeBinaryWithHistory")(function* (input) {
        if (input.keepPreviousVersion) {
          const revision = input.expectedRevision;
          yield* methods.withSettledFileRead(input, (attention) =>
            Effect.flatMap(resolveTarget(input), (resolved) =>
              Effect.tryPromise({
                try: async () => {
                  if (attention !== null || directory === undefined || revision === undefined)
                    throw new Error("A recovery copy is unavailable for this file.");
                  const kept = await keepFileVersion({
                    directory,
                    target: resolved.target,
                    revision,
                    ownSave: false,
                    now: await runPromise(Clock.currentTimeMillis),
                  });
                  if (!kept)
                    throw new Error("The current file could not be kept in File versions.");
                },
                // The file write only starts once its previous version is safe.
                catch: (cause) =>
                  errorFor(input, resolved.target, new PlainPublicationUnchangedError({ cause })),
              }),
            ),
          );
        }
        return yield* methods.writeBinaryFile(input);
      }),
      listFileVersions: Effect.fn("WorkspaceFileSystem.listFileHistory")(function* (input) {
        const listed = yield* methods.listFileVersions(input);
        if (directory === undefined) return listed;
        const resolved = yield* resolveTarget(input, true);
        // The rest of the menu never depends on the history being readable.
        const kept = yield* Effect.promise(() =>
          listKeptVersions(directory, resolved.target).catch(() => []),
        );
        return {
          ...listed,
          versions: [...kept, ...listed.versions].sort((a, b) => b.retainedAt - a.retainedAt),
          retainedBytes:
            listed.retainedBytes + kept.reduce((sum, version) => sum + version.byteLength, 0),
        };
      }),
      discardFileVersion: (input) =>
        directory !== undefined && isFileHistoryVersion(input.versionId)
          ? resolveTarget(input, true).pipe(
              Effect.flatMap((resolved) =>
                Effect.tryPromise({
                  try: () => discardKeptVersion(directory, resolved.target, input.versionId),
                  catch: (cause) => errorFor(input, resolved.target, cause),
                }),
              ),
              Effect.as({ versionId: input.versionId }),
            )
          : methods.discardFileVersion(input),
    };
  };
  // Retained publication needs the host's advertised authority and every ownership primitive.
  // An unqualified helper leaves ordinary saves on the plain publication path. A helper that
  // arrives later, once the host accepts it, is asked then.
  let qualified = false;
  let unqualifiedHelper: string | undefined;
  const qualify = async () => {
    const helper = deps.nativePublicationHelper;
    if (qualified || helper === undefined || helper === unqualifiedHelper) return qualified;
    const capabilities = await nativeFilePublicationCapabilities(helper).catch(() => null);
    if (capabilities === null) return false;
    qualified =
      hasNativeFileAuthority(capabilities) &&
      capabilities.publicationLease &&
      capabilities.sharedPublicationLease &&
      capabilities.exclusiveMove &&
      capabilities.exclusiveLink;
    if (!qualified) unqualifiedHelper = helper;
    return qualified;
  };
  if (deps.nativeSaves && (yield* Effect.promise(qualify)))
    return withFileHistory({
      prepareRetainedDirectory: preparePrivateDirectory,
      inspectWriteTarget,
      writeFile,
      createBinaryFile,
      writeBinaryFile,
      renameFile,
      deleteFile,
      replaceFileRetained,
      removeFileRetained,
      registerRetainedFileHistory,
      retainedWriteFolders,
      withSettledFileRead,
      withSettledWorkspaceRead,
      listFileVersions,
      discardFileVersion,
      resolveFileMutation,
      getMutationEpoch,
      watchOutsideReads,
      withWorkspacePublicationFence,
    });
  // Saves and Overleaf's writes are plain on every host. What an older build left unfinished
  // is finished once per root, but nothing it left blocks.
  const plain = makePlainHostMethods();
  const settledRoots = new Map<string, Promise<void>>();
  /**
   * Finishes what an older build left under a root, once. A root with nothing unfinished, which
   * is nearly every root, never reaches the native helper, so a hung helper can't hold it up.
   */
  const finishOlderPublications = (cwd: string) => {
    const known = settledRoots.get(cwd);
    if (known) return known;
    const finished = (async () => {
      const root = await NodeFSP.realpath(cwd);
      const records = await withinDeadline(recordsUnderRoot(root), OLDER_RECORDS_SCAN_MS, []);
      // A discard a crash cut short is unfinished too, or its kept copy would stay for good.
      let unfinished = false;
      for (const { directory, record } of records) {
        if (record?.version === 2)
          unfinished = record.phase !== "done" || (record.discarding ?? []).length > 0;
        else if (record?.version === 1)
          for (const leaf of retainedFileNames)
            unfinished ||= await legacyDiscardPending(directory, record.target, leaf);
        if (unfinished) break;
      }
      if (unfinished) {
        const stop = new AbortController();
        // Saves are never held for ever by work that may never finish. Work out of time is
        // interrupted, since it could finish over a later save, but not awaited: it retires
        // only once its helper answers.
        await withinDeadline(
          runPromise(withSettledWorkspaceRead({ cwd }, () => Effect.void).pipe(Effect.ignore), {
            signal: stop.signal,
          }),
          OLDER_WORK_LIMIT_MS,
          undefined,
        );
        stop.abort();
      }
    })().catch(() => undefined);
    settledRoots.set(cwd, finished);
    return finished;
  };
  /**
   * A write never overtakes that work, since it could finish over the write. If it stalls the
   * write is refused and goes again. A read only waits a moment.
   */
  const whenQualified = <A, E, R>(
    retained: () => Effect.Effect<A, E, R>,
    otherwise: () => Effect.Effect<A, E, R>,
  ) => Effect.promise(qualify).pipe(Effect.flatMap((ready) => (ready ? retained() : otherwise())));
  const afterOlderPublications = <A, E, R>(
    input: { readonly cwd: string; readonly relativePath?: string },
    next: Effect.Effect<A, E, R>,
    { writes = true } = {},
  ) =>
    whenQualified(
      () => finishingOlderPublications(input, next, writes),
      () => next,
    );
  const finishingOlderPublications = <A, E, R>(
    input: { readonly cwd: string; readonly relativePath?: string },
    next: Effect.Effect<A, E, R>,
    writes: boolean,
  ) =>
    Effect.tryPromise({
      try: async () => {
        const finished = await withinDeadline(
          finishOlderPublications(input.cwd).then(() => true),
          writes ? OLDER_WORK_WRITE_WAIT_MS : OLDER_WORK_READ_WAIT_MS,
          false,
        );
        if (!finished && writes)
          throw new RetainedMutationError(
            "unavailable",
            "Scient is still finishing earlier work on this project.",
            "older-publications",
          );
      },
      catch: (cause) =>
        errorFor({ cwd: input.cwd, relativePath: input.relativePath ?? "." }, input.cwd, cause),
    }).pipe(Effect.andThen(next));
  return withFileHistory({
    ...plain,
    writeFile: (input) => afterOlderPublications(input, plain.writeFile(input)),
    createBinaryFile: (input) => afterOlderPublications(input, plain.createBinaryFile(input)),
    writeBinaryFile: (input) => afterOlderPublications(input, plain.writeBinaryFile(input)),
    renameFile: (input) => afterOlderPublications(input, plain.renameFile(input)),
    deleteFile: (input) => afterOlderPublications(input, plain.deleteFile(input)),
    // No bytes means recovering a step an older build began, which only it can finish.
    replaceFileRetained: (input) =>
      input.bytes === undefined
        ? whenQualified(
            () => replaceFileRetained(input),
            () => plain.replaceFileRetained(input),
          )
        : afterOlderPublications(input, plain.replaceFileRetained(input)),
    removeFileRetained: (input) => afterOlderPublications(input, plain.removeFileRetained(input)),
    prepareRetainedDirectory: (input) =>
      whenQualified(
        () => preparePrivateDirectory(input),
        () => plain.prepareRetainedDirectory(input),
      ),
    registerRetainedFileHistory: (input) =>
      whenQualified(
        () => registerRetainedFileHistory(input),
        () => plain.registerRetainedFileHistory(input),
      ),
    withSettledFileRead: (input, read) =>
      afterOlderPublications(input, plain.withSettledFileRead(input, read), { writes: false }),
    withSettledWorkspaceRead: (input, read) =>
      afterOlderPublications(input, plain.withSettledWorkspaceRead(input, read), {
        writes: false,
      }),
    listFileVersions: (input) =>
      whenQualified(
        () =>
          listFileVersions(input).pipe(Effect.map((listed) => ({ ...listed, attention: null }))),
        () => plain.listFileVersions(input),
      ),
    discardFileVersion: (input) =>
      whenQualified(
        () => discardFileVersion(input),
        () => plain.discardFileVersion(input),
      ),
    resolveFileMutation: (input) =>
      whenQualified(
        () => resolveFileMutation(input),
        () => plain.resolveFileMutation(input),
      ),
  });
});
