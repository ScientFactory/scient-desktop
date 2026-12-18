import { AnalysisRunSummary } from "@scientfactory/analysis";
import {
  ComputeCapability,
  ComputeExecutionId,
  ComputeExecutionRecord,
  ComputeExecutionActor,
  ComputeExecutionSource,
  computeOutputByteLength,
  ComputeLanguageId,
  classifyMatlabSource,
  ComputeManagedRuntimeAction,
  ComputeManagedRuntimeStatus,
  ComputeManagedToolkitChange,
  ComputeOperationError,
  ComputeOutput,
  ComputeProjectId,
  projectComputeOutputs,
  sameComputeRepresentationBundle,
  ComputeRuntimeProfile,
  ComputeRuntimeInstallation,
  ComputeRuntimeVerification,
  ComputeSessionGeneration,
  ComputeSessionId,
  ComputeSessionOwner,
  ComputeSessionRecord,
  ComputeNotebookBatchSummary,
  computeNotebookBatchActivity,
  computeNotebookCellNotRun,
  ComputeSessionStreamEvent,
  ComputeTransportKind,
  ComputeToolkitAssessment,
  ComputeToolkitDescriptor,
  ComputeToolkitId,
  ComputeVariableSnapshot,
  type ComputeProjectedOutput,
  type MatlabSourceCapability,
  ComputeExecutionOutputs,
  INITIAL_COMPUTE_SESSION_GENERATION,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  TERMINAL_COMPUTE_SESSION_STATUSES,
} from "@scientfactory/compute";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ComputeResultParameterValues, ComputeResultsRerunInput } from "./scientComputeResults.ts";

export {
  computeNotebookBatchActivity,
  computeNotebookCellNotRun,
  ComputeExecutionActor,
  ComputeManagedToolkitChange,
  ComputeSessionOwner,
  ComputeToolkitId,
};

const ComputeCwd = Schema.String.check(Schema.isMaxLength(4096));
const ComputeExecutable = Schema.String.check(Schema.isMaxLength(4096));
const ComputeCode = Schema.String.check(Schema.isMaxLength(1024 * 1024));
const ComputeHistoryLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }));

/** What a language needs on this computer before Scient can run it. */
export const ComputeLanguageSetup = Schema.Struct({
  needs: Schema.String.check(Schema.isMaxLength(256)),
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
});
export type ComputeLanguageSetup = typeof ComputeLanguageSetup.Type;

export const ComputeLanguageDescriptor = Schema.Struct({
  languageId: ComputeLanguageId,
  displayName: Schema.String.check(Schema.isMaxLength(128)),
  sourceExtensions: Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(
    Schema.isMaxLength(32),
  ),
  capabilities: Schema.Array(ComputeCapability).check(Schema.isMaxLength(32)),
  setup: Schema.optionalKey(ComputeLanguageSetup),
});
export type ComputeLanguageDescriptor = typeof ComputeLanguageDescriptor.Type;

export const ComputeRuntimeCandidate = Schema.Struct({
  profile: ComputeRuntimeProfile,
  verification: ComputeRuntimeVerification,
  toolkits: Schema.Array(ComputeToolkitAssessment)
    .check(Schema.isMaxLength(64))
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type ComputeRuntimeCandidate = typeof ComputeRuntimeCandidate.Type;

export const ComputeLanguageRuntimeInspection = Schema.Struct({
  descriptor: ComputeLanguageDescriptor,
  /** Always true: a language that is found works. Older clients require the key. */
  enabled: Schema.optionalKey(Schema.Boolean),
  configuredExecutable: Schema.NullOr(ComputeExecutable),
  managedRuntime: Schema.NullOr(ComputeManagedRuntimeStatus).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  toolkits: Schema.Array(ComputeToolkitDescriptor)
    .check(Schema.isMaxLength(64))
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  runtimes: Schema.Array(ComputeRuntimeCandidate).check(Schema.isMaxLength(64)),
  /**
   * What new sessions use. Automatic picks the best ready runtime; an explicit choice or the
   * project's environment is used or blocks with its problem. Absent from older servers.
   */
  selection: Schema.optional(
    Schema.Struct({
      mode: Schema.Literals(["automatic", "explicit", "project"]),
      executable: Schema.NullOr(ComputeExecutable),
      problem: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096))),
    }),
  ),
  /** The check itself failed; this says nothing about what is installed. */
  failure: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096)))),
});
export type ComputeLanguageRuntimeInspection = typeof ComputeLanguageRuntimeInspection.Type;

export const ComputeRuntimeInspection = Schema.Struct({
  contractVersion: Schema.Literal(1),
  scope: Schema.Literals(["environment", "project"]),
  languages: Schema.Array(ComputeLanguageRuntimeInspection).check(Schema.isMaxLength(32)),
});
export type ComputeRuntimeInspection = typeof ComputeRuntimeInspection.Type;

