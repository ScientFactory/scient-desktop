import {
  ArtifactId,
  ArtifactRevisionId,
  LogicalDocumentKey,
  PdfSourceDescriptor,
} from "@scientfactory/document-artifacts";
import * as Schema from "effect/Schema";

const NonEmptyString = Schema.Trimmed.check(Schema.isNonEmpty());
const PathString = NonEmptyString.check(Schema.isMaxLength(4_096));

/** The two build drivers Scient uses. `null` on a status means neither was found. */
export const ScientLatexToolchainKind = Schema.Literals(["latexmk", "tectonic"]);
export type ScientLatexToolchainKind = typeof ScientLatexToolchainKind.Type;

/**
 * Where the driver came from. `system` is anything already on this computer's
 * PATH; `scient-managed` is the distribution Scient installed and owns.
 */
export const ScientLatexToolchainSource = Schema.Literals(["system", "scient-managed"]);
export type ScientLatexToolchainSource = typeof ScientLatexToolchainSource.Type;

/** A build driver that is on this computer but did not answer its version probe. */
export const ScientLatexUnusableToolchain = Schema.Struct({
  executable: Schema.String,
  /** The engine's own first line of complaint, or how the probe ended. */
  reason: Schema.String,
});
export type ScientLatexUnusableToolchain = typeof ScientLatexUnusableToolchain.Type;

export const ScientLatexToolchainStatus = Schema.Struct({
  kind: Schema.NullOr(ScientLatexToolchainKind),
  executable: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  probedAtEpochMs: Schema.Number,
  /** Absent when no engine was found, and on statuses that predate managed installs. */
  source: Schema.optionalKey(ScientLatexToolchainSource),
  /**
   * Only when no driver was found: the ones that exist but did not run, so
   * "not installed" and "installed but broken" read differently.
   */
  unusable: Schema.optionalKey(Schema.Array(ScientLatexUnusableToolchain)),
});
export type ScientLatexToolchainStatus = typeof ScientLatexToolchainStatus.Type;

export const ScientLatexCompiler = Schema.Literals(["pdflatex", "xelatex", "lualatex"]);
export type ScientLatexCompiler = typeof ScientLatexCompiler.Type;

/** Standalone compiler binaries runnable through the selected build driver. */
export const ScientLatexCompilerAvailability = Schema.Struct({
  compiler: ScientLatexCompiler,
  available: Schema.Boolean,
  executable: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
});
export type ScientLatexCompilerAvailability = typeof ScientLatexCompilerAvailability.Type;

/**
 * Downloading has progress only with a known byte total. Package seeding happens after the engine
 * exists and is best-effort, so it can end only in ready rather than invalidate the usable
 * distribution.
 */
export const ScientLatexManagedInstallPhase = Schema.Literals([
  "idle",
  "downloading",
  "verifying",
  "unpacking",
  "installing-packages",
  "ready",
  "failed",
]);
export type ScientLatexManagedInstallPhase = typeof ScientLatexManagedInstallPhase.Type;

/** Why an install stopped. Clients turn these into their own copy. */
export const ScientLatexManagedInstallFailureReason = Schema.Literals([
  "unsupported-platform",
  "unsupported-archive",
  "download-failed",
  "checksum-mismatch",
  "unpack-failed",
  "install-failed",
]);
export type ScientLatexManagedInstallFailureReason =
  typeof ScientLatexManagedInstallFailureReason.Type;

/**
 * Which part of an `unpack-failed` install broke: opening the archive, finding
 * the engine in what it unpacked to, or running that engine.
 */
export const ScientLatexManagedInstallFailureStep = Schema.Literals([
  "extract",
  "engine-missing",
  "engine-failed",
]);
export type ScientLatexManagedInstallFailureStep = typeof ScientLatexManagedInstallFailureStep.Type;

export const ScientLatexManagedInstallState = Schema.Struct({
  state: ScientLatexManagedInstallPhase,
  /** The pinned distribution this install is placing, or the installed one. */
  version: Schema.NullOr(Schema.String),
  bytesReceived: Schema.NullOr(Schema.Number),
  totalBytes: Schema.NullOr(Schema.Number),
  failureReason: Schema.NullOr(ScientLatexManagedInstallFailureReason),
  /** Present on `unpack-failed` from servers that report it. */
  failureStep: Schema.optionalKey(ScientLatexManagedInstallFailureStep),
  /** One line of what the failing tool said, for support; older servers omit it. */
  failureDetail: Schema.optionalKey(Schema.String),
  updatedAtEpochMs: Schema.Number,
  /**
   * Present only on an install that finished with its eager package fetch
   * unfinished. The engine works either way, so this is a note beside a
   * `ready` install, never a reason to offer another one.
   */
  packagesWarning: Schema.optional(Schema.String),
});
export type ScientLatexManagedInstallState = typeof ScientLatexManagedInstallState.Type;

