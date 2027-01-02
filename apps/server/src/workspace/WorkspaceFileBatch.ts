import {
  type ProjectFileFailure,
  type ProjectWriteFileBatchInput,
  type ProjectWriteFileBatchResult,
  ProjectWriteFileError,
  type ProjectWriteFileResult,
} from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import { workspaceEntryDisposition } from "../scient/workspace/WorkspaceEntryPolicy.ts";
import { PROJECT_READ_FILE_MAX_BYTES, type WorkspaceFileSystem } from "./WorkspaceFileSystem.ts";

type Files = Pick<WorkspaceFileSystem["Service"], "inspectWriteTarget" | "readFile" | "writeFile">;
type File = ProjectWriteFileBatchInput["files"][number];
type FailureContext = (
  cause: Effect.Error<ReturnType<Files["writeFile"]>>,
) => Omit<ConstructorParameters<typeof ProjectWriteFileError>[0], "cwd" | "relativePath">;

// Shared across connections. The normal writer still owns per-path locks, compare-and-swap,
// retained versions, BOM handling and mutation receipts, including during compensation.
const batches = Semaphore.makeUnsafe(1);

export const writeWorkspaceFileBatch = (
  files: Files,
  { cwd, files: requests }: ProjectWriteFileBatchInput,
  failureContext: FailureContext,
): Effect.Effect<ProjectWriteFileBatchResult, ProjectWriteFileError> =>
  batches.withPermit(
    Effect.gen(function* () {
      const failure = (file: File, reason: ProjectFileFailure, currentRevision?: string) =>
        new ProjectWriteFileError({
          cwd,
          relativePath: file.relativePath,
          mutationId: file.mutationId,
          failure: reason,
          ...(currentRevision === undefined ? {} : { currentRevision }),
        });
      const mapError = (file: File) => (cause: Parameters<FailureContext>[0]) =>
        new ProjectWriteFileError({
          cwd,
          relativePath: file.relativePath,
          mutationId: file.mutationId,
          ...failureContext(cause),
          cause,
        });
      const snapshot = Effect.fnUntraced(function* (file: File) {
        const path = { cwd, relativePath: file.relativePath };
        const target = yield* files.inspectWriteTarget(path).pipe(Effect.mapError(mapError(file)));
        // Viewer reads expand home and drive aliases. Never admit those aliases here.
        if (
          /^(?:~?[/\\]|[a-z]:)/iu.test(file.relativePath) ||
          target.traversesSymlink ||
          workspaceEntryDisposition(target.relativePath).mutation === "owner" ||
          workspaceEntryDisposition(target.canonicalRelativePath).mutation === "owner"
        ) {
          return yield* failure(file, "read_only_in_files");
        }
        const disk = yield* files.readFile(path).pipe(Effect.mapError(mapError(file)));
        if (disk.publicationAttention) {
          const { mutationId, retainedPaths, recoveryId } = disk.publicationAttention;
          return yield* new ProjectWriteFileError({
            ...path,
            mutationId,
            retainedPaths,
            recoveryId,
            failure: "recovery_required",
            publicationOutcome: "retained-attention",
          });
        }
        if (disk.readOnly || disk.outsideWorkspace)
          return yield* failure(file, "read_only_in_files");
        if (disk.exists === false || disk.truncated || disk.contents.startsWith("\uFEFF")) {
          return yield* failure(file, "operation_failed");
        }
        return { file, disk, canonical: target.canonicalRelativePath };
      });

      const paths = new Set<string>();
      const ids = new Set<string>();
      const entries = yield* Effect.forEach(requests, (file) =>
        Effect.gen(function* () {
          const entry = yield* snapshot(file);
          const key =
            HostProcess.Platform.defaultValue() === "win32"
              ? entry.canonical.toLowerCase()
              : entry.canonical;
          if (paths.has(key) || ids.has(file.mutationId)) {
            return yield* failure(file, "mutation_intent_conflict");
          }
          paths.add(key);
          ids.add(file.mutationId);
          // A replacement must also be readable in full for verification and rollback.
          const bytes = new TextEncoder().encode(file.contents);
          const bomBytes =
            entry.disk.byteLength - new TextEncoder().encode(entry.disk.contents).length;
          if (
            bytes.length + bomBytes > PROJECT_READ_FILE_MAX_BYTES ||
            bytes.includes(0) ||
            new TextDecoder().decode(bytes) !== file.contents
          ) {
            return yield* failure(file, "operation_failed");
          }
          return entry;
        }),
      );
      // A lost reply can leave the entire edit on disk. A mixed state requires reconciliation
      // before any further writes, even if some of the new text happens to match.
      if (!entries.every(({ file, disk }) => disk.contents === file.contents)) {
        for (const { file, disk } of entries) {
          if (disk.revision !== file.expectedRevision) {
            return yield* failure(file, "revision_conflict", disk.revision);
          }
        }
      }

      const receipts: ProjectWriteFileResult[] = [];
      const published: Array<(typeof entries)[number] & { revision: string }> = [];
      const publish = Effect.gen(function* () {
        for (const entry of entries) {
          const { file, disk } = entry;
          const { relativePath, mutationId, contents, expectedRevision } = file;
          if (contents === disk.contents) {
            receipts.push({ relativePath, mutationId, revision: disk.revision });
            continue;
          }
          const result = yield* files
            .writeFile({
              cwd,
              relativePath,
              mutationId,
              contents,
              expectedRevision,
              batchMember: true,
            })
            .pipe(Effect.mapError(mapError(file)));
          // Include this receipt in compensation even when the verification read fails.
          published.push({ ...entry, revision: result.revision });
          const current = yield* snapshot(file);
          if (
            current.canonical !== entry.canonical ||
            current.disk.revision !== result.revision ||
            current.disk.contents !== contents
          ) {
            return yield* failure(file, "target_changed", current.disk.revision);
          }
          receipts.push({ relativePath, mutationId, revision: result.revision });
        }
        for (const [i, { file, canonical }] of entries.entries()) {
          const current = yield* snapshot(file);
          if (current.canonical !== canonical || current.disk.revision !== receipts[i]!.revision) {
            return yield* failure(file, "target_changed", current.disk.revision);
          }
        }
        return { files: receipts };
      });

      // Disconnects can cancel preflight. Once publication starts, finish or compensate first.
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const result = yield* Effect.exit(publish);
          if (Exit.isSuccess(result)) return result.value;
          for (const { file, disk, revision, canonical } of published.reverse()) {
            // Never infer ownership from matching text alone. Only undo a verified publication
            // still at its receipt revision. The writer supplies a fresh mutation ID.
            yield* Effect.exit(
              Effect.gen(function* () {
                const current = yield* snapshot(file);
                if (
                  current.canonical !== canonical ||
                  current.disk.revision !== revision ||
                  current.disk.contents !== file.contents
                )
                  return;
                yield* files.writeFile({
                  cwd,
                  relativePath: file.relativePath,
                  contents: disk.contents,
                  expectedRevision: revision,
                  batchMember: true,
                });
              }),
            );
          }
          // A single writer's "unchanged" outcome cannot establish the outcome of the whole set.
          // Preserve recovery details and otherwise leave the outcome uncertain on any mismatch.
          let restored = true;
          for (const { file, disk, canonical } of entries) {
            const now = yield* Effect.exit(snapshot(file));
            if (
              Exit.isFailure(now) ||
              now.value.canonical !== canonical ||
              now.value.disk.revision !== disk.revision
            ) {
              restored = false;
            }
          }
          return yield* Effect.failCause(result.cause).pipe(
            Effect.mapError((error) => {
              if (
                !error.relativePath ||
                !error.failure ||
                error.publicationOutcome === "retained-attention"
              )
                return error;
              if (
                restored &&
                (published.length > 0 || error.failure === "mutation_intent_conflict")
              ) {
                // The original IDs may now name terminal receipts. Re-read before retrying.
                return new ProjectWriteFileError({
                  cwd,
                  relativePath: error.relativePath,
                  failure: "revision_conflict",
                  publicationOutcome: "unchanged",
                  cause: error,
                });
              }
              if (restored === (error.publicationOutcome === "unchanged")) return error;
              return new ProjectWriteFileError({
                cwd,
                relativePath: error.relativePath,
                failure: error.failure,
                ...(error.mutationId === undefined ? {} : { mutationId: error.mutationId }),
                ...(error.currentRevision === undefined
                  ? {}
                  : { currentRevision: error.currentRevision }),
                ...(restored ? { publicationOutcome: "unchanged" as const } : {}),
                cause: error,
              });
            }),
          );
        }),
      );
    }),
  );
