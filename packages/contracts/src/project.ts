import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Struct from "effect/Struct";
import { RepositoryIdentity, ThreadEnvMode } from "./environment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PhononPodcastVoice, PODCAST_LANGUAGES } from "./scient/chatGptDictation.ts";
import {
  DirectoryPathString,
  FilePathString,
  CommandId,
  ForwardCompatibleUnion,
  isUnknownUnionMember,
  IsoDateTime,
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
  type UnknownUnionMember,
} from "./baseSchemas.ts";

const PROJECT_SEARCH_ENTRIES_MAX_LIMIT = 200;
const PROJECT_SEARCH_CONTENTS_MAX_LIMIT = 500;
export const PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH = 256;
const PROJECT_FILE_PATH_MAX_LENGTH = 4096;

export const ProjectScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);
export type ProjectScriptIcon = typeof ProjectScriptIcon.Type;

export const ProjectScript = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  icon: ProjectScriptIcon,
  runOnWorktreeCreate: Schema.Boolean,
  runOnSettle: Schema.optional(Schema.Boolean),
  stopOnSettle: Schema.optional(Schema.Boolean),
  async: Schema.optional(Schema.Boolean),
  previewUrl: Schema.optional(TrimmedNonEmptyString),
  autoOpenPreview: Schema.optional(Schema.Boolean),
});
export type ProjectScript = typeof ProjectScript.Type;

export const PROJECT_TRACKED_FOLDERS_MAX = 128;

/**
 * A folder the project works in besides its home folder. Paths are absolute and only mean
 * something on the project's own environment. Git folders get their own history and review.
 */
export const ProjectTrackedFolder = Schema.Struct({
  path: NonBlankString,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /**
   * The server found this repository inside the project folder and keeps the entry in step with
   * the disk. Absent on a folder someone added.
   */
  discovered: Schema.optional(Schema.Boolean),
});
export type ProjectTrackedFolder = typeof ProjectTrackedFolder.Type;

/** The folders a caller adds to a project. Which repositories sit inside it is the server's to say. */
export const ProjectAddedFolders = Schema.Array(
  ProjectTrackedFolder.mapFields(Struct.omit(["discovered"])),
).check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX));

export const ProjectTrackedFolders = Schema.Array(ProjectTrackedFolder).check(
  Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX),
);

export const ProjectIconColor = Schema.Literals([
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
]);
export type ProjectIconColor = typeof ProjectIconColor.Type;

const ProjectLucideIconName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
);

const ProjectEmoji = TrimmedNonEmptyString.check(Schema.isMaxLength(32));

// Grapheme-count validation belongs to the server command boundary, not snapshot decoding.
export const ProjectMonogramText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{N}\p{M}\u200c\u200d]*$/u),
);

const ProjectLucideIcon = Schema.Struct({
  kind: Schema.Literal("lucide"),
  name: ProjectLucideIconName,
  color: ProjectIconColor,
});
const ProjectEmojiIcon = Schema.Struct({
  kind: Schema.Literal("emoji"),
  emoji: ProjectEmoji,
});
const ProjectMonogramIcon = Schema.Struct({
  kind: Schema.Literal("monogram"),
  text: ProjectMonogramText,
  color: ProjectIconColor,
});
export const ProjectFaviconPath = NonBlankString.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/\.(?:avif|gif|icns|ico|jpe?g|png|svg|webp)$/i),
);
export type ProjectFaviconPath = typeof ProjectFaviconPath.Type;

export const ProjectIconOverride = Schema.Union([
  ProjectLucideIcon,
  ProjectEmojiIcon,
  ProjectMonogramIcon,
]);
export type ProjectIconOverride = typeof ProjectIconOverride.Type;

const ProjectLucideIconWithLegacyMonogram = Schema.Struct({
  ...ProjectLucideIcon.fields,
  monogramText: Schema.optional(ProjectMonogramText),
  monogram: Schema.optional(ProjectMonogramText),
});
const projectIconMembers = [
  ProjectLucideIconWithLegacyMonogram,
  ProjectEmojiIcon,
  ProjectMonogramIcon,
] as const;
type ProjectIconMember = (typeof projectIconMembers)[number]["Type"];

const fromLegacyMonogram = (icon: ProjectIconMember): ProjectIconOverride => {
  if (icon.kind !== "lucide") return icon;
  const text = icon.monogramText ?? icon.monogram;
  return text === undefined
    ? { kind: "lucide", name: icon.name, color: icon.color }
    : { kind: "monogram", text, color: icon.color };
};

export const StoredProjectIcon = Schema.Union(projectIconMembers).pipe(
  Schema.decodeTo(
    Schema.toType(ProjectIconOverride),
    SchemaTransformation.transform<ProjectIconOverride, ProjectIconMember>({
      decode: fromLegacyMonogram,
      encode: (icon) => icon,
    }),
  ),
);

