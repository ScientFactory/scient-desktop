// oxlint-disable effecttsgo/node-builtin-import -- contained reads and writes open with O_NOFOLLOW and O_NONBLOCK, which Effect's FileSystem cannot pass
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type {
  ProjectFilePublicationAttention,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@t3tools/contracts/project";
import type {
  FilesystemEntryMetadata,
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
} from "@t3tools/contracts/filesystem";
import { PROJECT_MISSING_FILE_REVISION } from "@t3tools/contracts/project";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Option from "effect/Option";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
// SCIENT-FORK:START — saves, creates, renames and the open-file watch.
import { isProtectedGitPath } from "../scient/workspace/ProtectedGitPath.ts";
import { workspaceEntryDisposition } from "../scient/workspace/WorkspaceEntryPolicy.ts";
import { isInSourceFileStore } from "../scient/sources/sourceFileStore.ts";
import {
  isNodeError,
  WorkspaceFileExistsError,
  WorkspaceFileRevisionConflictError,
  WorkspaceFileTargetChangedError,
  WorkspaceFileRecoveryRequiredError,
  WorkspaceFileMutationUnavailableError,
  WorkspaceFileMutationIntentConflictError,
} from "../scient/workspace/WorkspaceFileErrors.ts";
import {
  makeWorkspaceFileMutations,
  revisionForBytes,
  type WorkspaceFileMutationMethods,
} from "../scient/workspace/WorkspaceFileMutations.ts";
import {
  ensureNativePrivateRetentionDirectory,
  acceptedNativeFilePublicationHelper,
  nativeFilePublicationHelper,
  nativeFilePublicationHelperRefusal,
} from "../scient/workspace/NativeFilePublication.ts";
import { RetainedMutationError } from "../scient/workspace/RetainedFileMutation.ts";
import {
  makeWorkspaceFileWatch,
  type WorkspaceFileWatchMethods,
} from "../scient/workspace/WorkspaceFileWatch.ts";
// SCIENT-FORK:END
import { fileHeaderMimeType } from "./fileHeaderMimeType.ts";
import { toHostDrivePath } from "./hostDrivePath.ts";

export const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;
// A file that was opened below the read limit can grow past it while somebody types.
const SAVE_COMPARE_MAX_BYTES = 8 * PROJECT_READ_FILE_MAX_BYTES;
// Reading a file whose bytes never arrive (macOS evicted it to iCloud and the sync is stalled) holds a
// libuv pool thread until the OS answers; no timeout or interruption frees it. Two lanes leave half of
// the default four-thread pool to the rest of the server.
const FILE_READ_LANES = 2;
const FILE_READ_TIMEOUT = "10 seconds";

// Windows' native realpath fails with UNKNOWN on some FUSE drives (rclone over WinFsp)
// whose files open fine; Node's JS realpath walks the path with lstat and resolves them.
const realpathWithFallback = (target: string) =>
  NodeFSP.realpath(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw error;
    return new Promise<string>((resolve, reject) =>
      NodeFS.realpath(target, (cause, resolved) => (cause ? reject(cause) : resolve(resolved))),
    );
  });

export const Realpath = Context.Reference<(target: string) => Promise<string>>(
  "t3/workspace/WorkspaceFileSystem/Realpath",
  {
    defaultValue: () => realpathWithFallback,
  },
);

export class WorkspaceFileSystemOperationError extends Schema.TaggedError<WorkspaceFileSystemOperationError>()(
  "WorkspaceFileSystemOperationError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    operationPath: Schema.String,
    operation: Schema.Literals([
      "realpath-workspace-root",
      "realpath-target",
      "realpath-watch-directory",
      "open",
      "stat",
      "read",
      "close",
      "make-directory",
      "write-file",
      "atomic-write-file",
      "retained-publication",
      "link",
      "unlink",
      "watch",
    ]),
    cause: Schema.Defect(),
    currentMissing: Schema.optional(Schema.Literal(true)),
    publicationOutcome: Schema.optional(Schema.Literals(["unchanged", "retained-attention"])),
    mutationId: Schema.optional(Schema.String),
    recoveryId: Schema.optional(Schema.String),
    retainedPaths: Schema.optional(Schema.Array(Schema.String)),
  },
) {
  override get message(): string {
    return `Workspace file operation '${this.operation}' failed at '${this.operationPath}' for resolved path '${this.resolvedPath}' (requested as '${this.relativePath}' in '${this.workspaceRoot}').`;
  }
}

export class WorkspaceFilePathEscapeError extends Schema.TaggedError<WorkspaceFilePathEscapeError>()(
  "WorkspaceFilePathEscapeError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedWorkspaceRoot: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' resolves outside workspace root '${this.workspaceRoot}': ${this.resolvedPath}`;
  }
}

export class WorkspacePathNotFileError extends Schema.TaggedError<WorkspacePathNotFileError>()(
  "WorkspacePathNotFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace path '${this.relativePath}' in '${this.workspaceRoot}' is not a file: ${this.resolvedPath}`;
  }
}

export class WorkspaceBinaryFileError extends Schema.TaggedError<WorkspaceBinaryFileError>()(
  "WorkspaceBinaryFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' is binary and cannot be previewed as text.`;
  }
}

export class WorkspaceFileChangedError extends Schema.TaggedError<WorkspaceFileChangedError>()(
  "WorkspaceFileChangedError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' changed on disk and was not written: ${this.resolvedPath}`;
  }
}

