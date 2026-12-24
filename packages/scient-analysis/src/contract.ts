import {
  ExecutionOutputChunk,
  ExecutionReceipt,
  ExecutionReceiptSummary,
  ExecutionRunId,
  type ExecutionProcessOutput,
} from "@scientfactory/execution";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
export { ExecutionRunId as AnalysisRunId };

const Identifier = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const PathString = Schema.NonEmptyString.check(Schema.isMaxLength(32 * 1024));

const ANALYSIS_CONTRACT_VERSION = 1 as const;

export const AnalysisRuntimeId = Identifier.pipe(Schema.brand("AnalysisRuntimeId"));
export type AnalysisRuntimeId = typeof AnalysisRuntimeId.Type;

export const AnalysisRuntimeKind = Schema.NonEmptyString.check(Schema.isMaxLength(64));
export type AnalysisRuntimeKind = typeof AnalysisRuntimeKind.Type;

export const AnalysisRuntimeCapability = Schema.Literals([
  "run-file",
  "stream-output",
  "cancel-process-tree",
  "capture-artifacts",
]);
export type AnalysisRuntimeCapability = typeof AnalysisRuntimeCapability.Type;

export const AnalysisRuntimeAvailability = Schema.Literals([
  "available",
  "missing",
  "invalid",
  "unchecked",
]);
export type AnalysisRuntimeAvailability = typeof AnalysisRuntimeAvailability.Type;

export const AnalysisRuntimeSource = Schema.Literals([
  "custom",
  "path",
  "conventional-install",
  "unconfigured",
]);
export type AnalysisRuntimeSource = typeof AnalysisRuntimeSource.Type;

export const AnalysisRuntimeProfile = Schema.Struct({
  id: AnalysisRuntimeId,
  kind: AnalysisRuntimeKind,
  label: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  availability: AnalysisRuntimeAvailability,
  source: AnalysisRuntimeSource,
  executablePath: Schema.NullOr(PathString),
  version: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))),
  capabilities: Schema.Array(AnalysisRuntimeCapability),
  inspectedAt: Schema.String,
  verification: Schema.NullOr(
    Schema.Struct({
      status: Schema.Literals([
        "ready",
        "needs-sign-in",
        "license-unavailable",
        "missing-dependency",
        "startup-failed",
        "timed-out",
        "unknown",
      ]),
      verifiedAt: Schema.String,
      durationMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      executableIdentity: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
      release: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
      version: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
      architecture: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
      installationRoot: Schema.NullOr(PathString),
      javaAvailable: Schema.NullOr(Schema.Boolean),
      javaVersion: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024))),
      toolboxes: Schema.Array(
        Schema.Struct({
          name: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
          version: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
        }),
      ),
      detail: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** Other installs of this language, which one run can use instead. */
  alternatives: Schema.optional(
    Schema.Array(
      Schema.Struct({
        executablePath: PathString,
        label: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        version: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
      }),
    ),
  ),
});
export type AnalysisRuntimeProfile = typeof AnalysisRuntimeProfile.Type;

export type AnalysisRuntimeVerification = NonNullable<AnalysisRuntimeProfile["verification"]>;

export const AnalysisRuntimeInspection = Schema.Struct({
  contractVersion: Schema.Literal(ANALYSIS_CONTRACT_VERSION),
  runtimes: Schema.Array(AnalysisRuntimeProfile),
});
export type AnalysisRuntimeInspection = typeof AnalysisRuntimeInspection.Type;

export const AnalysisSourceRevision = Schema.NonEmptyString.check(Schema.isMaxLength(256)).pipe(
  Schema.brand("AnalysisSourceRevision"),
);
export type AnalysisSourceRevision = typeof AnalysisSourceRevision.Type;

export const AnalysisRunSource = Schema.Struct({
  cwd: PathString,
  relativePath: PathString,
  revision: AnalysisSourceRevision,
});
export type AnalysisRunSource = typeof AnalysisRunSource.Type;

export const AnalysisRunAction = Schema.Literals([
  "run-file",
  "run-selection",
  "run-cell",
  "run-task",
]);
export type AnalysisRunAction = typeof AnalysisRunAction.Type;