/** Something on this computer that belongs to a language, whether or not Scient can run it. */
export const ComputeFoundTool = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(128)),
  executable: ComputeExecutable,
  version: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  origin: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  /** Why a location someone added cannot be used. */
  problem: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export type ComputeFoundTool = typeof ComputeFoundTool.Type;

/** Cheap Settings data, deliberately separate from runnable candidates. */
export const ComputeLanguageRuntimeInventory = Schema.Struct({
  descriptor: ComputeLanguageDescriptor,
  /** Always true: a language that is found works. Older clients require the key. */
  enabled: Schema.optionalKey(Schema.Boolean),
  configuredExecutable: Schema.NullOr(ComputeExecutable),
  managedRuntime: Schema.NullOr(ComputeManagedRuntimeStatus),
  toolkits: Schema.Array(ComputeToolkitDescriptor).check(Schema.isMaxLength(64)),
  installations: Schema.Array(ComputeRuntimeInstallation).check(Schema.isMaxLength(64)),
  /** The language's own tools. Runtimes Scient runs are in `installations`. */
  tools: Schema.optional(Schema.Array(ComputeFoundTool).check(Schema.isMaxLength(32))),
  failureMessage: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096))),
});
export type ComputeLanguageRuntimeInventory = typeof ComputeLanguageRuntimeInventory.Type;

export const ComputeRuntimeInventoryInput = Schema.Struct({
  /** Look again now, instead of answering from the last few minutes. */
  refresh: Schema.optional(Schema.Boolean),
});
export type ComputeRuntimeInventoryInput = typeof ComputeRuntimeInventoryInput.Type;

export const ComputeRuntimeInventory = Schema.Struct({
  languages: Schema.Array(ComputeLanguageRuntimeInventory).check(Schema.isMaxLength(256)),
  /** Some places could not be read in time, so an empty row may only mean not checked yet. */
  incomplete: Schema.optional(Schema.Boolean),
  /** This machine's selection key; choices are saved under it. Absent from older servers. */
  hostKey: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});
export type ComputeRuntimeInventory = typeof ComputeRuntimeInventory.Type;

export class ComputeGatewayError extends Schema.TaggedError<ComputeGatewayError>()(
  "ComputeGatewayError",
  {
    operation: Schema.Literals([
      "inspect",
      "verify",
      "manage",
      "start",
      "list",
      "get",
      "submit",
      "cancel",
      "interrupt",
      "restart",
      "stop",
      "outputs",
      "variables",
      "table",
      "subscribe",
      "save",
    ]),
    reason: Schema.Literals([
      "project-not-initialized",
      "language-unavailable",
      "runtime-not-found",
      "source-invalid",
      "settings-failed",
      "operation-failed",
    ]),
    message: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** Runs that quitting would stop, running or waiting, in every project. */
export const ComputeActiveWork = Schema.Struct({ count: Schema.Int });
export type ComputeActiveWork = typeof ComputeActiveWork.Type;
/** The desktop reads this computer's count when the person quits, with no window to report it. */
export const COMPUTE_ACTIVE_WORK_PATH = "/api/scient/compute/active-work";

export const ComputeInspectRuntimesInput = Schema.Struct({
  cwd: Schema.NullOr(ComputeCwd),
  refresh: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Only these languages, so opening one file never waits on another language's runtimes. */
  languageIds: Schema.optional(Schema.Array(ComputeLanguageId).check(Schema.isMaxLength(32))),
});
export type ComputeInspectRuntimesInput = typeof ComputeInspectRuntimesInput.Type;

export const ComputeVerifyRuntimeInput = Schema.Struct({
  cwd: Schema.NullOr(ComputeCwd),
  languageId: ComputeLanguageId,
  executable: ComputeExecutable,
});
export type ComputeVerifyRuntimeInput = typeof ComputeVerifyRuntimeInput.Type;

export const ComputeManagedRuntimeInput = Schema.Struct({
  languageId: ComputeLanguageId,
  action: ComputeManagedRuntimeAction,
  /** Omitted by older clients and actions that do not provision a generation. */
  toolkitIds: Schema.optional(Schema.Array(ComputeToolkitId).check(Schema.isMaxLength(64))),
  toolkitChange: Schema.optional(ComputeManagedToolkitChange),
  /** First installation only: preserve an existing runtime or activate the managed one. */
  selectionAfterInstall: Schema.optional(Schema.Literals(["managed", "existing"])),
});
export type ComputeManagedRuntimeInput = typeof ComputeManagedRuntimeInput.Type;

export const ComputeManagedRuntimeStatusInput = Schema.Struct({
  languageId: ComputeLanguageId,
});
export type ComputeManagedRuntimeStatusInput = typeof ComputeManagedRuntimeStatusInput.Type;

/** A package name as an index lists it: no versions, extras, URLs or options. */
const PythonDistributionName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/u),
);

