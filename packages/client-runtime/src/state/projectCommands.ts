import { msg } from "gt-i18n";
import { type MarkedText, markedTextEnglish } from "../errors/translatable.ts";
import { type EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  type EnvironmentRpcInput,
  type EnvironmentRpcSuccess,
  request,
  requestGuarded,
} from "../rpc/client.ts";
import type { EnvironmentProject } from "./models.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { createProject, deleteProject, updateProject } from "../operations/commands.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createFileMetadataAtoms } from "./fileMetadata.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { normalizeProjectPathForComparison, resolveWorkspaceFilePath } from "@t3tools/shared/path";

export type {
  CreateProjectInput,
  DeleteProjectInput,
  UpdateProjectInput,
} from "../operations/commands.ts";

export type OptimisticProjectFile = {
  readonly data: ProjectReadFileResult;
} & (
  | {
      readonly saved: false;
      /**
       * Revisions of the texts a save may replace: what the person saw before the edit, and what a
       * save that got no answer may have left. Null is the person's decision to replace anything.
       */
      readonly replaces: ReadonlyArray<string> | null;
      /** The file has another text on disk, so only a save that the person decided on goes out. */
      readonly changedOnDisk: boolean;
    }
  | {
      readonly saved: true;
      /** Only this query's next successful answer can replace the saved contents. */
      readonly confirmingQuery: Atom.Atom<unknown>;
    }
);

export interface OptimisticProjectFileTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

/** Identity shared by file persistence ownership and its ordered command lane. */
export function projectFileOperationKey(target: OptimisticProjectFileTarget): string {
  return JSON.stringify([target.environmentId, target.cwd, target.relativePath]);
}

function writtenFilePaths(
  input: EnvironmentRpcInput<typeof WS_METHODS.projectsWriteFile>,
  result: EnvironmentRpcSuccess<typeof WS_METHODS.projectsWriteFile>,
) {
  return new Set(
    [result.relativePath, input.relativePath].map((path) =>
      resolveWorkspaceFilePath(path, input.cwd),
    ),
  );
}

export class ScratchProjectNotLoadedError extends Schema.TaggedError<ScratchProjectNotLoadedError>()(
  "ScratchProjectNotLoadedError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("The folder for threads without a project has not reached this device yet. Try again."),
    ];
  }
}

const FILE_CACHE_IDLE_TTL_MS = 5 * 60_000;

// Kept alive so a swept node does not reset the count and fake a refresh. Only directories a
// diff preview has read are ever created.
const fileWriteRevisions = Atom.family((_key: string) => Atom.make(0).pipe(Atom.keepAlive));
export const projectFileWriteRevision = (environmentId: EnvironmentId, cwd: string) =>
  fileWriteRevisions(JSON.stringify([environmentId, normalizeProjectPathForComparison(cwd)]));