export const AnalysisRunPhase = Schema.Literals([
  "verifying-source",
  "waiting",
  "launching",
  "running",
  "capturing",
  "publishing",
  "finished",
]);
export type AnalysisRunPhase = typeof AnalysisRunPhase.Type;

export const AnalysisDiagnosticFrame = Schema.Struct({
  relativePath: Schema.NullOr(PathString),
  functionName: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  line: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  column: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});
export type AnalysisDiagnosticFrame = typeof AnalysisDiagnosticFrame.Type;

export const AnalysisRelatedDiagnostic = Schema.Struct({
  code: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  message: Schema.NonEmptyString.check(Schema.isMaxLength(16 * 1024)),
  frames: Schema.Array(AnalysisDiagnosticFrame),
});
export type AnalysisRelatedDiagnostic = typeof AnalysisRelatedDiagnostic.Type;

export const AnalysisDiagnostic = Schema.Struct({
  diagnosticId: Identifier,
  severity: Schema.Literals(["error", "warning", "information", "info"]),
  source: Schema.Literals(["runtime", "code-analysis", "test", "environment"]),
  code: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  message: Schema.NonEmptyString.check(Schema.isMaxLength(16 * 1024)),
  relativePath: Schema.NullOr(PathString),
  line: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  column: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  frames: Schema.Array(AnalysisDiagnosticFrame),
  related: Schema.Array(AnalysisRelatedDiagnostic).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});
export type AnalysisDiagnostic = typeof AnalysisDiagnostic.Type;

export const AnalysisArtifactId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
).pipe(Schema.brand("AnalysisArtifactId"));
export type AnalysisArtifactId = typeof AnalysisArtifactId.Type;

export const AnalysisArtifactRepresentationId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
).pipe(Schema.brand("AnalysisArtifactRepresentationId"));
export type AnalysisArtifactRepresentationId = typeof AnalysisArtifactRepresentationId.Type;

export const AnalysisArtifactFileName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(255),
  Schema.isPattern(/^[^/\\\x00]+$/u),
).pipe(Schema.brand("AnalysisArtifactFileName"));
export type AnalysisArtifactFileName = typeof AnalysisArtifactFileName.Type;

export const AnalysisArtifactContentHash = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
).pipe(Schema.brand("AnalysisArtifactContentHash"));
export type AnalysisArtifactContentHash = typeof AnalysisArtifactContentHash.Type;

export const AnalysisArtifactMediaType = Schema.Literals([
  "image/png",
  "image/svg+xml",
  "text/html",
  "application/pdf",
  "application/vnd.mathworks.matlab.figure",
]);
export type AnalysisArtifactMediaType = typeof AnalysisArtifactMediaType.Type;

export const AnalysisArtifactPresentation = Schema.Literals(["static", "interactive", "native"]);
export type AnalysisArtifactPresentation = typeof AnalysisArtifactPresentation.Type;