/**
 * What the toolchain endpoint answers: the probe result every build snapshot
 * also carries, plus the managed-install facts only this endpoint reports.
 */
export const ScientLatexToolchainReport = Schema.Struct({
  ...ScientLatexToolchainStatus.fields,
  /** Tectonic's embedded XeTeX is not an independently installed compiler binary. */
  compilers: Schema.Array(ScientLatexCompilerAvailability),
  /** Scient has a pinned distribution it can install on this platform. */
  canInstallManaged: Schema.Boolean,
  /** Host-specific pinned base archive size, excluding additional packages; older servers omit it. */
  downloadBytes: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /** Absent until this server has been asked to install one. */
  managedInstall: Schema.optionalKey(ScientLatexManagedInstallState),
});
export type ScientLatexToolchainReport = typeof ScientLatexToolchainReport.Type;

export const ScientLatexDiagnosticSeverity = Schema.Literals(["error", "warning"]);
export type ScientLatexDiagnosticSeverity = typeof ScientLatexDiagnosticSeverity.Type;

/** Wire mirror of the server-side `LatexDiagnostic` produced by `parseLatexLog`. */
export const ScientLatexDiagnostic = Schema.Struct({
  severity: ScientLatexDiagnosticSeverity,
  file: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Int),
  message: Schema.String,
});
export type ScientLatexDiagnostic = typeof ScientLatexDiagnostic.Type;

export const ScientLatexBuildState = Schema.Literals([
  "idle",
  "queued",
  "running",
  "publishing",
  "succeeded",
  "failed",
  "cancelled",
]);
export type ScientLatexBuildState = typeof ScientLatexBuildState.Type;

/**
 * Poll until terminal and pendingRerun false because coalesced work re-arms immediately after
 * terminal write. Preserve the published descriptor through later failure so stale bindings still
 * display the last PDF.
 */
/** Why a build failed, as analytics reports it; never derived from the compiler's text. */
export const ScientLatexBuildFailureClass = Schema.Literals([
  "compile_error",
  "missing_package",
  "missing_engine",
  "no_output",
  "timeout",
  "sources_changed",
  "publish",
  "workspace",
  "internal",
]);
export type ScientLatexBuildFailureClass = typeof ScientLatexBuildFailureClass.Type;

export const ScientLatexBuildSnapshot = Schema.Struct({
  logicalDocumentKey: Schema.String,
  rootRelativePath: Schema.String,
  state: ScientLatexBuildState,
  diagnostics: Schema.Array(ScientLatexDiagnostic),
  descriptor: Schema.NullOr(PdfSourceDescriptor),
  failureSummary: Schema.NullOr(Schema.String),
  /** Present on a failed build this process ran. */
  failureClass: Schema.optional(ScientLatexBuildFailureClass),
  startedAtEpochMs: Schema.NullOr(Schema.Number),
  finishedAtEpochMs: Schema.NullOr(Schema.Number),
  toolchain: Schema.NullOr(ScientLatexToolchainStatus),
  /** A rebuild was requested while this one was still running and will follow it. */
  pendingRerun: Schema.Boolean,
  /** Source byte identities checked on both sides of this compile, never a navigation guess. */
  visualSourceRevisions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** BibTeX presentation from this successful PDF revision, never an editable source file. */
  compiledBibliography: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000_000))),
  /**
   * Present only while this build is fetching packages the last compile said
   * were missing. The state stays `running` throughout, so a client polls as
   * it already does and only the label it shows changes.
   */
  installingPackages: Schema.optional(Schema.Array(Schema.String)),
});
export type ScientLatexBuildSnapshot = typeof ScientLatexBuildSnapshot.Type;

export const ScientLatexRootEvidenceKind = Schema.Literals([
  "context",
  "magic-comment",
  "self-document",
  "static-dependency",
  "project-document",
]);
export type ScientLatexRootEvidenceKind = typeof ScientLatexRootEvidenceKind.Type;