export const ReceivedProjectIcon = ForwardCompatibleUnion(projectIconMembers, "kind").pipe(
  Schema.decodeTo(
    Schema.NullOr(Schema.toType(ProjectIconOverride)),
    SchemaTransformation.transform<
      ProjectIconOverride | null,
      ProjectIconMember | UnknownUnionMember<"kind">
    >({
      decode: (icon) => (isUnknownUnionMember(icon) ? null : fromLegacyMonogram(icon)),
      encode: (icon) => icon as ProjectIconMember,
    }),
  ),
);

export const Project = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  faviconPath: Schema.optional(Schema.NullOr(NonBlankString)),
  projectIcon: Schema.optional(Schema.NullOr(ReceivedProjectIcon)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  // Opt-in because background sync performs network I/O and may move the checkout.
  autoPull: Schema.optional(Schema.Boolean),
  scripts: Schema.Array(ProjectScript),
  // Absent from older servers; that means a single-folder project.
  trackedFolders: Schema.optional(ProjectTrackedFolders),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type Project = typeof Project.Type;

export const ProjectSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  updatedAt: IsoDateTime,
});
export type ProjectSnapshot = typeof ProjectSnapshot.Type;

export const ProjectCreatePayload = Schema.Struct({
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  trackedFolders: Schema.optional(ProjectAddedFolders),
});
export type ProjectCreatePayload = typeof ProjectCreatePayload.Type;

export const ProjectUpdatePayload = Schema.Struct({
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  autoPull: Schema.optional(Schema.Boolean),
  // SCIENT-FORK:START — Read same-protocol older clients' monogram writes without losing their text.
  projectIcon: Schema.optional(Schema.NullOr(StoredProjectIcon)),
  // SCIENT-FORK:END
  faviconPath: Schema.optional(Schema.NullOr(NonBlankString)),
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  trackedFolders: Schema.optional(
    ProjectAddedFolders.annotate({
      description: "Extra folders by absolute path. Replaces the whole list.",
    }),
  ),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(
    Schema.Boolean.annotate({
      description: "Threads and files are kept.",
    }),
  ),
});
export type ProjectUpdatePayload = typeof ProjectUpdatePayload.Type;

export const ProjectMutation = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("project.create"),
    commandId: CommandId,
    projectId: ProjectId,
    ...ProjectCreatePayload.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("project.update"),
    commandId: CommandId,
    projectId: ProjectId,
    ...ProjectUpdatePayload.fields,
    // Applied to the list as the server has it, so two clients' edits do not undo each other.
    trackFolders: Schema.optional(ProjectAddedFolders),
    untrackFolders: Schema.optional(Schema.Array(NonBlankString)),
  }),
  Schema.Struct({
    type: Schema.Literal("project.delete"),
    commandId: CommandId,
    projectId: ProjectId,
    force: Schema.optional(Schema.Boolean),
    // The threads a confirm counted: a forced delete refuses when the project gained one since.
    expectedThreadIds: Schema.optional(Schema.Array(ThreadId)),
    // The shell sequence those threads were read at: a thread changed after it was not confirmed.
    snapshotSequence: Schema.optional(NonNegativeInt),
  }),
]);
export type ProjectMutation = typeof ProjectMutation.Type;

export class ProjectMutationError extends Schema.TaggedError<ProjectMutationError>()(
  "ProjectMutationError",
  {
    commandId: CommandId,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const ProjectEntryKind = Schema.Literals(["file", "directory"]);
export type ProjectEntryKind = typeof ProjectEntryKind.Type;

export const ProjectSearchEntriesInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  query: TrimmedString.check(Schema.isMaxLength(256)),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_SEARCH_ENTRIES_MAX_LIMIT)),
  kind: Schema.optional(ProjectEntryKind),
  imageOnly: Schema.optional(Schema.Boolean),
});
export type ProjectSearchEntriesInput = typeof ProjectSearchEntriesInput.Type;

// Paths keep the spaces a file name has, as in the file read and write results.
export const ProjectEntry = Schema.Struct({
  path: FilePathString,
  kind: ProjectEntryKind,
  ignored: Schema.optional(Schema.Boolean),
});
export type ProjectEntry = typeof ProjectEntry.Type;

export const ProjectSearchEntriesResult = Schema.Struct({
  entries: Schema.Array(ProjectEntry),
  truncated: Schema.Boolean,
});
export type ProjectSearchEntriesResult = typeof ProjectSearchEntriesResult.Type;

export const ProjectSearchContentsInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  // Preserve whitespace because it is significant in content queries.
  query: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH),
  ),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_SEARCH_CONTENTS_MAX_LIMIT)),
  caseSensitive: Schema.Boolean,
  wholeWord: Schema.Boolean,
  useRegex: Schema.Boolean,
});
export type ProjectSearchContentsInput = typeof ProjectSearchContentsInput.Type;

export const ProjectContentMatchRange = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
});
export type ProjectContentMatchRange = typeof ProjectContentMatchRange.Type;