// SCIENT-FORK:START — mutation errors and types, kept importable from here.
export { WorkspaceFileExistsError, WorkspaceFileRevisionConflictError };
export type {
  WorkspaceCreateBinaryFileInput,
  WorkspaceWriteTargetInspection,
} from "../scient/workspace/WorkspaceFileMutations.ts";
// SCIENT-FORK:END

export const WorkspaceFileSystemError = Schema.Union([
  WorkspaceFileSystemOperationError,
  WorkspaceFilePathEscapeError,
  WorkspacePathNotFileError,
  WorkspaceBinaryFileError,
  WorkspaceFileRevisionConflictError,
  WorkspaceFileExistsError,
  WorkspaceFileTargetChangedError,
  WorkspaceFileRecoveryRequiredError,
  WorkspaceFileMutationUnavailableError,
  WorkspaceFileMutationIntentConflictError,
  WorkspacePaths.WorkspaceRootNotExistsError,
  WorkspacePaths.WorkspaceRootCreateFailedError,
  WorkspacePaths.WorkspaceRootStatFailedError,
  WorkspacePaths.WorkspaceRootNotDirectoryError,
  // SCIENT-FORK: mutation methods share the known-workspace boundary.
  KnownWorkspaces.UnknownWorkspaceError,
]);
export type WorkspaceFileSystemError = typeof WorkspaceFileSystemError.Type;