export function createProjectEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | SecureRandom.SecureRandom | R, E>,
  options: {
    readonly projectAtom: (ref: ScopedProjectRef) => Atom.Atom<EnvironmentProject | null>;
  },
) {
  const fileMetadata = createFileMetadataAtoms(runtime);
  const projectScheduler = createAtomCommandScheduler();
  const fileScheduler = createAtomCommandScheduler();
  let sequence = 0;
  const optimisticFileFamily = Atom.family((key: string) =>
    Atom.make<OptimisticProjectFile | null>(null).pipe(
      // A saved overlay outlives a closed preview as long as the stale read it covers.
      Atom.setIdleTTL(FILE_CACHE_IDLE_TTL_MS),
      Atom.withLabel(`environment-data:projects:optimistic-file:${key}`),
    ),
  );
  const readFile = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:projects:read-file",
    tag: WS_METHODS.projectsReadFile,
    // A file can change outside this client, so reopening it reads it again. The idle TTL only
    // keeps the last contents on screen while that read runs.
    staleTimeMs: 0,
    idleTtlMs: FILE_CACHE_IDLE_TTL_MS,
    onAnswer: (target, _value, registry): Effect.Effect<void> =>
      Effect.sync(() => {
        const atom = optimisticFileFamily(
          projectFileOperationKey({ environmentId: target.environmentId, ...target.input }),
        );
        const overlay = registry.get(atom);
        if (overlay?.saved && overlay.confirmingQuery === readFile(target))
          registry.set(atom, null);
      }),
    execute: (input) =>
      fileMetadata.seedAfterRead(request(WS_METHODS.projectsReadFile, input), (result, isCurrent) =>
        result.exists === false
          ? Effect.void
          : fileMetadata.rememberFile(input.cwd, result, isCurrent),
      ),
  });
  const projectConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { projectId: string } }) =>
      JSON.stringify([environmentId, input.projectId]),
  };
  function refreshWrite(
    environmentId: EnvironmentId,
    input: EnvironmentRpcInput<typeof WS_METHODS.projectsWriteFile>,
    registry: AtomRegistry.AtomRegistry,
    result: EnvironmentRpcSuccess<typeof WS_METHODS.projectsWriteFile>,
  ) {
    // A diff can be rooted at a nested repository inside the editor's workspace.
    let directory = input.cwd;
    for (const segment of result.relativePath.split("/")) {
      const revision = projectFileWriteRevision(environmentId, directory);
      if (registry.getNodes().has(revision)) registry.update(revision, (count) => count + 1);
      directory = resolveWorkspaceFilePath(segment, directory);
    }
    for (const path of writtenFilePaths(input, result))
      fileMetadata.refreshPath(environmentId, path, registry);
  }
  const fileConcurrency = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { cwd: string; relativePath: string };
    }) =>
      projectFileOperationKey({ environmentId, cwd: input.cwd, relativePath: input.relativePath }),
  };
  return {
    fileMetadata: fileMetadata.metadata,
    fileMetadataThread: fileMetadata.retainThread,
    invalidateFileMetadata: createEnvironmentCommand(runtime, {
      label: "environment-data:filesystem:invalidate-metadata",
      execute: (input: { paths: ReadonlyArray<string> }, registry, environmentId) =>
        Effect.forEach([...new Set(input.paths)], (path) =>
          fileMetadata
            .invalidate(path)
            .pipe(
              Effect.tap(() =>
                Effect.sync(() => fileMetadata.refreshPath(environmentId, path, registry)),
              ),
            ),
        ),
    }),
    searchEntries: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:search-entries",
      tag: WS_METHODS.projectsSearchEntries,
      staleTimeMs: 15_000,
      execute: (input) =>
        fileMetadata.seedAfterRead(
          request(WS_METHODS.projectsSearchEntries, input),
          (result, isCurrent) => fileMetadata.rememberEntries(input.cwd, result.entries, isCurrent),
        ),
    }),
    listDirectory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:list-directory",
      tag: WS_METHODS.projectsListDirectory,
    }),
    listEntries: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:list-entries",
      tag: WS_METHODS.projectsListEntries,
      staleTimeMs: 30_000,
      idleTtlMs: 5 * 60_000,
      execute: (input) =>
        fileMetadata.seedAfterRead(
          request(WS_METHODS.projectsListEntries, input),
          (result, isCurrent) => fileMetadata.rememberEntries(input.cwd, result.entries, isCurrent),
        ),
    }),
    listIgnoredFiles: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:projects:list-ignored-files",
      tag: WS_METHODS.projectsListIgnoredFiles,
      staleTimeMs: 15_000,
    }),
    readFile,
    // Unlike the SWR query, this starts a new read only after preceding writes
    // in this renderer's file lane have settled (including failed writes).
    readFileOrdered: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:read-file-ordered",
      tag: WS_METHODS.projectsReadFile,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
    }),
    fileChanges: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:projects:file-changes",
      tag: WS_METHODS.projectsSubscribeFileChanges,
      // A watcher belongs only to the mounted viewer. Do not retain a native
      // filesystem subscription after its final consumer is gone.
      idleTtlMs: 0,
      transform: (stream, input) =>
        stream.pipe(
          Stream.tap(() =>
            Effect.gen(function* () {
              const path = resolveWorkspaceFilePath(input.relativePath, input.cwd);
              const supervisor = yield* EnvironmentSupervisor;
              const registry = yield* AtomRegistry.AtomRegistry;
              yield* fileMetadata.invalidate(path);
              fileMetadata.refreshPath(supervisor.target.environmentId, path, registry);
            }),
          ),
        ),
    }),
    optimisticFile: (target: OptimisticProjectFileTarget) =>
      optimisticFileFamily(projectFileOperationKey(target)),
    create: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:project:create",
      execute: createProject,
      scheduler: projectScheduler,
      concurrency: projectConcurrency,
    }),
    update: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:project:update",
      execute: updateProject,
      scheduler: projectScheduler,
      concurrency: projectConcurrency,
    }),
    delete: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:project:delete",
      execute: deleteProject,
      scheduler: projectScheduler,
      concurrency: projectConcurrency,
    }),
    // Finds or creates the environment's Scratch project and resolves once the
    // project is in the client store, since drafts key off its stored path.
    openScratch: createEnvironmentCommand(runtime, {
      label: "environment-data:projects:open-scratch",
      execute: (
        input: EnvironmentRpcInput<typeof WS_METHODS.projectsEnsureScratch>,
        registry,
        environmentId,
      ) =>
        request(WS_METHODS.projectsEnsureScratch, input).pipe(
          Effect.flatMap(({ projectId }) =>
            AtomRegistry.toStream(registry, options.projectAtom({ environmentId, projectId })).pipe(
              Stream.filter(Predicate.isNotNull),
              Stream.runHead,
              Effect.timeoutOption("10 seconds"),
              Effect.map(Option.flatten),
              Effect.flatMap(
                Option.match({
                  onSome: Effect.succeed,
                  onNone: () => Effect.fail(new ScratchProjectNotLoadedError({ projectId })),
                }),
              ),
            ),
          ),
        ),
      scheduler: projectScheduler,
      concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    }),
    createNew: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:create-new",
      tag: WS_METHODS.projectsCreateNew,
      scheduler: projectScheduler,
      concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    }),
    moveThreadWorkspace: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:threads:move-workspace",
      tag: WS_METHODS.threadsMoveWorkspace,
      scheduler: projectScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}`,
      },
    }),
    createFromThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:create-from-thread",
      tag: WS_METHODS.projectsCreateFromThread,
      scheduler: projectScheduler,
      concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    }),
    listFileVersions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:list-file-versions",
      tag: WS_METHODS.projectsListFileVersions,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
    }),
    discardFileVersion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:discard-file-version",
      tag: WS_METHODS.projectsDiscardFileVersion,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
    }),
    resolveFileMutation: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:resolve-file-mutation",
      tag: WS_METHODS.projectsResolveFileMutation,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
    }),
    writeFileBatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:write-file-batch",
      tag: WS_METHODS.projectsWriteFileBatch,
      scheduler: fileScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify(["file-batch", environmentId, input.cwd]),
      },
      execute: Effect.fn("ProjectCommands.writeFileBatch")(function* (input) {
        const result = yield* requestGuarded(WS_METHODS.projectsWriteFileBatch, input);
        for (const [index, file] of input.files.entries()) {
          const receipt = result.files[index];
          if (receipt)
            yield* Effect.forEach(
              writtenFilePaths({ cwd: input.cwd, ...file }, receipt),
              fileMetadata.invalidate,
            );
        }
        return result;
      }),
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          for (const [index, file] of input.files.entries()) {
            const receipt = result.files[index];
            if (receipt)
              refreshWrite(environmentId, { cwd: input.cwd, ...file }, registry, receipt);
          }
        }),
    }),
    writeFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:write-file",
      tag: WS_METHODS.projectsWriteFile,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
      execute: Effect.fn("ProjectCommands.writeFile")(
        function* (input) {
          const mutationId =
            input.mutationId ?? (yield* (yield* SecureRandom.SecureRandom).uuidV4());
          return yield* requestGuarded(WS_METHODS.projectsWriteFile, { ...input, mutationId });
        },
        (effect, input) =>
          effect.pipe(
            Effect.tap((result) =>
              Effect.forEach(writtenFilePaths(input, result), fileMetadata.invalidate),
            ),
          ),
      ),
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          refreshWrite(environmentId, input, registry, result);
        }),
    }),
    // One stream per environment and project, dropped when its last consumer unmounts. Each event
    // is a new value: identical consecutive `episodes` events must not collapse into one.
    podcastJobEvents: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:projects:podcast-jobs",
      tag: WS_METHODS.projectsSubscribePodcastJobs,
      idleTtlMs: 0,
      transform: (stream) =>
        stream.pipe(
          Stream.rechunk(1),
          Stream.map((event) => ({ event, sequence: ++sequence })),
        ),
    }),
    podcastText: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:projects:podcast-text",
      tag: WS_METHODS.projectsPodcastText,
    }),
    podcastJob: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:projects:podcast-job",
      tag: WS_METHODS.projectsPodcastJob,
      concurrency: { mode: "parallel" },
    }),
    renameFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:rename-file",
      tag: WS_METHODS.projectsRenameFile,
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
      execute: Effect.fn("ProjectCommands.renameFile")(
        function* (input) {
          const mutationId =
            input.mutationId ?? (yield* (yield* SecureRandom.SecureRandom).uuidV4());
          return yield* requestGuarded(WS_METHODS.projectsRenameFile, { ...input, mutationId });
        },
        (effect, input) =>
          effect.pipe(
            Effect.tap((result) =>
              Effect.forEach(
                new Set(
                  [
                    input.relativePath,
                    input.destinationRelativePath,
                    result.destinationRelativePath,
                  ].map((path) => resolveWorkspaceFilePath(path, input.cwd)),
                ),
                fileMetadata.invalidate,
              ),
            ),
          ),
      ),
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          for (const path of new Set(
            [input.relativePath, input.destinationRelativePath, result.destinationRelativePath].map(
              (path) => resolveWorkspaceFilePath(path, input.cwd),
            ),
          ))
            fileMetadata.refreshPath(environmentId, path, registry);
        }),
    }),
    deleteFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:projects:delete-file",
      tag: WS_METHODS.projectsDeleteFile,
      execute: Effect.fn("ProjectCommands.deleteFile")(function* (input) {
        const mutationId = input.mutationId ?? (yield* (yield* SecureRandom.SecureRandom).uuidV4());
        return yield* request(WS_METHODS.projectsDeleteFile, { ...input, mutationId });
      }),
      scheduler: fileScheduler,
      concurrency: fileConcurrency,
    }),
  };
}