export const ScientLatexRootCandidate = Schema.Struct({
  rootRelativePath: PathString,
  evidence: Schema.Array(ScientLatexRootEvidenceKind).check(Schema.isMaxLength(8)),
  independentlyCompilable: Schema.Boolean,
});
export type ScientLatexRootCandidate = typeof ScientLatexRootCandidate.Type;

export const ScientLatexResolutionIncompleteReason = Schema.Literals([
  "scan-limit",
  "file-too-large",
  "dynamic-input",
  "unsupported-command",
  "unreadable-file",
]);
export type ScientLatexResolutionIncompleteReason =
  typeof ScientLatexResolutionIncompleteReason.Type;

/**
 * Whether a TeX file of the workspace redefines, patches or lets an include command, wherever
 * it stands: "unknown" when the scan could not read every one whole.
 */
export const ScientLatexIncludeCommands = Schema.Literals(["unchanged", "changed", "unknown"]);
export type ScientLatexIncludeCommands = typeof ScientLatexIncludeCommands.Type;

const ScientLatexResolutionShared = {
  sourceRelativePath: PathString,
  candidates: Schema.Array(ScientLatexRootCandidate).check(Schema.isMaxLength(64)),
  indexGeneration: Schema.optional(
    Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  ),
  complete: Schema.Boolean,
  incompleteReasons: Schema.Array(ScientLatexResolutionIncompleteReason).check(
    Schema.isMaxLength(8),
  ),
  includeCommands: Schema.optional(ScientLatexIncludeCommands),
} as const;

export const ScientLatexResolveRequest = Schema.Struct({
  workspaceRoot: PathString,
  sourceRelativePath: PathString,
  /** A root explicitly chosen or carried by navigation from an existing document. */
  contextRootRelativePath: Schema.optional(PathString),
});
export type ScientLatexResolveRequest = typeof ScientLatexResolveRequest.Type;

export const ScientLatexResolveResult = Schema.Union([
  Schema.TaggedStruct("resolved", {
    ...ScientLatexResolutionShared,
    rootRelativePath: PathString,
    reason: ScientLatexRootEvidenceKind,
  }),
  Schema.TaggedStruct("ambiguous", ScientLatexResolutionShared),
  Schema.TaggedStruct("unresolved", ScientLatexResolutionShared),
]);
export type ScientLatexResolveResult = typeof ScientLatexResolveResult.Type;

export const ScientLatexBuildRequest = Schema.Struct({
  workspaceRoot: PathString,
  relativePath: PathString,
});
export type ScientLatexBuildRequest = typeof ScientLatexBuildRequest.Type;

export const ScientLatexArtworkRequest = Schema.Struct({
  authorization: Schema.Literal("execute-host-tex"),
  workspaceRoot: PathString,
  relativePath: PathString,
  preamble: Schema.String.check(Schema.isMaxLength(200_000)),
  source: Schema.String.check(Schema.isMaxLength(100_000)),
  widthInches: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 30 })),
  algorithmNumber: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100_000 })),
  ),
  rasterPixelRatio: Schema.optional(
    Schema.Number.check(Schema.isBetween({ minimum: 2, maximum: 3 })),
  ),
});
export type ScientLatexArtworkRequest = typeof ScientLatexArtworkRequest.Type;

export const ScientLatexArtworkResult = Schema.Union([
  Schema.TaggedStruct("ready", {
    pdfBase64: Schema.String.check(Schema.isMaxLength(8_000_000)),
    raster: Schema.optional(
      Schema.Struct({
        pngBase64: Schema.String.check(Schema.isMaxLength(8_000_000)),
        widthPoints: Schema.Number.check(Schema.isGreaterThan(0)),
        heightPoints: Schema.Number.check(Schema.isGreaterThan(0)),
      }),
    ),
  }),
  Schema.TaggedStruct("unavailable", { message: Schema.String }),
]);
export type ScientLatexArtworkResult = typeof ScientLatexArtworkResult.Type;

export const ScientLatexStatusRequest = Schema.Struct({
  workspaceRoot: PathString,
  relativePath: PathString,
});
export type ScientLatexStatusRequest = typeof ScientLatexStatusRequest.Type;

export const ScientLatexCancelRequest = Schema.Struct({
  workspaceRoot: PathString,
  relativePath: PathString,
});
export type ScientLatexCancelRequest = typeof ScientLatexCancelRequest.Type;