export const ProjectContentMatch = Schema.Struct({
  path: FilePathString,
  lineNumber: PositiveInt,
  lineContent: Schema.String,
  matchRanges: Schema.Array(ProjectContentMatchRange),
});
export type ProjectContentMatch = typeof ProjectContentMatch.Type;

export const ProjectSearchContentsResult = Schema.Struct({
  matches: Schema.Array(ProjectContentMatch),
  truncated: Schema.Boolean,
  regexFallbackError: Schema.optional(Schema.String),
});
export type ProjectSearchContentsResult = typeof ProjectSearchContentsResult.Type;

export const ProjectListEntriesInput = Schema.Struct({
  cwd: NonBlankString,
  directoryPath: Schema.optional(DirectoryPathString),
});
export type ProjectListEntriesInput = typeof ProjectListEntriesInput.Type;

export const ProjectListEntriesResult = Schema.Struct({
  entries: Schema.Array(ProjectEntry),
  truncated: Schema.Boolean,
});
export type ProjectListEntriesResult = typeof ProjectListEntriesResult.Type;

export const ProjectDirectoryView = Schema.Literals(["ordinary", "with-internals"]);
export type ProjectDirectoryView = typeof ProjectDirectoryView.Type;

export const ProjectDirectoryEntryKind = Schema.Literals(["file", "directory", "symlink"]);
export type ProjectDirectoryEntryKind = typeof ProjectDirectoryEntryKind.Type;

export const ProjectDirectoryEntry = Schema.Struct({
  name: FilePathString,
  relativePath: FilePathString,
  kind: ProjectDirectoryEntryKind,
  // SCIENT-FORK:START — present only for a verified project Inbox, including an empty one.
  inboxCount: Schema.optionalKey(Schema.Number),
  // SCIENT-FORK:END
  createdAtMs: Schema.optionalKey(Schema.Number),
  readOnly: Schema.Boolean,
});
export type ProjectDirectoryEntry = typeof ProjectDirectoryEntry.Type;

export const ProjectListDirectoryInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativeDirectory: DirectoryPathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  view: ProjectDirectoryView,
  includeFileDates: Schema.optionalKey(Schema.Boolean),
});
export type ProjectListDirectoryInput = typeof ProjectListDirectoryInput.Type;

export const ProjectListDirectoryResult = Schema.Struct({
  // SCIENT-FORK:START — status for initialized Scient project roots only.
  inbox: Schema.optionalKey(
    Schema.Struct({ path: Schema.NullOr(FilePathString), count: Schema.Number }),
  ),
  // SCIENT-FORK:END
  entries: Schema.Array(ProjectDirectoryEntry),
  complete: Schema.Boolean,
});
export type ProjectListDirectoryResult = typeof ProjectListDirectoryResult.Type;

export const ProjectDirectoryFailure = Schema.Literals([
  "workspace_root_not_found",
  "workspace_root_create_failed",
  "workspace_root_stat_failed",
  "workspace_root_not_directory",
  "workspace_path_outside_root",
  "resolved_path_outside_root",
  "path_not_directory",
  "path_not_visible",
  "operation_failed",
]);
export type ProjectDirectoryFailure = typeof ProjectDirectoryFailure.Type;

export const ProjectDirectoryOperation = Schema.Literals([
  "realpath-workspace-root",
  "lstat-directory",
  "realpath-directory",
  "read-directory",
]);
export type ProjectDirectoryOperation = typeof ProjectDirectoryOperation.Type;
// Untracked files git ignores. Wholly ignored folders such as `node_modules`
// are left out, so the list stays small enough to pick from.
export const ProjectListIgnoredFilesInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  /** Case-insensitive path substring, applied before the listing cap. */
  query: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(256))),
});
export type ProjectListIgnoredFilesInput = typeof ProjectListIgnoredFilesInput.Type;

export const ProjectIgnoredFile = Schema.Struct({
  path: Schema.NonEmptyString,
  byteLength: NonNegativeInt,
});
export type ProjectIgnoredFile = typeof ProjectIgnoredFile.Type;

export const ProjectListIgnoredFilesResult = Schema.Struct({
  files: Schema.Array(ProjectIgnoredFile),
  truncated: Schema.Boolean,
});
export type ProjectListIgnoredFilesResult = typeof ProjectListIgnoredFilesResult.Type;

export const ProjectEntriesFailure = Schema.Literals([
  "workspace_root_not_found",
  "workspace_root_create_failed",
  "workspace_root_stat_failed",
  "workspace_root_not_directory",
  "search_index_create_failed",
  "search_index_scan_timed_out",
  "search_index_search_failed",
  "directory_list_failed",
]);
export type ProjectEntriesFailure = typeof ProjectEntriesFailure.Type;

type ProjectEntriesFailureContext = {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
  readonly cause?: unknown;
};

function decodedProjectErrorMessage(props: object): string | undefined {
  if (!("message" in props)) return undefined;
  return typeof props.message === "string" ? props.message : undefined;
}