export const AnalysisArtifactRepresentation = Schema.Struct({
  representationId: AnalysisArtifactRepresentationId,
  fileName: AnalysisArtifactFileName,
  mediaType: AnalysisArtifactMediaType,
  presentation: AnalysisArtifactPresentation,
  requiresNetworkForFullExperience: Schema.Boolean,
  contentHash: AnalysisArtifactContentHash,
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type AnalysisArtifactRepresentation = typeof AnalysisArtifactRepresentation.Type;

export const AnalysisArtifact = Schema.Struct({
  artifactId: AnalysisArtifactId,
  kind: Schema.Literal("figure"),
  label: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  createdAt: Schema.String,
  representations: Schema.Array(AnalysisArtifactRepresentation),
});
export type AnalysisArtifact = typeof AnalysisArtifact.Type;

/** How much of a run's project output capture could vouch for: closed codes, no file names. */
export const AnalysisCaptureCoverage = Schema.Struct({
  coverage: Schema.Literals(["complete", "partial", "unavailable"]),
  coverageReason: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  rejectedCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  rejectionReason: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
export type AnalysisCaptureCoverage = typeof AnalysisCaptureCoverage.Type;

export const AnalysisArtifactReceipt = Schema.Struct({
  status: Schema.Literals(["not-requested", "pending", "succeeded", "failed"]),
  failureMessage: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))),
  /** Absent on runs recorded before coverage was kept, and on adapters that do not report it. */
  coverage: Schema.optional(AnalysisCaptureCoverage),
});
export type AnalysisArtifactReceipt = typeof AnalysisArtifactReceipt.Type;

export const AnalysisArtifactResourceRef = Schema.Struct({
  projectId: Identifier,
  runId: ExecutionRunId,
  artifactId: AnalysisArtifactId,
  representationId: AnalysisArtifactRepresentationId,
});
export type AnalysisArtifactResourceRef = typeof AnalysisArtifactResourceRef.Type;

export const AnalysisRunStorage = Schema.Struct({
  status: Schema.Literals(["retained", "metadata-only"]),
  outputBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  artifactBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  removedAt: Schema.NullOr(Schema.String),
});
export type AnalysisRunStorage = typeof AnalysisRunStorage.Type;

const AGENT_THREAD_ID_LIMIT = 128;

const AnalysisRunBase = Schema.Struct({
  contractVersion: Schema.Literal(ANALYSIS_CONTRACT_VERSION),
  projectId: Identifier,
  action: AnalysisRunAction,
  agentThreadId: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(AGENT_THREAD_ID_LIMIT)),
  ),
  /**
   * Set instead of `agentThreadId` when the id is longer, as a delegated task's is. Older versions
   * refuse a long `agentThreadId`, and with it the project's whole history, but ignore this key.
   */
  longAgentThreadId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(4096))),
  parameters: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  inputs: Schema.optional(Schema.Array(PathString)),
  runtime: AnalysisRuntimeProfile,
  source: AnalysisRunSource,
  phase: AnalysisRunPhase.pipe(Schema.withDecodingDefaultKey(Effect.succeed("finished"))),
  queuePosition: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  diagnostics: Schema.Array(AnalysisDiagnostic).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  /** Files the run wrote in the project, relative to it. */
  writtenFiles: Schema.optional(Schema.Array(PathString)),
  artifacts: Schema.Array(AnalysisArtifact).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  artifactReceipt: AnalysisArtifactReceipt.pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({ status: "not-requested" as const, failureMessage: null }),
    ),
  ),
  localStorage: AnalysisRunStorage.pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({
        status: "retained" as const,
        outputBytes: 0,
        artifactBytes: 0,
        totalBytes: 0,
        removedAt: null,
      }),
    ),
  ),
});

export const AnalysisRunSummary = Schema.Struct({
  ...AnalysisRunBase.fields,
  receipt: ExecutionReceiptSummary,
});
export type AnalysisRunSummary = typeof AnalysisRunSummary.Type;

export const AnalysisRunSnapshot = Schema.Struct({
  ...AnalysisRunBase.fields,
  receipt: ExecutionReceipt,
});
export type AnalysisRunSnapshot = typeof AnalysisRunSnapshot.Type;

/** The record fields that name the agent thread which started a run. */
export const analysisAgentThread = (threadId: string) =>
  threadId.length > AGENT_THREAD_ID_LIMIT
    ? { longAgentThreadId: threadId }
    : { agentThreadId: threadId };

export const analysisRunAgentThread = (
  run: Pick<AnalysisRunSummary, "agentThreadId" | "longAgentThreadId">,
): string | undefined => run.longAgentThreadId ?? run.agentThreadId;

export const AnalysisInspectRuntimesInput = Schema.Struct({
  cwd: PathString,
  refresh: Schema.optional(Schema.Boolean),
});
export type AnalysisInspectRuntimesInput = typeof AnalysisInspectRuntimesInput.Type;

export const AnalysisStartRunInput = Schema.Struct({
  /** Caller-owned identity permits retries without starting another native process. */
  runId: Schema.optional(ExecutionRunId),
  cwd: PathString,
  relativePath: PathString,
  sourceRevision: AnalysisSourceRevision,
  runtimeId: AnalysisRuntimeId,
  /** One of the runtime's `alternatives`, for this run only. */
  executablePath: Schema.optional(PathString),
});
export type AnalysisStartRunInput = typeof AnalysisStartRunInput.Type;

export const AnalysisCancelRunInput = Schema.Struct({
  cwd: PathString,
  runId: ExecutionRunId,
  /** Tab close requires physical cleanup, not only cancellation acceptance. */
  waitForExit: Schema.optional(Schema.Boolean),
});
export type AnalysisCancelRunInput = typeof AnalysisCancelRunInput.Type;

