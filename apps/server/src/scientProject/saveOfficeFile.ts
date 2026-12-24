import { OfficeSaveError, OFFICE_SAVE_MAX_BYTES } from "@t3tools/contracts/scientProject";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Yauzl from "yauzl";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import { workspaceEntryDisposition } from "../scient/workspace/WorkspaceEntryPolicy.ts";
import { revisionForBytes } from "../scient/workspace/WorkspaceFileMutations.ts";

// Check the container and part type here. Each editor verifies its own content before upload.
async function matchesOfficeType(bytes: Uint8Array, part: string) {
  const zip = await Yauzl.fromBufferPromise(Buffer.from(bytes), { lazyEntries: true });
  try {
    const names = new Set<string>();
    for await (const entry of zip.eachEntry()) {
      if (names.has(entry.fileName) || entry.isEncrypted()) return false;
      names.add(entry.fileName);
    }
    return (
      names.has(part) &&
      names.has("[Content_Types].xml") &&
      !names.has("_xmlsignatures/origin.sigs")
    );
  } finally {
    zip.close();
  }
}

export const saveOfficeFile = Effect.fn("ScientProject.saveOfficeFile")(function* (input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly expectedRevision: string;
  readonly mutationId: string;
  readonly temporaryPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* WorkspaceFileSystem;
  const { relativePath, mutationId, expectedRevision } = input;
  const invalid = new OfficeSaveError({
    mutationId,
    failure: "operation_failed",
    message: "This Office file could not be verified.",
  });
  const cwd = yield* fs.realPath(input.cwd).pipe(Effect.mapError(() => invalid));
  const part = /\.pptx$/iu.test(relativePath)
    ? "ppt/presentation.xml"
    : /\.xlsx$/iu.test(relativePath)
      ? "xl/workbook.xml"
      : null;
  if (!part || path.isAbsolute(relativePath)) return yield* invalid;
  const target = yield* files
    .inspectWriteTarget({ cwd, relativePath })
    .pipe(Effect.mapError(() => invalid));
  if (
    target.traversesSymlink ||
    [target.relativePath, target.canonicalRelativePath].some(
      (name) => workspaceEntryDisposition(name).mutation === "owner",
    )
  )
    return yield* new OfficeSaveError({
      mutationId,
      failure: "read_only_in_files",
      message: "This file is read-only in Files.",
    });
  const read = Effect.fnUntraced(
    function* (name: string) {
      const stat = yield* fs.stat(name);
      if (stat.type !== "File" || Number(stat.size) > OFFICE_SAVE_MAX_BYTES) return yield* invalid;
      return yield* fs.readFile(name);
    },
    Effect.mapError(() => invalid),
  );
  const bytes = yield* read(input.temporaryPath);
  const destination = path.join(cwd, target.canonicalRelativePath);
  const original = yield* read(destination);
  const requestedRevision = revisionForBytes(bytes);
  const currentRevision = revisionForBytes(original);
  // Let the writer check its receipt when the first reply was lost. Its atomic revision
  // guard still applies even after these preliminary checks and the history copy.
  if (currentRevision !== expectedRevision && currentRevision !== requestedRevision)
    return yield* new OfficeSaveError({
      mutationId,
      failure: "revision_conflict",
      currentRevision,
      message: "The file changed outside this editor.",
    });
  for (const data of [original, bytes]) {
    if (
      !(yield* Effect.tryPromise({
        try: () => matchesOfficeType(data, part),
        catch: () => invalid,
      }))
    )
      return yield* invalid;
  }
  const result = yield* files
    .writeBinaryFile({
      cwd,
      relativePath,
      mutationId,
      expectedRevision,
      bytes,
      rejectSymlinks: true,
      keepPreviousVersion: true,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new OfficeSaveError({
            mutationId,
            failure:
              cause._tag === "WorkspaceFileRevisionConflictError"
                ? "revision_conflict"
                : cause._tag === "WorkspaceFileRecoveryRequiredError"
                  ? "recovery_required"
                  : cause._tag === "WorkspaceFileTargetChangedError"
                    ? "target_changed"
                    : cause._tag === "WorkspaceFileMutationIntentConflictError"
                      ? "mutation_intent_conflict"
                      : cause._tag === "WorkspaceFileMutationUnavailableError"
                        ? "mutation_unavailable"
                        : "operation_failed",
            message:
              cause._tag === "WorkspaceFileRevisionConflictError"
                ? "The file changed outside this editor."
                : cause._tag === "WorkspaceFileRecoveryRequiredError"
                  ? "Check File versions before continuing."
                  : "Scient could not confirm this save.",
            ...("publicationOutcome" in cause
              ? { publicationOutcome: cause.publicationOutcome }
              : {}),
            ...("currentRevision" in cause ? { currentRevision: cause.currentRevision } : {}),
            ...("recoveryId" in cause
              ? { recoveryId: cause.recoveryId, retainedPaths: cause.retainedPaths }
              : {}),
          }),
      ),
    );
  // A receipt proves a previous publication, even if the project has since
  // been restored to expectedRevision. Only acknowledge bytes still on disk.
  const published = revisionForBytes(yield* read(destination));
  if (published !== requestedRevision)
    return yield* new OfficeSaveError({
      mutationId,
      failure: "revision_conflict",
      currentRevision: published,
      message: "The file changed outside this editor.",
    });
  return { revision: result.revision, mutationId };
});