export class ProjectSearchEntriesError extends Schema.TaggedError<ProjectSearchEntriesError>()(
  "ProjectSearchEntriesError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    queryLength: Schema.optional(NonNegativeInt),
    limit: Schema.optional(PositiveInt),
    failure: Schema.optional(ProjectEntriesFailure),
    normalizedCwd: Schema.optional(TrimmedNonEmptyString),
    timeout: Schema.optional(TrimmedNonEmptyString),
    detail: Schema.optional(TrimmedNonEmptyString),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(
    props: ProjectEntriesFailureContext & {
      readonly cwd: string;
      readonly queryLength: number;
      readonly limit: number;
    },
  ) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to search workspace entries in '${props.cwd}'.`,
    } as any);
  }
}

export class ProjectSearchContentsError extends Schema.TaggedError<ProjectSearchContentsError>()(
  "ProjectSearchContentsError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    queryLength: Schema.optional(NonNegativeInt),
    limit: Schema.optional(PositiveInt),
    failure: Schema.optional(ProjectEntriesFailure),
    normalizedCwd: Schema.optional(TrimmedNonEmptyString),
    timeout: Schema.optional(TrimmedNonEmptyString),
    detail: Schema.optional(TrimmedNonEmptyString),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(
    props: ProjectEntriesFailureContext & {
      readonly cwd: string;
      readonly queryLength: number;
      readonly limit: number;
    },
  ) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to search workspace contents in '${props.cwd}'.`,
    } as any);
  }
}

export class ProjectListEntriesError extends Schema.TaggedError<ProjectListEntriesError>()(
  "ProjectListEntriesError",
  {
    cwd: Schema.optional(NonBlankString),
    failure: Schema.optional(ProjectEntriesFailure),
    normalizedCwd: Schema.optional(NonBlankString),
    timeout: Schema.optional(TrimmedNonEmptyString),
    detail: Schema.optional(TrimmedNonEmptyString),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(props: ProjectEntriesFailureContext & { readonly cwd: string }) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ?? `Failed to list workspace entries in '${props.cwd}'.`,
    } as any);
  }
}

type ProjectDirectoryFailureContext = {
  readonly cwd: string;
  readonly relativeDirectory: string;
  readonly view: ProjectDirectoryView;
  readonly failure: ProjectDirectoryFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectDirectoryOperation;
  readonly operationPath?: string;
  readonly cause?: unknown;
};

