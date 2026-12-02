import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PROJECT_FOLDER_COPY_CHUNK_BYTES = 2 * 1024 ** 2;

const CopyDigest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const CopyId = Schema.String.check(Schema.isUUID());
const ArchiveSize = NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER));
const Bytes = Schema.Uint8ArrayFromBase64.check(
  Schema.makeFilter((bytes: Uint8Array) => bytes.length <= PROJECT_FOLDER_COPY_CHUNK_BYTES),
);
const Cancel = Schema.TaggedStruct("cancel", { copyId: CopyId });

export const ProjectFolderCopyRead = Schema.Union([
  Schema.TaggedStruct("prepare", { copyId: CopyId, projectId: ProjectId }),
  Schema.TaggedStruct("chunk", {
    copyId: CopyId,
    offset: ArchiveSize,
    /** The most bytes to return. Pre-release clients omit it, and pre-release servers ignore it. */
    length: Schema.optionalKey(
      PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_FOLDER_COPY_CHUNK_BYTES)),
    ),
  }),
  Cancel,
]);
export type ProjectFolderCopyRead = typeof ProjectFolderCopyRead.Type;

export const ProjectFolderCopyReadResult = Schema.Union([
  Schema.TaggedStruct("prepared", {
    size: ArchiveSize,
    unpackedSize: ArchiveSize,
    digest: CopyDigest,
  }),
  Schema.TaggedStruct("chunk", { bytes: Bytes }),
  Schema.TaggedStruct("cancelled", {}),
]);

export const ProjectFolderCopyWrite = Schema.Union([
  Schema.TaggedStruct("begin", {
    copyId: CopyId,
    projectId: ProjectId,
    title: TrimmedNonEmptyString,
    destinationPath: TrimmedNonEmptyString,
    size: ArchiveSize,
    unpackedSize: ArchiveSize,
    digest: CopyDigest,
  }),
  Schema.TaggedStruct("chunk", { copyId: CopyId, offset: ArchiveSize, bytes: Bytes }),
  Schema.TaggedStruct("finish", { copyId: CopyId }),
  Cancel,
]);
export type ProjectFolderCopyWrite = typeof ProjectFolderCopyWrite.Type;

export const ProjectFolderCopyWriteResult = Schema.Union([
  Schema.TaggedStruct("accepted", {}),
  Schema.TaggedStruct("finished", { projectId: ProjectId }),
]);

export class ProjectFolderCopyError extends Schema.TaggedError<
  ProjectFolderCopyError,
  { readonly brand: unique symbol }
>()("ProjectFolderCopyError", {
  message: Schema.String,
  retryable: Schema.optionalKey(Schema.Boolean),
}) {}
