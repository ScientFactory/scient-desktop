/**
 * Errors for Scient's workspace file mutations: a save whose file changed
 * since it was opened, and a create or rename whose destination exists.
 */
import {
  overleafFilesystemRefusalText,
  ScientOverleafFilesystemRefusalReason,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

/** A missing path, or one whose parent is not a folder. */
export const isAbsentError = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

export class WorkspaceFileRevisionConflictError extends Schema.TaggedError<WorkspaceFileRevisionConflictError>()(
  "WorkspaceFileRevisionConflictError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    currentRevision: Schema.String,
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' changed after it was opened. Reload it before saving.`;
  }
}

export class WorkspaceFileExistsError extends Schema.TaggedError<WorkspaceFileExistsError>()(
  "WorkspaceFileExistsError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' already exists in '${this.workspaceRoot}'.`;
  }
}

export class WorkspaceFileTargetChangedError extends Schema.TaggedError<WorkspaceFileTargetChangedError>()(
  "WorkspaceFileTargetChangedError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' no longer has its authorized target binding.`;
  }
}

export class WorkspaceFileRecoveryRequiredError extends Schema.TaggedError<WorkspaceFileRecoveryRequiredError>()(
  "WorkspaceFileRecoveryRequiredError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    recoveryId: Schema.String,
    retainedPaths: Schema.Array(Schema.String),
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' has retained versions requiring explicit recovery.`;
  }
}

export class WorkspaceFileMutationUnavailableError extends Schema.TaggedError<WorkspaceFileMutationUnavailableError>()(
  "WorkspaceFileMutationUnavailableError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
    /** A refusal with a reason of its own; absent for the general one. */
    reason: Schema.optionalKey(
      Schema.Union([
        Schema.Literal("kept-folder-not-empty"),
        ScientOverleafFilesystemRefusalReason,
      ]),
    ),
  },
) {
  override get message(): string {
    if (this.reason === "kept-folder-not-empty")
      return `This kept version of '${this.relativePath}' is a folder with files in it. Only an empty kept folder can be discarded; the version is still kept as it was.`;
    if (this.reason) return overleafFilesystemRefusalText(this.reason)!;
    return `Safe native publication is unavailable for workspace file '${this.relativePath}'. Your input has not been discarded.`;
  }
}

export class WorkspaceFileMutationIntentConflictError extends Schema.TaggedError<WorkspaceFileMutationIntentConflictError>()(
  "WorkspaceFileMutationIntentConflictError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
    publicationOutcome: Schema.optionalKey(Schema.Literals(["unchanged", "retained-attention"])),
  },
) {
  override get message(): string {
    return `The mutation identity for workspace file '${this.relativePath}' was reused for a different intent.`;
  }
}