/**
 * Where an added package goes. `scient` (the default) adds it in Scient's own folder for the
 * session's Python and never changes that Python. `environment` installs it into the project's own
 * virtual environment through uv and records it in the project's manifest; it is refused for any
 * other Python. `auto` chooses `environment` for a project's own virtual environment, else `scient`.
 */
export const ComputePythonPackageDestination = Schema.Literals(["auto", "environment", "scient"]);
export type ComputePythonPackageDestination = typeof ComputePythonPackageDestination.Type;

/** Adds a package for the Python a session runs; the session's next run finds it. */
export const ComputeAddPythonLibraryInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  distribution: PythonDistributionName,
  into: Schema.optional(ComputePythonPackageDestination),
});
export type ComputeAddPythonLibraryInput = typeof ComputeAddPythonLibraryInput.Type;

/** What an add did: where the package went, what changed, and what records it. */
export const ComputePythonPackageAddition = Schema.Struct({
  package: Schema.String,
  /** The interpreter the package was added for, and its version. */
  python: Schema.String,
  pythonVersion: Schema.String,
  into: Schema.Literals(["environment", "scient"]),
  /** `name==version` for each package newly importable. */
  installed: Schema.Array(Schema.String),
  /** Versions an install replaced; a kernel that imported them keeps the old ones until restart. */
  changed: Schema.Array(Schema.String),
  /** The project files that now declare the package, or null when nothing in the project does. */
  recorded: Schema.NullOr(Schema.String),
  note: Schema.String,
});
export type ComputePythonPackageAddition = typeof ComputePythonPackageAddition.Type;

export const ComputeStartProjectSessionInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  languageId: ComputeLanguageId,
  executable: Schema.NullOr(ComputeExecutable),
  owner: Schema.optional(ComputeSessionOwner),
  runOnce: Schema.optional(
    Schema.Struct({
      executionId: ComputeExecutionId,
      code: ComputeCode,
      source: ComputeExecutionSource,
      actor: Schema.optional(ComputeExecutionActor),
      parameters: Schema.optional(ComputeResultParameterValues),
      inputs: ComputeResultsRerunInput.fields.inputs,
    }),
  ),
});
export type ComputeStartProjectSessionInput = typeof ComputeStartProjectSessionInput.Type;

const ComputeCellText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));

/** A notebook's cells, queued together so a failure stops every later cell. */
export const ComputeSubmitProjectCellsInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  expectedGeneration: ComputeSessionGeneration,
  path: ComputeCellText,
  runAll: Schema.optional(Schema.Boolean),
  actor: Schema.optional(ComputeExecutionActor),
  cells: Schema.Array(
    Schema.Struct({ cellId: ComputeCellText, executionId: ComputeExecutionId, code: ComputeCode }),
  ).check(Schema.isMaxLength(512)),
});
export type ComputeSubmitProjectCellsInput = typeof ComputeSubmitProjectCellsInput.Type;

export const ComputeProjectInput = Schema.Struct({ cwd: ComputeCwd });
export type ComputeProjectInput = typeof ComputeProjectInput.Type;

export const ComputeProjectSessionInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
});
export type ComputeProjectSessionInput = typeof ComputeProjectSessionInput.Type;

export const ComputeProjectSessionCommandInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  expectedGeneration: ComputeSessionGeneration,
});
export type ComputeProjectSessionCommandInput = typeof ComputeProjectSessionCommandInput.Type;

export const ComputeStopProjectSessionInput = Schema.Struct({
  ...ComputeProjectSessionCommandInput.fields,
  onlyIfIdle: Schema.optional(Schema.Boolean),
});
export type ComputeStopProjectSessionInput = typeof ComputeStopProjectSessionInput.Type;

export const ComputeSubmitProjectExecutionInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  executionId: ComputeExecutionId,
  expectedGeneration: ComputeSessionGeneration,
  code: ComputeCode,
  source: ComputeExecutionSource,
  actor: Schema.optional(ComputeExecutionActor),
});
export type ComputeSubmitProjectExecutionInput = typeof ComputeSubmitProjectExecutionInput.Type;

export const ComputeProjectExecutionCommandInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  executionId: ComputeExecutionId,
  expectedGeneration: ComputeSessionGeneration,
});
export type ComputeProjectExecutionCommandInput = typeof ComputeProjectExecutionCommandInput.Type;

export const ComputeListProjectExecutionsInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  limit: ComputeHistoryLimit.pipe(Schema.withDecodingDefault(Effect.succeed(100))),
});
export type ComputeListProjectExecutionsInput = typeof ComputeListProjectExecutionsInput.Type;

const ComputeRunHistoryCursor = Schema.Struct({
  submittedAt: Schema.String,
  executionId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
});

export const ComputeRunHistoryInput = Schema.Struct({
  cwd: ComputeCwd,
  limit: ComputeHistoryLimit,
  path: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(4096))),
  filter: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  before: Schema.optional(ComputeRunHistoryCursor),
  notebookBatchId: Schema.optional(ComputeExecutionId),
  sessionId: Schema.optional(ComputeSessionId),
  executionId: Schema.optional(ComputeExecutionId),
});
export type ComputeRunHistoryInput = typeof ComputeRunHistoryInput.Type;

export const ComputeRunHistoryResult = Schema.Struct({
  fileRuns: Schema.Array(AnalysisRunSummary),
  runs: Schema.Array(
    Schema.Struct({
      session: ComputeSessionRecord,
      execution: ComputeExecutionRecord,
      notebookBatch: Schema.optional(
        Schema.Struct({
          ...ComputeNotebookBatchSummary.fields,
          currentCell: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
          active: Schema.optional(ComputeExecutionRecord),
        }),
      ),
    }),
  ),
  next: Schema.NullOr(ComputeRunHistoryCursor),
});

export type ComputeRunHistoryResult = typeof ComputeRunHistoryResult.Type;

export const ComputeListProjectOutputsInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  executionId: Schema.NullOr(ComputeExecutionId),
});
export type ComputeListProjectOutputsInput = typeof ComputeListProjectOutputsInput.Type;

/** Copies a stored figure or resource into the project; an existing file is never replaced. */
export const ComputeSaveProjectOutputInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  executionId: Schema.NullOr(ComputeExecutionId),
  contentHash: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  kind: Schema.Literals(["image", "resource"]),
  relativePath: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1024)),
});
export type ComputeSaveProjectOutputInput = typeof ComputeSaveProjectOutputInput.Type;

export const ComputeSaveProjectOutputResult = Schema.Struct({ relativePath: Schema.String });
export type ComputeSaveProjectOutputResult = typeof ComputeSaveProjectOutputResult.Type;

export const ComputeSaveConsoleNotebookInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
});
export type ComputeSaveConsoleNotebookInput = typeof ComputeSaveConsoleNotebookInput.Type;

export const ComputeSaveConsoleNotebookResult = Schema.Struct({ relativePath: Schema.String });
export type ComputeSaveConsoleNotebookResult = typeof ComputeSaveConsoleNotebookResult.Type;

/** A finished run as nbformat 4 outputs, figures inlined, for notebook files. */
export const ComputeNotebookOutputsInput = Schema.Struct({
  cwd: ComputeCwd,
  sessionId: ComputeSessionId,
  executionId: ComputeExecutionId,
});
export type ComputeNotebookOutputsInput = typeof ComputeNotebookOutputsInput.Type;

export const ComputeNotebookOutputsResult = Schema.Struct({
  outputs: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  executionCount: Schema.NullOr(Schema.Int),
  /** Part of this run's output was not kept, so `outputs` may be missing what it printed. */
  truncated: Schema.Boolean,
  /** Some of what the run showed could not be read back; this copy must not replace a cell's. */
  incomplete: Schema.optional(Schema.Boolean),
});
export type ComputeNotebookOutputsResult = typeof ComputeNotebookOutputsResult.Type;

export const ComputeListProjectSessionsResult = Schema.Array(ComputeSessionRecord);
export const ComputeGetProjectSessionResult = Schema.NullOr(ComputeSessionRecord);
export const ComputeListProjectExecutionsResult = Schema.Array(ComputeExecutionRecord);

export {
  classifyMatlabSource,
  computeOutputByteLength,
  ComputeExecutionId,
  ComputeExecutionRecord,
  ComputeExecutionOutputs,
  ComputeLanguageId,
  ComputeManagedRuntimeAction,
  ComputeManagedRuntimeStatus,
  ComputeOperationError,
  ComputeOutput,
  ComputeProjectId,
  projectComputeOutputs,
  sameComputeRepresentationBundle,
  ComputeRuntimeVerification,
  ComputeSessionGeneration,
  ComputeSessionId,
  ComputeSessionRecord,
  ComputeSessionStreamEvent,
  ComputeTransportKind,
  ComputeToolkitAssessment,
  ComputeToolkitDescriptor,
  ComputeVariableSnapshot,
  type ComputeProjectedOutput,
  type MatlabSourceCapability,
  INITIAL_COMPUTE_SESSION_GENERATION,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  TERMINAL_COMPUTE_SESSION_STATUSES,
};