const PositiveLine = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const NonNegativeColumn = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const SyncCoordinate = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const ScientLatexSyncRevision = {
  workspaceRoot: PathString,
  rootRelativePath: PathString,
  artifactId: ArtifactId,
  revisionId: ArtifactRevisionId,
} as const;

export const ScientLatexForwardSyncRequest = Schema.Struct({
  ...ScientLatexSyncRevision,
  sourceRelativePath: PathString,
  /** Exact editor byte identity; coordinates are never applied to another saved revision. */
  sourceRevision: Schema.NonEmptyString,
  line: PositiveLine,
  column: Schema.optional(NonNegativeColumn),
  pageHint: Schema.optional(PositiveLine),
});
export type ScientLatexForwardSyncRequest = typeof ScientLatexForwardSyncRequest.Type;

export const ScientLatexInverseSyncRequest = Schema.Struct({
  ...ScientLatexSyncRevision,
  page: PositiveLine,
  x: SyncCoordinate,
  y: SyncCoordinate,
});
export type ScientLatexInverseSyncRequest = typeof ScientLatexInverseSyncRequest.Type;

export const ScientLatexSyncUnavailableReason = Schema.Literals([
  "revision-unavailable",
  "index-missing",
  "index-invalid",
  "source-stale",
  "navigator-unavailable",
  "navigator-failed",
  "query-timed-out",
  "position-unmapped",
  "invalid-source",
]);
export type ScientLatexSyncUnavailableReason = typeof ScientLatexSyncUnavailableReason.Type;

export const ScientLatexSyncUnavailable = Schema.TaggedStruct("unavailable", {
  reason: ScientLatexSyncUnavailableReason,
  message: Schema.String,
});
export type ScientLatexSyncUnavailable = typeof ScientLatexSyncUnavailable.Type;

export const ScientLatexForwardSyncResult = Schema.Union([
  Schema.TaggedStruct("found", {
    page: PositiveLine,
    x: SyncCoordinate,
    y: SyncCoordinate,
  }),
  ScientLatexSyncUnavailable,
]);
export type ScientLatexForwardSyncResult = typeof ScientLatexForwardSyncResult.Type;

export const ScientLatexInverseSyncResult = Schema.Union([
  Schema.TaggedStruct("found", {
    relativePath: PathString,
    sourceRevision: Schema.NonEmptyString,
    line: PositiveLine,
    column: Schema.NullOr(NonNegativeColumn),
  }),
  ScientLatexSyncUnavailable,
]);
export type ScientLatexInverseSyncResult = typeof ScientLatexInverseSyncResult.Type;

/** Where each page of one compiled PDF begins in one source file of that build. */
export const ScientLatexPageAnchorsRequest = Schema.Struct(ScientLatexSyncRevision);
export type ScientLatexPageAnchorsRequest = typeof ScientLatexPageAnchorsRequest.Type;

export const ScientLatexPageAnchorsResult = Schema.Union([
  Schema.TaggedStruct("found", {
    pageCount: PositiveLine,
    /** Where each page's first typeset material comes from, in a workspace source of this build. */
    anchors: Schema.Array(
      Schema.Struct({
        page: PositiveLine,
        relativePath: PathString,
        line: PositiveLine,
        column: Schema.NullOr(NonNegativeColumn),
      }),
    ),
    /**
     * Every workspace source the build compiled, with the revision it
     * compiled. An editor applies the anchors only while each of its files
     * holds exactly that revision.
     */
    sourceRevisions: Schema.Record(PathString, Schema.NonEmptyString),
  }),
  ScientLatexSyncUnavailable,
]);
export type ScientLatexPageAnchorsResult = typeof ScientLatexPageAnchorsResult.Type;

/** The current revision of a generated document, by its logical key. */
export const ScientCurrentDocumentRequest = Schema.Struct({
  logicalDocumentKey: LogicalDocumentKey,
});
export type ScientCurrentDocumentRequest = typeof ScientCurrentDocumentRequest.Type;

/** Null when this environment has no such document (never produced, or another authority's). */
export const ScientCurrentDocumentResult = Schema.Struct({
  descriptor: Schema.NullOr(PdfSourceDescriptor),
});
export type ScientCurrentDocumentResult = typeof ScientCurrentDocumentResult.Type;

export const ScientLatexToolchainRequest = Schema.Struct({
  refresh: Schema.Boolean,
});
export type ScientLatexToolchainRequest = typeof ScientLatexToolchainRequest.Type;