export class ProjectListDirectoryError extends Schema.TaggedError<ProjectListDirectoryError>()(
  "ProjectListDirectoryError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    relativeDirectory: Schema.optional(DirectoryPathString),
    view: Schema.optional(ProjectDirectoryView),
    failure: Schema.optional(ProjectDirectoryFailure),
    resolvedPath: Schema.optional(FilePathString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectDirectoryOperation),
    operationPath: Schema.optional(FilePathString),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- reason not recorded before the move to Oxlint
  constructor(props: ProjectDirectoryFailureContext) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to list workspace directory '${props.relativeDirectory}' in '${props.cwd}'.`,
    } as any);
  }
}

export const ProjectReadFileInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  // Workspace-relative or absolute host path; only workspace-relative paths are writable.
  relativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  // Optional files can be absent without failing the read.
  allowMissing: Schema.optional(Schema.Boolean),
  // Returns the exact bytes. Omitted, the contents are text and a binary file fails.
  encoding: Schema.optional(Schema.Literal("base64")),
});
export type ProjectReadFileInput = typeof ProjectReadFileInput.Type;

export const ProjectFilePublicationAttention = Schema.Struct({
  recoveryId: TrimmedNonEmptyString,
  mutationId: TrimmedNonEmptyString,
  retainedPaths: Schema.Array(FilePathString),
  message: Schema.String,
});
export type ProjectFilePublicationAttention = typeof ProjectFilePublicationAttention.Type;

/** Whether a refused publication is proven unchanged or owns durable retained attention. */
export const ProjectFilePublicationOutcome = Schema.Literals(["unchanged", "retained-attention"]);
export type ProjectFilePublicationOutcome = typeof ProjectFilePublicationOutcome.Type;

// SCIENT-FORK:START — absence is not a content revision or a writable file snapshot.
export const PROJECT_MISSING_FILE_REVISION = "missing";
// SCIENT-FORK:END

export const ProjectReadFileResult = Schema.Struct({
  relativePath: FilePathString,
  contents: Schema.String,
  byteLength: NonNegativeInt,
  truncated: Schema.Boolean,
  /** A byte revision for existing files; PROJECT_MISSING_FILE_REVISION when exists is false. */
  revision: TrimmedNonEmptyString,
  // Optional for rolling compatibility with servers predating managed-path
  // read-only metadata. Current servers always provide it.
  readOnly: Schema.optional(Schema.Boolean),
  // Why a file is read-only, when the reason is where it lives: the file is
  // outside the workspace, reached by an absolute path, a path that climbs out,
  // or a link that leads out. Optional: older servers do not say.
  outsideWorkspace: Schema.optional(Schema.Boolean),
  publicationAttention: Schema.optional(ProjectFilePublicationAttention),
  // Omitted by older servers; false only for an absent optional file.
  exists: Schema.optional(Schema.Boolean),
});
export type ProjectReadFileResult = typeof ProjectReadFileResult.Type;

/** Subscribe to authoritative changes for one file that is currently open. */
export const ProjectSubscribeFileChangesInput = ProjectReadFileInput;
export type ProjectSubscribeFileChangesInput = typeof ProjectSubscribeFileChangesInput.Type;

/**
 * Ready closes the query-to-watcher race; both readiness and changes require an authoritative reread.
 * Watcher events cannot portably distinguish create/update/remove or supply the current revision.
 */
export const ProjectFileWatchEvent = Schema.Union([
  Schema.TaggedStruct("watch-ready", {
    relativePath: FilePathString,
  }),
  Schema.TaggedStruct("file-changed", {
    relativePath: FilePathString,
  }),
]);
export type ProjectFileWatchEvent = typeof ProjectFileWatchEvent.Type;

export const ProjectFileFailure = Schema.Literals([
  "workspace_path_outside_root",
  "resolved_path_outside_root",
  "path_not_file",
  "path_exists",
  "binary_file",
  // SCIENT-FORK:START — Scient's guarded file mutations.
  "revision_conflict",
  "target_changed",
  "recovery_required",
  "mutation_unavailable",
  "mutation_intent_conflict",
  "read_only_in_files",
  // SCIENT-FORK:END
  // Only for a write that names `ifRevisions`.
  "changed_on_disk",
  "operation_failed",
]);
export type ProjectFileFailure = typeof ProjectFileFailure.Type;

export const ProjectFileOperation = Schema.Literals([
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
]);
export type ProjectFileOperation = typeof ProjectFileOperation.Type;

/**
 * Why a filesystem operation failed, when the operating system said so. An
 * optional refinement of `operation_failed`, so older clients ignore it and
 * newer clients fall back to generic copy when an older server omits it.
 */
export const ProjectFileErrorReason = Schema.Literals(["not_found", "permission_denied"]);
export type ProjectFileErrorReason = typeof ProjectFileErrorReason.Type;

/**
 * The operating system's own error code for a failed operation (`EACCES`,
 * `EPERM`, ...), when there was one. `reason` groups codes that mean the same
 * to a person; the code lets a client say exactly what the system reported
 * without the union having to grow, which older clients could not decode.
 */
export const ProjectFileOsErrorCode = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]{0,31}$/u),
);
export type ProjectFileOsErrorCode = typeof ProjectFileOsErrorCode.Type;

type ProjectFileFailureContext = {
  readonly cwd: string;
  readonly relativePath: string;
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
  readonly currentRevision?: string;
  readonly mutationId?: string;
  readonly publicationOutcome?: ProjectFilePublicationOutcome;
  readonly recoveryId?: string;
  readonly retainedPaths?: ReadonlyArray<string>;
  readonly reason?: ProjectFileErrorReason;
  readonly osErrorCode?: string;
  readonly cause?: unknown;
};

export class ProjectReadFileError extends Schema.TaggedError<ProjectReadFileError>()(
  "ProjectReadFileError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    relativePath: Schema.optional(FilePathString),
    failure: Schema.optional(ProjectFileFailure),
    resolvedPath: Schema.optional(FilePathString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectFileOperation),
    operationPath: Schema.optional(FilePathString),
    mutationId: Schema.optional(TrimmedNonEmptyString),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(TrimmedNonEmptyString),
    retainedPaths: Schema.optional(Schema.Array(FilePathString)),
    reason: Schema.optional(ProjectFileErrorReason),
    osErrorCode: Schema.optional(ProjectFileOsErrorCode),
    currentMissing: Schema.optional(Schema.Literal(true)),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- reason not recorded before the move to Oxlint
  constructor(props: ProjectFileFailureContext & { readonly currentMissing?: true }) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to read workspace file '${props.relativePath}' in '${props.cwd}'.`,
    } as any);
  }
}

export const ProjectWriteFileInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  contents: Schema.String,
  // SCIENT-FORK:START — Scient's guarded file mutations.
  expectedRevision: Schema.optional(TrimmedNonEmptyString),
  mutationId: Schema.optional(TrimmedNonEmptyString),
  /** Create a new file atomically and fail if its path already exists. */
  createOnly: Schema.optional(Schema.Literal(true)),
  // SCIENT-FORK:END
  // The contents are exact bytes, as a read with this encoding returns them.
  encoding: Schema.optional(Schema.Literal("base64")),
  // `fileContentRevision` of each text this write may replace. A file with any other text than these
  // and `contents`, or a deleted one, stays as it is and the write fails with `changed_on_disk`.
  // Omitted, it replaces what is there.
  ifRevisions: Schema.optional(Schema.Array(Schema.String)),
});
export type ProjectWriteFileInput = typeof ProjectWriteFileInput.Type;