export const AnalysisListRunsInput = Schema.Struct({
  cwd: PathString,
  relativePath: Schema.optional(PathString),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  cursor: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(2048))),
});
export type AnalysisListRunsInput = typeof AnalysisListRunsInput.Type;

export const AnalysisListRunsResult = Schema.Struct({
  runs: Schema.Array(AnalysisRunSummary),
  nextCursor: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(2048))),
  hasMore: Schema.Boolean,
});
export type AnalysisListRunsResult = typeof AnalysisListRunsResult.Type;

export const AnalysisGetRunInput = Schema.Struct({
  cwd: PathString,
  runId: ExecutionRunId,
});
export type AnalysisGetRunInput = typeof AnalysisGetRunInput.Type;

export const AnalysisStorageSummaryInput = Schema.Struct({
  cwd: PathString,
  relativePath: Schema.optional(PathString),
});
export type AnalysisStorageSummaryInput = typeof AnalysisStorageSummaryInput.Type;

export const AnalysisStorageSummary = Schema.Struct({
  retainedRunCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  metadataOnlyRunCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  outputBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  artifactBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type AnalysisStorageSummary = typeof AnalysisStorageSummary.Type;

export const AnalysisCleanupRunInput = Schema.Struct({
  cwd: PathString,
  runId: ExecutionRunId,
});
export type AnalysisCleanupRunInput = typeof AnalysisCleanupRunInput.Type;

export const AnalysisCleanupProjectInput = Schema.Struct({
  cwd: PathString,
  expectedRetainedBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type AnalysisCleanupProjectInput = typeof AnalysisCleanupProjectInput.Type;

export const AnalysisCleanupResult = Schema.Struct({
  cleanedRunCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  freedBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  storage: AnalysisStorageSummary,
});
export type AnalysisCleanupResult = typeof AnalysisCleanupResult.Type;

export const AnalysisPromoteRunInput = Schema.Struct({
  cwd: PathString,
  runId: ExecutionRunId,
});
export type AnalysisPromoteRunInput = typeof AnalysisPromoteRunInput.Type;

export const AnalysisPromoteRunResult = Schema.Struct({
  directoryRelativePath: PathString,
  readmeRelativePath: PathString,
  manifestRelativePath: PathString,
  artifactFileCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reused: Schema.Boolean,
});
export type AnalysisPromoteRunResult = typeof AnalysisPromoteRunResult.Type;

export const AnalysisSubscribeRunsInput = Schema.Struct({
  cwd: PathString,
  relativePath: Schema.optional(PathString),
});
export type AnalysisSubscribeRunsInput = typeof AnalysisSubscribeRunsInput.Type;

export const AnalysisRunStreamEvent = Schema.Union([
  Schema.TaggedStruct("run-snapshot", {
    eventSequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    run: AnalysisRunSnapshot,
  }),
  Schema.TaggedStruct("run-updated", {
    eventSequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    run: AnalysisRunSummary,
  }),
  Schema.TaggedStruct("run-output", {
    eventSequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    projectId: Identifier,
    runId: ExecutionRunId,
    source: AnalysisRunSource,
    chunks: Schema.Array(ExecutionOutputChunk),
    outputTruncated: Schema.Boolean,
    outputByteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
]);
export type AnalysisRunStreamEvent = typeof AnalysisRunStreamEvent.Type;

export function summarizeAnalysisRun(run: AnalysisRunSnapshot): AnalysisRunSummary {
  const { output: _output, ...receipt } = run.receipt;
  const verification = run.runtime.verification;
  return {
    ...run,
    runtime:
      verification === null
        ? run.runtime
        : {
            ...run.runtime,
            // The full toolbox inventory remains canonical in run.json and is
            // available through getRun/inspectRuntimes. Repeating it in every
            // paged row and stream update makes history payloads grow with the
            // local installation rather than with useful run metadata.
            verification: { ...verification, toolboxes: [] },
          },
    receipt,
  };
}

export class AnalysisOperationError extends Schema.TaggedError<AnalysisOperationError>()(
  "AnalysisOperationError",
  {
    operation: Schema.Literals([
      "inspect",
      "start",
      "cancel",
      "list",
      "get",
      "storage",
      "cleanup",
      "promote",
      "subscribe",
    ]),
    reason: Schema.Literals([
      "project-not-initialized",
      "invalid-source",
      "source-changed",
      "runtime-missing",
      "runtime-invalid",
      "run-not-found",
      "run-already-finished",
      "run-already-active",
      "runtime-queue-full",
      "invalid-cursor",
      "run-data-unavailable",
      "destination-exists",
      "persistence-failed",
      "process-failed",
      "operation-failed",
    ]),
    message: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface AnalysisRunContext {
  readonly runId: ExecutionRunId;
  readonly projectId: string;
  readonly runtime: AnalysisRuntimeProfile;
  readonly source: AnalysisRunSource;
  readonly absoluteSourcePath: string;
  readonly artifactStagingDirectory: string;
}

export interface AnalysisArtifactRepresentationCandidate {
  readonly representationId: AnalysisArtifactRepresentationId;
  readonly fileName: AnalysisArtifactFileName;
  readonly mediaType: AnalysisArtifactMediaType;
  readonly presentation: AnalysisArtifactPresentation;
  readonly requiresNetworkForFullExperience: boolean;
}

export interface AnalysisArtifactCandidate {
  readonly artifactId: AnalysisArtifactId;
  readonly kind: "figure";
  readonly label: string;
  readonly representations: ReadonlyArray<AnalysisArtifactRepresentationCandidate>;
}

export interface AnalysisArtifactCollection {
  readonly candidates: ReadonlyArray<AnalysisArtifactCandidate>;
  /** Files the run wrote in the project, relative to it. */
  readonly writtenFiles?: ReadonlyArray<string>;
  /** A producer warning that does not invalidate representations published successfully. */
  readonly failureMessage: string | null;
  readonly coverage?: AnalysisCaptureCoverage;
}

export interface AnalysisRunOutcome {
  /** What the tool wrote to files instead of printing, shown after what it printed. */
  readonly output: ReadonlyArray<ExecutionProcessOutput>;
  /** Null when the run did what was asked, whatever its exit code; otherwise why not. */
  readonly failureMessage: string | null;
  readonly diagnostics: ReadonlyArray<AnalysisDiagnostic>;
  /** Files the run wrote in the project, relative to it. */
  readonly writtenFiles: ReadonlyArray<string>;
}

export interface AnalysisRuntimeAdapter {
  readonly id: AnalysisRuntimeId;
  readonly kind: AnalysisRuntimeKind;
  readonly fileExtensions: ReadonlyArray<string>;
  /** Inspection answers from a shared scan, so a kept profile would only go stale. */
  readonly readsLiveScan?: boolean;
  readonly inspect: (input: {
    readonly customExecutablePath?: string;
    readonly inspectedAt: string;
    readonly platform: string;
    readonly environment: Readonly<Record<string, string | undefined>>;
  }) => Promise<AnalysisRuntimeProfile>;
  readonly validateSource?: (source: AnalysisRunSource) => string | null;
  readonly prepareRun?: (context: AnalysisRunContext) => Promise<void>;
  /** Releases what prepareRun held, whether or not the run reached collection. */
  readonly releaseRun?: (context: AnalysisRunContext) => Promise<void>;
  readonly prepare: (context: AnalysisRunContext) => {
    readonly executable: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly environment: Readonly<Record<string, string>>;
    /** Steps that must succeed first, such as a compile. Each one streams its output. */
    readonly before?: ReadonlyArray<{
      readonly executable: string;
      readonly args: ReadonlyArray<string>;
      readonly cwd: string;
      readonly environment: Readonly<Record<string, string>>;
      /** "on-failure": its output appears only if it fails, such as a build that worked. */
      readonly showOutput?: "on-failure";
    }>;
  };
  readonly collectArtifacts?: (context: AnalysisRunContext) => Promise<AnalysisArtifactCollection>;
  readonly collectDiagnostics?: (
    context: AnalysisRunContext,
  ) => Promise<ReadonlyArray<AnalysisDiagnostic>>;
  /** For a tool whose output is in files and whose exit code does not say how the run went. */
  readonly concludeRun?: (
    context: AnalysisRunContext,
    exitCode: number | null,
  ) => Promise<AnalysisRunOutcome>;
}