export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    readonly getMetadata: (
      input: FilesystemGetMetadataInput,
    ) => Effect.Effect<FilesystemGetMetadataResult>;

    /**
     * Read a UTF-8 text file relative to the workspace root, or any host file by
     * absolute path. A relative path stays inside the root, symlinks included:
     * this is the read every feature that works on project files uses, and the
     * one saves and renames confirm their target with.
     */
    readonly readFile: (
      input: ProjectReadFileInput,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    // SCIENT-FORK:START — only the authenticated file viewer can request a host edit.
    readonly viewFile: (
      input: ProjectReadFileInput,
      hostEditing?: boolean,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    // SCIENT-FORK:END
    /** By default writes inside a known workspace only. */
    readonly writeFile: (
      input: ProjectWriteFileInput & { readonly batchMember?: true },
      // SCIENT-FORK:START — opt in only for a Files save with host authority.
      hostEditing?: boolean,
      // SCIENT-FORK:END
    ) => Effect.Effect<
      ProjectWriteFileResult,
      | WorkspaceFileSystemError
      | WorkspaceFileChangedError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    // SCIENT-FORK:START — the Files panel's moves, copies, new folders and Trash.
    /**
     * A project entry as named, for changing it as a whole: inside the root
     * through real folders only, never in Git's files or Sources' store. A
     * symlink names itself, not its target. The root itself is refused.
     */
    readonly resolveEntryPath: (input: {
      readonly cwd: string;
      readonly relativePath: string;
    }) => Effect.Effect<
      { readonly relativePath: string; readonly absolutePath: string },
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    // SCIENT-FORK:END
  } &
    // SCIENT-FORK:START — save, create, rename, delete and watch methods.
    WorkspaceFileMutationMethods &
    WorkspaceFileWatchMethods
  // SCIENT-FORK:END
>()("t3/workspace/WorkspaceFileSystem") {}

const UTF8_BOM = "\uFEFF";

async function startsWithUtf8Bom(filePath: string): Promise<boolean> {
  const handle = await NodeFSP.open(
    filePath,
    // O_NONBLOCK keeps a FIFO with no writer from hanging the save.
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return false;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
    return bytesRead === 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const config = yield* ServerConfig.ServerConfig;
  const helperPath = config.filePublicationHelperPath;
  // Checked before saves start, so they begin on the path they keep; a refusal is checked again.
  // SCIENT-FORK:START — say why it was refused: Windows reads it for file identity.
  const startupHelper = yield* Effect.promise(() => nativeFilePublicationHelper(helperPath));
  if (startupHelper === undefined)
    yield* Effect.logWarning("native file publication helper unavailable").pipe(
      Effect.annotateLogs({
        reason: nativeFilePublicationHelperRefusal(helperPath) ?? "not checked",
      }),
      Effect.withSpan("WorkspaceFileSystem.nativePublicationHelper"),
    );
  // SCIENT-FORK:END
  const configuredRetentionStorageDirectory =
    config.filePublicationRetentionRoot ?? path.join(config.baseDir, "file-publications");
  // Resolve only ancestors: the final private directory must still reject a symlink.
  // Missing optional storage stays absent until a publication provisions it.
  const canonicalAncestor = async (directory: string): Promise<string> => {
    try {
      return await NodeFSP.realpath(directory);
    } catch (cause) {
      if (!isNodeError(cause, "ENOENT")) throw cause;
      return path.join(await canonicalAncestor(path.dirname(directory)), path.basename(directory));
    }
  };
  let canonicalRetentionStorageDirectory: string | undefined;
  const resolveRetentionStorageDirectory = async () => {
    if (canonicalRetentionStorageDirectory !== undefined) return canonicalRetentionStorageDirectory;
    if (!path.isAbsolute(configuredRetentionStorageDirectory)) {
      throw new RetainedMutationError(
        "unavailable",
        "Retention must be an absolute host-owned path.",
        "storage",
      );
    }
    const directory = path.join(
      await canonicalAncestor(path.dirname(configuredRetentionStorageDirectory)),
      path.basename(configuredRetentionStorageDirectory),
    );
    return (canonicalRetentionStorageDirectory ??= directory);
  };
  const retentionDirectoryFor = async (_canonicalRoot: string, parentPath: string) => {
    const parent = await NodeFSP.lstat(parentPath, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new Error("Publication parent binding changed.");
    }
    const nativePublicationHelper = await nativeFilePublicationHelper(helperPath);
    if (nativePublicationHelper === undefined) {
      throw new RetainedMutationError(
        "unavailable",
        "Native publication helper is unavailable.",
        "storage",
      );
    }
    const retentionStorageDirectory = await resolveRetentionStorageDirectory();
    const preparedRoot = await ensureNativePrivateRetentionDirectory(
      nativePublicationHelper,
      retentionStorageDirectory,
    );
    const directory = path.join(retentionStorageDirectory, `${parent.dev}-${parent.ino}`);
    const preparedDirectory = await ensureNativePrivateRetentionDirectory(
      nativePublicationHelper,
      directory,
    );
    if (preparedRoot !== retentionStorageDirectory || preparedDirectory !== directory) {
      throw new RetainedMutationError(
        "target",
        "Retained storage authority changed during preparation.",
        "storage",
      );
    }
    const storage = await NodeFSP.lstat(directory, { bigint: true });
    if (storage.dev !== parent.dev) {
      throw new RetainedMutationError(
        "unavailable",
        "Retained publication storage must share the source filesystem. Configure SCIENT_FILE_PUBLICATION_RETENTION_ROOT on that filesystem.",
        "storage-volume",
      );
    }
    return directory;
  };
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const toHostPath = (requestedPath: string) =>
    toHostDrivePath(requestedPath).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  const readLanes = yield* Semaphore.make(FILE_READ_LANES);

  // The read runs detached, so one the caller stopped waiting for keeps its lane until the OS call returns.
  const inReadLane = <A, E>(read: Effect.Effect<A, E>) =>
    Effect.uninterruptibleMask((restore) =>
      restore(readLanes.take(1)).pipe(
        Effect.andThen(Effect.forkDetach(Effect.ensuring(read, readLanes.release(1)))),
        Effect.flatMap((fiber) => restore(Fiber.join(fiber))),
      ),
    ).pipe(Effect.timeout(FILE_READ_TIMEOUT));

  const metadataForPath = Effect.fnUntraced(function* (requestedPath: string) {
    const expandedPath = expandHomePath(
      yield* toHostPath(requestedPath),
      yield* HostProcess.HomeDirectory,
    );
    // Chips ask as soon as an agent's message renders, and touching a network
    // path makes Windows sign in to its host with the user's NTLM credentials.
    if (!path.isAbsolute(expandedPath) || isNetworkPath(expandedPath)) return null;
    const stat = yield* fileSystem.stat(expandedPath).pipe(Effect.option);
    // Server state files answer like missing paths, as readFile refuses them.
    if (stat._tag === "None" || (yield* isServerInternalPath(expandedPath))) return null;
    if (stat.value.type === "Directory") return { kind: "directory" } as const;
    if (stat.value.type !== "File") return { kind: "other" } as const;
    let mimeType: string | undefined;
    if (path.extname(expandedPath) === "" && stat.value.size > 0) {
      mimeType = yield* inReadLane(
        Effect.tryPromise({
          try: async () => {
            const handle = await NodeFSP.open(
              expandedPath,
              NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
            );
            try {
              if (!(await handle.stat()).isFile()) return undefined;
              const buffer = Buffer.alloc(512);
              const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
              return fileHeaderMimeType(buffer.subarray(0, bytesRead));
            } finally {
              await handle.close();
            }
          },
          catch: () => undefined,
        }),
      ).pipe(Effect.orElseSucceed(() => undefined));
    }
    return {
      kind: "file",
      byteLength: Number(stat.value.size),
      ...(mimeType === undefined ? {} : { mimeType }),
    } satisfies FilesystemEntryMetadata;
  });

  const getMetadata: WorkspaceFileSystem["Service"]["getMetadata"] = Effect.fn(
    "WorkspaceFileSystem.getMetadata",
  )(function* (input) {
    const paths = [...new Set(input.paths)];
    const entries = yield* Effect.forEach(paths, metadataForPath, { concurrency: 8 });
    const byPath = new Map(paths.map((value, index) => [value, entries[index] ?? null]));
    return { entries: input.paths.map((value) => byPath.get(value) ?? null) };
  });

  /** Both paths must already be real paths. */
  const isInsideRealRoot = (realWorkspaceRoot: string, realPath: string) => {
    const relative = path.relative(realWorkspaceRoot, realPath);
    return !(
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    );
  };

  // SCIENT-FORK:START — share the Git boundary with Inbox assignment.
  const isInGitFolder = (file: string) => isProtectedGitPath(file, path);
  // SCIENT-FORK:END

  // SCIENT-FORK:START — host and contained reads share dangling-link/absence semantics.
  const canonicalReadTarget = async (
    absolutePath: string,
    allowMissing: boolean | undefined,
    resolveRealpath: (target: string) => Promise<string>,
  ) => {
    let candidate = absolutePath;
    for (;;) {
      try {
        return {
          realTargetPath: path.join(
            await resolveRealpath(candidate),
            path.relative(candidate, absolutePath),
          ),
          exists: candidate === absolutePath,
        };
      } catch (error) {
        if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const exists = await NodeFSP.lstat(candidate).then(
          () => true,
          (cause: NodeJS.ErrnoException) => {
            if (cause.code !== "ENOENT") throw cause;
            return false;
          },
        );
        if (exists || path.dirname(candidate) === candidate) throw error;
        candidate = path.dirname(candidate);
      }
    }
  };
  // SCIENT-FORK:END

  const assertNetworkPathWithinRoot = Effect.fn("WorkspaceFileSystem.assertNetworkPathWithinRoot")(
    function* (input: ProjectReadFileInput, targetPath = input.relativePath) {
      if (
        isNetworkPath(targetPath) &&
        !KnownWorkspaces.isWithinRoot(path, path.resolve(targetPath), path.resolve(input.cwd))
      ) {
        return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });
      }
    },
  );

  // SCIENT-FORK:START — contained and viewer reads keep their host-path authority.
  /** Viewer reads may leave the project root, read-only.
   * Processing, save and rename require contained paths, including symlink targets. */
  const resolveReadTarget = Effect.fn("WorkspaceFileSystem.resolveReadTarget")(function* (
    input: ProjectReadFileInput,
    purpose: "view" | "contained",
    mappedPath?: string,
  ) {
    // A path names one exact file, whitespace included, so it is used as given.
    const resolveRealpath = yield* Realpath;
    const requestedPath = input.relativePath;
    const isOutside = (realRoot: string, realTarget: string) => {
      const relative = path.relative(realRoot, realTarget);
      return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    };
    // A host path is always read-only here. It is reported as outside the
    // workspace only when it is: an absolute spelling of a workspace file is
    // read-only for being addressed that way, not for where it lives.
    const readHostFile = Effect.fn("WorkspaceFileSystem.readHostFile")(function* (
      hostPath: string,
    ) {
      const absolutePath = isNetworkPath(hostPath) ? path.resolve(hostPath) : hostPath;
      yield* assertNetworkPathWithinRoot({ ...input, relativePath: hostPath });
      return yield* Effect.tryPromise({
        try: async () => {
          const resolved = await canonicalReadTarget(
            absolutePath,
            input.allowMissing,
            resolveRealpath,
          );
          const realRoot = await resolveRealpath(input.cwd).catch(() => null);
          return {
            relativePath: requestedPath,
            realTargetPath: resolved.exists ? resolved.realTargetPath : null,
            readOnly: true,
            outsideWorkspace: realRoot !== null && isOutside(realRoot, resolved.realTargetPath),
          };
        },
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: absolutePath,
            operationPath: absolutePath,
            operation: "realpath-target",
            cause,
          }),
      });
    });
    const hostPath =
      requestedPath.startsWith("~/") || requestedPath.startsWith("~\\")
        ? expandHomePath(requestedPath, yield* HostProcess.HomeDirectory)
        : (mappedPath ?? (yield* toHostPath(requestedPath)));
    const resolvedHostPath = path.isAbsolute(hostPath)
      ? isNetworkPath(hostPath)
        ? path.resolve(hostPath)
        : hostPath
      : path.resolve(input.cwd, hostPath);
    if (isNetworkPath(resolvedHostPath)) {
      yield* assertNetworkPathWithinRoot(input, resolvedHostPath);
    }
    if (path.isAbsolute(hostPath)) {
      return yield* readHostFile(resolvedHostPath);
    }

    const resolveWithinRoot = workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    if (purpose === "view") {
      const containedTarget = yield* resolveWithinRoot.pipe(Effect.option);
      if (containedTarget._tag === "None") {
        return yield* readHostFile(path.resolve(input.cwd, requestedPath));
      }
    }
    const target = yield* resolveWithinRoot;
    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => resolveRealpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    }).pipe(
      // Storage cleanup removes idle worktrees but keeps their path, so nothing below them exists.
      Effect.catchIf(
        (error) =>
          input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
        () => Effect.succeed(null),
      ),
    );
    if (realWorkspaceRoot === null) {
      return {
        relativePath: target.relativePath,
        realTargetPath: null,
        readOnly: false,
        outsideWorkspace: false,
      };
    }
    const resolved = yield* Effect.tryPromise({
      try: () => canonicalReadTarget(target.absolutePath, input.allowMissing, resolveRealpath),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    if (!isInsideRealRoot(realWorkspaceRoot, resolved.realTargetPath)) {
      if (purpose === "contained" || isNetworkPath(resolved.realTargetPath)) {
        return yield* new WorkspaceFilePathEscapeError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedWorkspaceRoot: realWorkspaceRoot,
          resolvedPath: resolved.realTargetPath,
        });
      }
      // A symlink inside the project that leads out of it: show the file it
      // points to, but never edit it through the project.
      return {
        relativePath: target.relativePath,
        realTargetPath: resolved.exists ? resolved.realTargetPath : null,
        readOnly: true,
        outsideWorkspace: true,
      };
    }
    const canonicalRelativePath = path
      .relative(realWorkspaceRoot, resolved.realTargetPath)
      .replaceAll("\\", "/");
    return {
      relativePath: target.relativePath,
      realTargetPath: resolved.exists ? resolved.realTargetPath : null,
      readOnly: canonicalRelativePath !== target.relativePath,
      outsideWorkspace: false,
    };
  });
  // SCIENT-FORK:END

  const readTarget = Effect.fn("WorkspaceFileSystem.readTarget")(function* (
    input: ProjectReadFileInput,
    target: Effect.Success<ReturnType<typeof resolveReadTarget>>,
    maxBytes: number,
  ) {
    const absentResult = {
      relativePath: target.relativePath,
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
      revision: PROJECT_MISSING_FILE_REVISION,
      readOnly: true,
      ...(target.outsideWorkspace ? { outsideWorkspace: true } : {}),
    };
    const realTargetPath = target.realTargetPath;
    if (realTargetPath === null) return absentResult;
    if (yield* isServerInternalPath(realTargetPath)) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }

    const read = Effect.acquireUseRelease(
      Effect.tryPromise({
        // Non-blocking opens prevent FIFO hangs before stat rejects them; Windows lacks the flag.
        // O_NOFOLLOW rejects symlink swaps after resolution; Windows lacks both flags.
        try: () =>
          NodeFSP.open(
            realTargetPath,
            NodeFS.constants.O_RDONLY |
              (NodeFS.constants.O_NONBLOCK ?? 0) |
              (NodeFS.constants.O_NOFOLLOW ?? 0),
          ),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: realTargetPath,
            operation: "open",
            cause,
          }),
      }).pipe(
        Effect.catchIf(
          (error) =>
            input.allowMissing === true && (error.cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.succeed(null),
        ),
      ),
      (handle) =>
        Effect.gen(function* () {
          if (handle === null) return absentResult;
          const statHandle = Effect.tryPromise({
            try: () => handle.stat(),
            catch: (cause) =>
              new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "stat",
                cause,
              }),
          });
          let stat = yield* statHandle;
          let fileBytes: Buffer = Buffer.alloc(0);
          let offset = 0;
          // A file another program is still writing is read again: a torn read
          // is no revision to edit against. Publication rechecks every byte.
          for (let attempt = 0; ; attempt++) {
            if (!stat.isFile()) {
              return yield* new WorkspacePathNotFileError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
              });
            }
            const bytesToRead = Math.min(stat.size, maxBytes);
            const buffer = Buffer.alloc(bytesToRead);
            offset = 0;
            while (offset < bytesToRead) {
              const { bytesRead } = yield* Effect.tryPromise({
                try: () => handle.read(buffer, offset, bytesToRead - offset, offset),
                catch: (cause) =>
                  new WorkspaceFileSystemOperationError({
                    workspaceRoot: input.cwd,
                    relativePath: input.relativePath,
                    resolvedPath: realTargetPath,
                    operationPath: realTargetPath,
                    operation: "read",
                    cause,
                  }),
              });
              if (bytesRead <= 0) break;
              offset += bytesRead;
            }
            fileBytes = buffer.subarray(0, offset);
            const after = yield* statHandle;
            const torn =
              offset !== bytesToRead ||
              after.size !== stat.size ||
              after.mtimeMs !== stat.mtimeMs ||
              after.ctimeMs !== stat.ctimeMs;
            if (!torn) break;
            if (attempt === 3) {
              // Still being written. A paper or bibliography is edited where the author's text
              // wins over the file, so it waits for the next change. Any other file, such as a
              // growing log, is shown as it stands: its revision is of these bytes, and a save
              // against it is refused unless the file holds exactly them.
              if (!/\.(?:tex|latex|ltx|md|markdown|bib)$/iu.test(input.relativePath)) break;
              return yield* new WorkspaceFileSystemOperationError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: realTargetPath,
                operationPath: realTargetPath,
                operation: "read",
                cause: new Error("The file kept changing while it was read."),
              });
            }
            // The first repeat is immediate: one finished write is the usual case.
            if (attempt > 0) yield* Effect.sleep("25 millis");
            stat = after;
          }
          const truncated = stat.size > maxBytes;
          const binaryFileError = () =>
            new WorkspaceBinaryFileError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
            });
          const base64 = input.encoding === "base64";
          if (!base64 && fileBytes.includes(0)) return yield* binaryFileError();
          // Fatal decoding rejects invalid UTF-8, since U+FFFD contents would corrupt the file on save.
          // Streaming decode drops a character the byte limit split, instead of rejecting it.
          const contents = yield* Effect.try({
            try: () =>
              base64
                ? fileBytes.toString("base64")
                : new TextDecoder("utf-8", { fatal: true }).decode(fileBytes, {
                    stream: truncated,
                  }),
            catch: binaryFileError,
          });
          return {
            relativePath: target.relativePath,
            contents,
            byteLength: truncated ? stat.size : offset,
            truncated,
            // SCIENT-FORK:START — raw-byte revisions and viewer authority.
            revision: revisionForBytes(fileBytes),
            ...(target.readOnly ? { readOnly: true } : {}),
            ...(target.outsideWorkspace ? { outsideWorkspace: true } : {}),
            // SCIENT-FORK:END
          };
        }),
      (handle) =>
        handle === null
          ? Effect.void
          : Effect.tryPromise({
              try: () => handle.close(),
              catch: (cause) =>
                new WorkspaceFileSystemOperationError({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  resolvedPath: realTargetPath,
                  operationPath: realTargetPath,
                  operation: "close",
                  cause,
                }),
            }),
    );
    return yield* inReadLane(read).pipe(
      Effect.catchTags({
        TimeoutError: (cause) =>
          Effect.fail(
            new WorkspaceFileSystemOperationError({
              workspaceRoot: input.cwd,
              relativePath: input.relativePath,
              resolvedPath: realTargetPath,
              operationPath: realTargetPath,
              operation: "read",
              cause,
            }),
          ),
      }),
    );
  });
  // SCIENT-FORK:START — Scient's reads resolve their target by purpose before T3's read.
  const readResolvedFile = Effect.fn("WorkspaceFileSystem.readResolvedFile")(function* (
    input: ProjectReadFileInput,
    purpose: "view" | "contained",
    mappedPath?: string,
    maxBytes = PROJECT_READ_FILE_MAX_BYTES,
  ) {
    const target = yield* resolveReadTarget(input, purpose, mappedPath);
    return yield* readTarget(input, target, maxBytes);
  });
  // SCIENT-FORK:END
  const settledReadFailure = (
    error: WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError,
    attention: ProjectFilePublicationAttention | null,
    currentMissing: boolean,
  ) => {
    if (error._tag !== "WorkspaceFileSystemOperationError") return error;
    const missing =
      currentMissing && error.operation === "realpath-target" && isNodeError(error.cause, "ENOENT");
    if (!missing && attention === null) return error;
    return new WorkspaceFileSystemOperationError({
      workspaceRoot: error.workspaceRoot,
      relativePath: error.relativePath,
      resolvedPath: error.resolvedPath,
      operationPath: error.operationPath,
      operation: error.operation,
      cause: error.cause,
      ...(missing ? { currentMissing: true as const } : {}),
      ...(attention === null
        ? {}
        : {
            publicationOutcome: "retained-attention" as const,
            mutationId: attention.mutationId,
            recoveryId: attention.recoveryId,
            retainedPaths: attention.retainedPaths,
          }),
    });
  };

  // SCIENT-FORK:START separate contained and viewer read authorities.
  const readFile: WorkspaceFileSystem["Service"]["readFile"] = Effect.fn(
    "WorkspaceFileSystem.readFile",
  )(function* (input) {
    yield* assertNetworkPathWithinRoot(input);
    const hostPath = yield* toHostPath(input.relativePath);
    if (!path.isAbsolute(hostPath)) {
      yield* workspacePaths.resolveRelativePathWithinRoot({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
      // Storage cleanup removes idle worktrees but keeps their path; an optional file there is
      // absent, with no publication to settle.
      if (
        input.allowMissing === true &&
        !(yield* fileSystem.exists(input.cwd).pipe(Effect.orElseSucceed(() => true)))
      ) {
        return yield* readResolvedFile(input, "contained", hostPath);
      }
    }
    return yield* (path.isAbsolute(hostPath) ? withSettledWorkspaceRead : withSettledFileRead)(
      { ...input, relativePath: hostPath },
      (attention, settlement) =>
        readResolvedFile(input, "contained", hostPath).pipe(
          Effect.map((result) =>
            attention === null ? result : { ...result, publicationAttention: attention },
          ),
          Effect.mapError((error) =>
            settledReadFailure(error, attention, settlement.currentMissing),
          ),
        ),
    );
  });
  const protectedHostFile = (file: string) => {
    const segments = file.split(path.sep);
    return (
      isNetworkPath(file) ||
      workspaceEntryDisposition(file).mutation === "owner" ||
      segments.some(
        (part, index) =>
          (part === ".scient" || part === ".scient-next") &&
          workspaceEntryDisposition(segments.slice(index).join("/")).mutation === "owner",
      ) ||
      isInSourceFileStore(file)
    );
  };
  // A Files save may replace one existing file. Its parent never becomes a known workspace.
  const externalEditTarget = Effect.fn("WorkspaceFileSystem.externalEditTarget")(function* (
    input: Pick<ProjectWriteFileInput, "cwd" | "relativePath">,
  ) {
    const name = input.relativePath;
    if (!path.isAbsolute(name) || isNetworkPath(name)) return null;
    const file = path.resolve(name);
    if (protectedHostFile(file) || (yield* isServerInternalPath(file))) return null;
    const canonical = yield* Effect.promise(async () => {
      try {
        // Allow directory aliases such as macOS /tmp, but never replace a symbolic link.
        if (!(await NodeFSP.lstat(file)).isFile()) return null;
        const root = await realpathWithFallback(path.resolve(input.cwd));
        const resolved = await realpathWithFallback(file);
        if (
          isInsideRealRoot(root, resolved) ||
          protectedHostFile(resolved) ||
          (await isInGitFolder(resolved)) ||
          (resolved !== file && (await isInGitFolder(file)))
        )
          return null;
        await NodeFSP.access(resolved, NodeFS.constants.R_OK | NodeFS.constants.W_OK);
        return resolved;
      } catch {
        return null;
      }
    });
    if (canonical === null || (canonical !== file && (yield* isServerInternalPath(canonical))))
      return null;
    return { cwd: path.dirname(canonical), relativePath: path.basename(canonical) };
  });
  const viewFile: WorkspaceFileSystem["Service"]["viewFile"] = Effect.fn(
    "WorkspaceFileSystem.viewFile",
  )(function* (input, hostEditing = false) {
    yield* assertNetworkPathWithinRoot(input);
    const hostPath = yield* toHostPath(input.relativePath);
    const rootExists = yield* fileSystem.exists(input.cwd).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: path.resolve(input.cwd, input.relativePath),
            operationPath: input.cwd,
            operation: "stat",
            cause,
          }),
      ),
    );
    if (!rootExists) return yield* readResolvedFile(input, "view", hostPath);
    const result = yield* withSettledWorkspaceRead(
      { ...input, relativePath: hostPath },
      (attention, settlement) =>
        readResolvedFile(input, "view", hostPath).pipe(
          Effect.map((result) =>
            attention === null ? result : { ...result, publicationAttention: attention },
          ),
          Effect.mapError((error) =>
            settledReadFailure(error, attention, settlement.currentMissing),
          ),
        ),
    );
    if (
      hostEditing &&
      result.outsideWorkspace &&
      !result.truncated &&
      result.revision !== PROJECT_MISSING_FILE_REVISION &&
      (yield* knownWorkspaces.assertContains(path.resolve(input.cwd)).pipe(Effect.isSuccess)) &&
      (yield* externalEditTarget(input))
    ) {
      return { ...result, readOnly: false };
    }
    return result;
  });
  // SCIENT-FORK:END

  // Resolve existing ancestors and reject dangling links so creation cannot follow symlinks outside root.
  const resolveWriteTarget = Effect.fn("WorkspaceFileSystem.resolveWriteTarget")(function* (
    input: Pick<ProjectWriteFileInput, "cwd" | "relativePath">,
  ) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      // Resolve `..` in cwd the way the relative path was resolved, before following links.
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });

    // Split the host path, not the display relativePath: on POSIX `\` is a file name character.
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            // Only a missing entry is skipped; one that exists but cannot resolve is a dangling link.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    // The path as named is checked too: a `.git/config` symlink resolves away the `.git`.
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const inGitFolder = Effect.fn("WorkspaceFileSystem.inGitFolder")((checkedPath: string) =>
      Effect.tryPromise({
        try: () => isInGitFolder(checkedPath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: checkedPath,
            operation: "stat",
            cause,
          }),
      }),
    );
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* inGitFolder(realTargetPath)) ||
      (yield* inGitFolder(namedTargetPath))
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    return { relativePath: target.relativePath, realTargetPath };
  });

  // SCIENT-FORK:START — the Files panel's moves, copies, new folders and Trash.
  const resolveEntryPath: WorkspaceFileSystem["Service"]["resolveEntryPath"] = Effect.fn(
    "WorkspaceFileSystem.resolveEntryPath",
  )(function* (input) {
    const cwd = path.resolve(input.cwd);
    yield* knownWorkspaces.assertContains(cwd);
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: cwd,
      relativePath: input.relativePath,
    });
    const segments = path.relative(cwd, target.absolutePath).split(path.sep);
    const resolved = yield* Effect.tryPromise({
      try: async () => {
        const realRoot = await NodeFSP.realpath(cwd);
        // The parent must resolve to itself: no symlinked folder on the way.
        const parent = path.join(realRoot, ...segments.slice(0, -1));
        const realParent = await NodeFSP.realpath(parent);
        const absolutePath = path.join(realParent, segments.at(-1) ?? "");
        const allowed =
          segments[0] !== "" &&
          realParent === parent &&
          isInsideRealRoot(realRoot, absolutePath) &&
          !isInSourceFileStore(absolutePath) &&
          !(await isInGitFolder(absolutePath));
        return { realRoot, absolutePath, allowed };
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    if (!resolved.allowed) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: resolved.realRoot,
        resolvedPath: resolved.absolutePath,
      });
    }
    return { relativePath: target.relativePath, absolutePath: resolved.absolutePath };
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START — revision-checked saves, exclusive creates, renames and deletes.
  const mutations = yield* makeWorkspaceFileMutations({
    fileSystem,
    path,
    workspacePaths,
    workspaceEntries,
    readFile: (input) => readResolvedFile(input, "contained"),
    get nativePublicationHelper() {
      return acceptedNativeFilePublicationHelper(helperPath);
    },
    resolveRetentionStorageDirectory,
    retentionDirectoryFor,
    realpathForRead: realpathWithFallback,
    retentionLimitBytes: config.filePublicationRetentionLimitBytes ?? null,
    fileHistoryDirectory: path.join(config.baseDir, "file-history"),
    // Sources' content-addressed files are shared by every attachment with their bytes.
    isProtectedPath: async (absolutePath) =>
      isInSourceFileStore(absolutePath) || (await isInGitFolder(absolutePath)),
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START authorize upstream write targets before Scient atomic mutations.
  const assertWritableTarget = Effect.fnUntraced(function* (
    input: Pick<ProjectWriteFileInput, "cwd" | "relativePath">,
  ) {
    const normalized = { ...input, cwd: path.resolve(input.cwd) };
    yield* knownWorkspaces.assertContains(normalized.cwd);
    yield* resolveWriteTarget(normalized);
    return normalized;
  });
  // A retried save keeps its first BOM decision, so it replays the same bytes even after
  // another program changed the file; mutation receipts are matched by those bytes.
  const bomDecisions = new Map<string, boolean>();
  // One at a time per file: two saves made from the same text must not both replace it.
  const writeLocks = yield* KeyedLock.make<string>();
  const inodeLocks = yield* KeyedLock.make<string>();
  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input, hostEditing = false) {
    const external = hostEditing && path.isAbsolute(input.relativePath);
    if (external) yield* knownWorkspaces.assertContains(path.resolve(input.cwd));
    const target = external ? yield* externalEditTarget(input) : yield* assertWritableTarget(input);
    if (!target || (external && (!input.expectedRevision || input.createOnly))) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    const { realTargetPath } = yield* resolveWriteTarget(target);
    const decided = input.mutationId === undefined ? undefined : bomDecisions.get(input.mutationId);
    const replacesFile =
      decided === undefined &&
      (yield* fileSystem.exists(realTargetPath).pipe(Effect.orElseSucceed(() => false)));
    // readFile decodes the BOM away, so an editor save would otherwise drop it from the file.
    const keepsBom =
      input.encoding !== "base64" &&
      (decided ??
        (replacesFile &&
          !input.contents.startsWith(UTF8_BOM) &&
          (yield* Effect.promise(() => startsWithUtf8Bom(realTargetPath)))));
    if (input.mutationId !== undefined && decided === undefined) {
      bomDecisions.set(input.mutationId, keepsBom);
      if (bomDecisions.size > 512) bomDecisions.delete(bomDecisions.keys().next().value!);
    }
    const contents = keepsBom ? UTF8_BOM + input.contents : input.contents;
    // T3's `ifRevisions` check runs here, before Scient's write, under the same per-file lock.
    const write = Effect.gen(function* () {
      if (input.ifRevisions !== undefined) {
        // The text to write is fine too: another client, or a save whose answer got lost, wrote it.
        const accepted = [...input.ifRevisions, fileContentRevision(input.contents)];
        const expected = yield* readResolvedFile(
          { ...target, allowMissing: true },
          "contained",
          undefined,
          SAVE_COMPARE_MAX_BYTES,
        ).pipe(
          Effect.map(
            (disk: ProjectReadFileResult) =>
              disk.exists !== false &&
              !disk.truncated &&
              accepted.includes(fileContentRevision(disk.contents)),
          ),
          Effect.catchTags({ WorkspaceBinaryFileError: () => Effect.succeed(false) }),
        );
        if (!expected) {
          return yield* new WorkspaceFileChangedError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
          });
        }
      }
      return yield* mutations.writeFile({ ...input, ...target, contents });
    });
    // Hard links share an inode. Always take the path lock first.
    const save = writeLocks.withLock(
      realTargetPath,
      Effect.gen(function* () {
        const info = yield* fileSystem.stat(realTargetPath).pipe(Effect.option);
        if (Option.isNone(info)) return yield* write;
        const { dev, ino, nlink } = info.value;
        if (Option.isNone(ino) || Option.getOrElse(nlink, () => 1n) <= 1n) return yield* write;
        return yield* inodeLocks.withLock(`${dev}:${ino.value}`, write);
      }),
    );
    // Runs detached, so a client that disconnects does not wait for a disk that hangs. Until the
    // write starts, its interrupt still stops the save.
    const saved = yield* Effect.uninterruptibleMask((restore) =>
      Effect.forkDetach(save).pipe(
        Effect.flatMap((fiber) =>
          restore(Fiber.join(fiber)).pipe(
            Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(fiber))),
          ),
        ),
      ),
    );
    return external ? { ...saved, relativePath: input.relativePath } : saved;
  });
  const createBinaryFile: WorkspaceFileSystem["Service"]["createBinaryFile"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.createBinaryFile({ ...input, ...target })),
    );
  const writeBinaryFile: WorkspaceFileSystem["Service"]["writeBinaryFile"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.writeBinaryFile({ ...input, ...target })),
    );
  const deleteFile: WorkspaceFileSystem["Service"]["deleteFile"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.deleteFile({ ...input, ...target })),
    );
  const inspectWriteTarget: WorkspaceFileSystem["Service"]["inspectWriteTarget"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.inspectWriteTarget({ ...input, ...target })),
    );
  const renameFile: WorkspaceFileSystem["Service"]["renameFile"] = Effect.fn(
    "WorkspaceFileSystem.renameFile",
  )(function* (input) {
    const source = yield* assertWritableTarget(input);
    yield* assertWritableTarget({ ...source, relativePath: input.destinationRelativePath });
    return yield* mutations.renameFile({ ...input, ...source });
  });
  const replaceFileRetained: WorkspaceFileSystem["Service"]["replaceFileRetained"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.replaceFileRetained({ ...input, ...target })),
    );
  const removeFileRetained: WorkspaceFileSystem["Service"]["removeFileRetained"] = (input) =>
    assertWritableTarget(input).pipe(
      Effect.flatMap((target) => mutations.removeFileRetained({ ...input, ...target })),
    );
  const {
    registerRetainedFileHistory,
    retainedWriteFolders,
    prepareRetainedDirectory,
    listFileVersions,
    discardFileVersion,
    withSettledFileRead,
    getMutationEpoch,
    watchOutsideReads,
    withWorkspacePublicationFence,
    withSettledWorkspaceRead,
    resolveFileMutation,
  } = mutations;
  // SCIENT-FORK:END

  // SCIENT-FORK:START — open-file watch.
  const { watchFile } = makeWorkspaceFileWatch({
    path,
    workspacePaths,
    waitForSettlement: (input) => withSettledFileRead(input, () => Effect.void),
  });
  // SCIENT-FORK:END

  return WorkspaceFileSystem.of({
    getMetadata,
    replaceFileRetained,
    removeFileRetained,
    registerRetainedFileHistory,
    // SCIENT-FORK:START — Overleaf preflights the folders each retained write needs.
    retainedWriteFolders,
    // SCIENT-FORK:END
    prepareRetainedDirectory,
    listFileVersions,
    discardFileVersion,
    withSettledFileRead,
    getMutationEpoch,
    watchOutsideReads,
    withWorkspacePublicationFence,
    withSettledWorkspaceRead,
    resolveFileMutation,
    createBinaryFile,
    writeBinaryFile,
    deleteFile,
    inspectWriteTarget,
    readFile,
    renameFile,
    // SCIENT-FORK:START — the Files panel's entry changes.
    resolveEntryPath,
    // SCIENT-FORK:END
    viewFile,
    watchFile,
    writeFile,
  });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);