export const ProjectWriteFileResult = Schema.Struct({
  relativePath: FilePathString,
  revision: TrimmedNonEmptyString,
  mutationId: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectWriteFileResult = typeof ProjectWriteFileResult.Type;

// SCIENT-FORK:START — Save an edit spanning several existing text files.
export const PROJECT_WRITE_FILE_BATCH_MAX_FILES = 64;

export const ProjectWriteFileBatchInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  files: Schema.Array(
    Schema.Struct({
      relativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
      contents: Schema.String,
      expectedRevision: TrimmedNonEmptyString,
      mutationId: TrimmedNonEmptyString,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(PROJECT_WRITE_FILE_BATCH_MAX_FILES)),
});
export type ProjectWriteFileBatchInput = typeof ProjectWriteFileBatchInput.Type;

/** Receipts are in input order. Reconcile every participant after an uncertain failure. */
export const ProjectWriteFileBatchResult = Schema.Struct({
  files: Schema.Array(ProjectWriteFileResult),
});
export type ProjectWriteFileBatchResult = typeof ProjectWriteFileBatchResult.Type;
// SCIENT-FORK:END

export const PODCAST_UPLOAD_CHUNK_BYTES = 256 * 1024;
export const MAX_PODCAST_AUDIO_BYTES = 48 * 1024 * 1024;
export const MAX_PODCAST_SCRIPT_CHARACTERS = 80_000;
// Allow for podcast metadata while keeping even UTF-8 Markdown within the workspace read limit.
export const MAX_PODCAST_TRANSCRIPT_CHARACTERS = 300_000;

const PodcastTranscript = Schema.String.check(
  Schema.isMaxLength(MAX_PODCAST_TRANSCRIPT_CHARACTERS),
);

export const ProjectPodcastTextInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: ModelSelection,
  prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200_000)),
});
export type ProjectPodcastTextInput = typeof ProjectPodcastTextInput.Type;

export const PodcastNarrationEngine = Schema.Struct({
  provider: Schema.Literals(["phonon", "grok", "openai", "xai", "openrouter"]),
  engineId: TrimmedNonEmptyString,
  language: Schema.Literals(PODCAST_LANGUAGES),
  dual: Schema.Boolean,
  reverseVoices: Schema.optionalKey(Schema.Literal(true)),
  phononVoice: Schema.optionalKey(PhononPodcastVoice),
  secondPhononVoice: Schema.optionalKey(PhononPodcastVoice),
});
export type PodcastNarrationEngine = typeof PodcastNarrationEngine.Type;
export const DesktopPodcastRecording = Schema.Struct({
  provider: Schema.Literal("desktop"),
  engineId: TrimmedNonEmptyString,
  language: Schema.Literals(PODCAST_LANGUAGES),
  dual: Schema.Boolean,
  voices: Schema.Array(Schema.String),
});

/** The project's main workspace holds every episode; the server resolves it from the project. */
const podcastJobTarget = {
  projectId: ProjectId,
  stem: Schema.String.check(
    Schema.isPattern(/^[^<>:"/\\|?*\p{Cc}]{1,200}$/u),
    Schema.makeFilter((stem: string) => !/[. ]$/u.test(stem)),
  ),
  versionId: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
};
export const ProjectPodcastJobInput = Schema.Union([
  Schema.Struct({
    ...podcastJobTarget,
    action: Schema.Literal("start"),
    transcript: PodcastTranscript,
    /** A saved episode may have been moved since the viewer read it. */
    requireSaved: Schema.optionalKey(Schema.Literal(true)),
    /** Omit to publish audio already staged for this transcript with its original narrator. */
    narrator: Schema.optionalKey(PodcastNarrationEngine),
  }),
  Schema.Struct({
    ...podcastJobTarget,
    action: Schema.Literal("publish-local"),
    transcript: PodcastTranscript,
    narrator: DesktopPodcastRecording,
    audio: Schema.Uint8ArrayFromBase64.check(
      Schema.makeFilter(
        (audio: Uint8Array) => audio.byteLength > 0 && audio.byteLength <= MAX_PODCAST_AUDIO_BYTES,
      ),
    ),
  }),
  Schema.Struct({
    ...podcastJobTarget,
    action: Schema.Literal("upload-local"),
    uploadId: Schema.String.check(Schema.isUUID()),
    offset: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_PODCAST_AUDIO_BYTES)),
    chunk: Schema.Uint8ArrayFromBase64.check(
      Schema.makeFilter(
        (chunk: Uint8Array) => chunk.length > 0 && chunk.length <= PODCAST_UPLOAD_CHUNK_BYTES,
      ),
    ),
  }),
  Schema.Struct({
    ...podcastJobTarget,
    action: Schema.Literal("publish-upload"),
    uploadId: Schema.String.check(Schema.isUUID()),
    size: PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_PODCAST_AUDIO_BYTES)),
    transcript: PodcastTranscript,
    narrator: DesktopPodcastRecording,
  }),
  Schema.Struct({ ...podcastJobTarget, action: Schema.Literal("status") }),
  Schema.Struct({ ...podcastJobTarget, action: Schema.Literal("cancel") }),
]);
export type ProjectPodcastJobInput = typeof ProjectPodcastJobInput.Type;
export const PodcastJobState = Schema.Struct({
  jobId: Schema.String.check(Schema.isUUID()),
  phase: Schema.Literals([
    "queued",
    "narrating",
    "saving",
    "ready",
    "failed",
    "stopped",
    "interrupted",
  ]),
  completed: NonNegativeInt,
  total: NonNegativeInt,
  audioPath: Schema.optionalKey(FilePathString),
  message: Schema.optionalKey(Schema.String),
  invalidScript: Schema.optionalKey(Schema.Boolean),
  audioStaged: Schema.optionalKey(Schema.Boolean),
  canFallbackToKokoro: Schema.optionalKey(Schema.Literal(true)),
});
export type PodcastJobState = typeof PodcastJobState.Type;

export const ProjectSubscribePodcastJobsInput = Schema.Struct({ projectId: ProjectId });
export type ProjectSubscribePodcastJobsInput = typeof ProjectSubscribePodcastJobsInput.Type;
/** A job's new state, or `episodes` when scripts or MP3s in the project's Podcasts folder changed. */
export const PodcastJobEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("job"),
    stem: podcastJobTarget.stem,
    versionId: podcastJobTarget.versionId,
    state: PodcastJobState,
  }),
  Schema.Struct({ type: Schema.Literal("episodes") }),
]);
export type PodcastJobEvent = typeof PodcastJobEvent.Type;

export const ProjectEnsureScratchResult = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectEnsureScratchResult = typeof ProjectEnsureScratchResult.Type;

export const ProjectCreateNewInput = Schema.Struct({
  // SCIENT-FORK:START
  parentDirectory: Schema.optionalKey(NonBlankString),
  zipPath: Schema.optionalKey(NonBlankString),
  startingPoint: Schema.optionalKey(Schema.Literals(["blank", "study", "research"])),
  // SCIENT-FORK:END
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type ProjectCreateNewInput = typeof ProjectCreateNewInput.Type;

export const ProjectCreateNewResult = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: TrimmedNonEmptyString,
  /** The project and its files exist either way. */
  commitError: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ProjectCreateNewResult = typeof ProjectCreateNewResult.Type;

export const ProjectCreateFromThreadInput = Schema.Struct({
  threadId: ThreadId,
  destination: Schema.optionalKey(
    Schema.Struct({
      name: ProjectCreateNewInput.fields.name,
      parentDirectory: ProjectCreateNewInput.fields.parentDirectory,
      startingPoint: ProjectCreateNewInput.fields.startingPoint,
    }),
  ),
});
export type ProjectCreateFromThreadInput = typeof ProjectCreateFromThreadInput.Type;

export const ProjectCreateFromThreadResult = Schema.Struct({
  projectId: ProjectId,
  recoveryPath: Schema.optionalKey(NonBlankString),
});
export type ProjectCreateFromThreadResult = typeof ProjectCreateFromThreadResult.Type;

export class ProjectWriteFileError extends Schema.TaggedError<ProjectWriteFileError>()(
  "ProjectWriteFileError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    relativePath: Schema.optional(FilePathString),
    failure: Schema.optional(ProjectFileFailure),
    resolvedPath: Schema.optional(FilePathString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectFileOperation),
    operationPath: Schema.optional(FilePathString),
    currentRevision: Schema.optional(TrimmedNonEmptyString),
    mutationId: Schema.optional(TrimmedNonEmptyString),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(TrimmedNonEmptyString),
    retainedPaths: Schema.optional(Schema.Array(FilePathString)),
    reason: Schema.optional(ProjectFileErrorReason),
    osErrorCode: Schema.optional(ProjectFileOsErrorCode),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(props: ProjectFileFailureContext) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        (props.failure === "read_only_in_files"
          ? `Workspace file '${props.relativePath}' is read-only in Files.`
          : `Failed to write workspace file '${props.relativePath}' in '${props.cwd}'.`),
    } as any);
  }
}

export const ProjectRenameFileInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  destinationRelativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  /**
   * The revision the client last read. Omitted only for a file it cannot read
   * whole (binary or truncated), which is then renamed without a content check.
   */
  expectedRevision: Schema.optional(TrimmedNonEmptyString),
  mutationId: Schema.optional(TrimmedNonEmptyString),
  /** Also remove the folders the move leaves empty, never the workspace root itself. */
  removeEmptyFolders: Schema.optional(Schema.Literal(true)),
});
export type ProjectRenameFileInput = typeof ProjectRenameFileInput.Type;

export const ProjectRenameFileResult = Schema.Struct({
  relativePath: FilePathString,
  destinationRelativePath: FilePathString,
  revision: TrimmedNonEmptyString,
  mutationId: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectRenameFileResult = typeof ProjectRenameFileResult.Type;

export class ProjectRenameFileError extends Schema.TaggedError<ProjectRenameFileError>()(
  "ProjectRenameFileError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    relativePath: Schema.optional(FilePathString),
    destinationRelativePath: Schema.optional(FilePathString),
    failure: Schema.optional(ProjectFileFailure),
    resolvedPath: Schema.optional(FilePathString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectFileOperation),
    operationPath: Schema.optional(FilePathString),
    currentRevision: Schema.optional(TrimmedNonEmptyString),
    mutationId: Schema.optional(TrimmedNonEmptyString),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(TrimmedNonEmptyString),
    retainedPaths: Schema.optional(Schema.Array(FilePathString)),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- reason not recorded before the move to Oxlint
  constructor(props: ProjectFileFailureContext & { readonly destinationRelativePath: string }) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to rename workspace file '${props.relativePath}' to '${props.destinationRelativePath}' in '${props.cwd}'.`,
    } as any);
  }
}

export const ProjectDeleteFileInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString.check(Schema.isMaxLength(PROJECT_FILE_PATH_MAX_LENGTH)),
  /** The revision the client last read: a file changed since then is never deleted. */
  expectedRevision: TrimmedNonEmptyString,
  mutationId: Schema.optional(TrimmedNonEmptyString),
  /** Also remove the folders the file leaves empty, never the workspace root itself. */
  removeEmptyFolders: Schema.optional(Schema.Literal(true)),
});
export type ProjectDeleteFileInput = typeof ProjectDeleteFileInput.Type;

export const ProjectDeleteFileResult = Schema.Struct({
  relativePath: FilePathString,
  mutationId: Schema.optional(TrimmedNonEmptyString),
});
export type ProjectDeleteFileResult = typeof ProjectDeleteFileResult.Type;

export class ProjectDeleteFileError extends Schema.TaggedError<ProjectDeleteFileError>()(
  "ProjectDeleteFileError",
  {
    cwd: Schema.optional(TrimmedNonEmptyString),
    relativePath: Schema.optional(FilePathString),
    failure: Schema.optional(ProjectFileFailure),
    resolvedPath: Schema.optional(FilePathString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectFileOperation),
    operationPath: Schema.optional(FilePathString),
    currentRevision: Schema.optional(TrimmedNonEmptyString),
    mutationId: Schema.optional(TrimmedNonEmptyString),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(TrimmedNonEmptyString),
    retainedPaths: Schema.optional(Schema.Array(FilePathString)),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(props: ProjectFileFailureContext) {
    super({
      ...props,
      message:
        decodedProjectErrorMessage(props) ??
        `Failed to delete workspace file '${props.relativePath}' in '${props.cwd}'.`,
    } as any);
  }
}

export const ProjectListFileVersionsInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString,
});
export type ProjectListFileVersionsInput = typeof ProjectListFileVersionsInput.Type;

export const ProjectListFileVersionsResult = Schema.Struct({
  versions: Schema.Array(
    Schema.Struct({
      versionId: TrimmedNonEmptyString,
      mutationId: TrimmedNonEmptyString,
      retainedPath: FilePathString,
      revision: Schema.NullOr(Schema.String),
      byteLength: Schema.Number,
      retainedAt: Schema.Number,
    }),
  ),
  retainedBytes: Schema.Number,
  limitBytes: Schema.NullOr(Schema.Number),
  attention: Schema.NullOr(ProjectFilePublicationAttention),
});
export type ProjectListFileVersionsResult = typeof ProjectListFileVersionsResult.Type;

export const ProjectDiscardFileVersionInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString,
  versionId: TrimmedNonEmptyString,
});
export type ProjectDiscardFileVersionInput = typeof ProjectDiscardFileVersionInput.Type;

export const ProjectDiscardFileVersionResult = Schema.Struct({
  versionId: TrimmedNonEmptyString,
});
export type ProjectDiscardFileVersionResult = typeof ProjectDiscardFileVersionResult.Type;

export const ProjectResolveFileMutationInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: FilePathString,
  recoveryId: TrimmedNonEmptyString,
  currentRevision: Schema.NullOr(TrimmedNonEmptyString),
  choice: Schema.Literal("accept-current"),
});
export type ProjectResolveFileMutationInput = typeof ProjectResolveFileMutationInput.Type;

export const ProjectResolveFileMutationResult = Schema.Struct({
  recoveryId: TrimmedNonEmptyString,
  revision: Schema.NullOr(TrimmedNonEmptyString),
});
export type ProjectResolveFileMutationResult = typeof ProjectResolveFileMutationResult.Type;
