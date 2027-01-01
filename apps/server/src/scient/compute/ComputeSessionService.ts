// oxlint-disable effecttsgo/node-builtin-import -- submitted code is hashed with host SHA-256.
import * as NodeCrypto from "node:crypto";

import {
  ComputeExecutionId,
  ComputeExecutionSource,
  ComputeOperationError,
  ComputeRequestId,
  ComputeSessionId,
  EMPTY_COMPUTE_QUEUE,
  EMPTY_COMPUTE_SESSION_STORAGE,
  INITIAL_COMPUTE_SESSION_GENERATION,
  REQUIRED_COMPUTE_CAPABILITIES,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  admitComputeExecution,
  classifyMatlabSource,
  cancelComputeExecution,
  MAXIMUM_PENDING_COMPUTE_EXECUTIONS,
  checkComputeSessionGeneration,
  computeOutputByteLength,
  computeQueueEntries,
  drainComputeQueue,
  finishComputeExecution,
  missingComputeCapabilities,
  nextComputeSessionGeneration,
  startNextComputeExecution,
  transitionComputeExecutionStatus,
  transitionComputeSessionStatus,
  type ComputeChannel,
  type ComputeExecuteSourceContext,
  type ComputeCapability,
  type ComputeDiagnostic,
  type ComputeDiagnosticContext,
  type ComputeExecutionCommandInput,
  type ComputeExecutionOutputs,
  type ComputeExecutionRecord,
  type ComputeExecutionRequestRecord,
  type ComputeExecutionResultRecord,
  type ComputeExecutionStatus,
  type ComputeNotebookBatchSummary,
  type ComputeGetSessionInput,
  type ComputeInterruptOutcome,
  type ComputeLanguageAdapter,
  type ComputeLanguageId,
  type ComputeManagedRuntimeAction,
  type ComputeManagedRuntimeStatus,
  type ComputeManagedToolkitChange,
  type ComputeToolkitId,
  type ComputeListExecutionsInput,
  type ComputeListOutputsInput,
  type ComputeListSessionsInput,
  type ComputeOutput,
  type ComputeOutputResourceRef,
  type ComputeProjectId,
  type ComputeQueueState,
  type ComputeRequester,
  type ComputeSessionCommandInput,
  type ComputeStopSessionInput,
  type ComputeSessionGeneration,
  type ComputeSessionJournalEntry,
  type ComputeSessionJournalEvent,
  type ComputeSessionRecord,
  type ComputeSessionStatus,
  type ComputeSessionStorage,
  type ComputeSessionStreamEvent,
  type ComputeStartSessionInput,
  type ComputeRuntimePackageEvidence,
  type ComputeSubmitExecutionInput,
  type ComputeSubscribeSessionsInput,
  type ComputeTransport,
  type ComputeTransportEvent,
  type ComputeToolkitAssessment,
  type ComputeToolkitDescriptor,
  type ComputeVariableSnapshot,
  type DataTablePage,
  type DataTableQuery,
  type ComputeRuntimeProfile,
  type ComputeRuntimeInstallation,
  type ComputeRuntimeVerification,
} from "@scientfactory/compute";
import {
  COMPUTE_ADDED_LOCATION,
  COMPUTE_LANGUAGE_CATALOG,
} from "@t3tools/contracts/scient/computeLanguages";
import type {
  ComputeFoundTool,
  ComputePythonPackageAddition,
  ComputePythonPackageDestination,
} from "@t3tools/contracts/scient-compute";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  RESULTS_FOLDER_VARIABLE,
  RESULTS_PARAMETERS_VARIABLE,
} from "@t3tools/shared/computeResults";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import {
  analyticsPackageName,
  analyticsRequirementName,
  missingPythonModule,
} from "@scientfactory/analytics";
import * as Option from "effect/Option";
import { makeOperationAnalytics } from "../../telemetry/OperationAnalytics.ts";
import {
  computeRunAttribution,
  COMPUTE_BRIDGE_LOSS_PREFIXES,
  failedExecutionFacts,
  packageInstallAttribution,
  type ComputeLossReason,
  type ComputeRunFailureFacts,
} from "../../telemetry/FailureAttribution.ts";
import { makeComputeOutputAnalytics } from "../../telemetry/ComputeOutputAnalytics.ts";
import {
  computeStartFailure,
  computeRuntimeProblem,
  markComputeFailure,
  markComputeStep,
  rememberFailedStart,
  type ComputeRuntimeProblem,
  type ComputeStartStep,
  type ComputeFailureMark,
  type ComputeStartFailure,
} from "../../telemetry/ComputeFailures.ts";
import {
  computeSessionKind,
  makeComputeSessionAnalytics,
  type ComputeSessionEndReason,
} from "../../telemetry/ComputeSessionAnalytics.ts";
import {
  markPackageInstallRuntime,
  packageInstallFacts,
} from "../../telemetry/PackageInstallAnalytics.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { beginResultAttempt, recordFailedResultAttempt } from "../results/resultAttempts.ts";
import { prepareResultRun, writeResultRunSetup } from "../results/resultRevisions.ts";
import { sanitizeHostEnvironment, validateProjectRoot } from "./ComputeEnvironmentPolicy.ts";
import {
  ComputeProjectOutputObserver,
  disabledLayer as disabledProjectOutputObserverLayer,
  type ComputeProjectOutputObservation,
  type ComputeProjectOutputWatch,
} from "./ComputeProjectOutputObserver.ts";
import * as LocalComputeStore from "./LocalComputeStore.ts";
import { makeComputeSessionNotifications } from "./ComputeSessionNotifications.ts";
import * as ComputeHostCapacity from "./ComputeHostCapacity.ts";
import {
  ComputeWorkspaceAdmission,
  type ComputeWorkspaceReceipt,
} from "./ComputeWorkspaceAdmission.ts";
import { withComputeWorkspaceReservation } from "./ComputeWorkspaceLifetime.ts";
import { makeRuntimeProbeCache } from "./RuntimeProbeCache.ts";
import { PYTHON_LIBRARIES_VARIABLE, privateKernelFolder } from "./KernelSpecs.ts";
import type { PythonLibraries } from "./PythonLibraries.ts";
import { chooseRuntime, orderByChoice, type RuntimeChoice } from "./RuntimeSelection.ts";
import { discoveryContext, pathModule } from "./RuntimeDiscovery.ts";
import { ToolDiscovery } from "./ToolDiscovery.ts";
import type {
  ResolvedComputeOutputImage,
  ResolvedComputeOutputResource,
} from "./LocalComputeStore.ts";

/**
 * Persist status, requests, and output before publication; queue position alone is transient.
 * Generations are namespaces: reject stale mutations instead of executing in a replacement. Never
 * replay after restart; mark in-flight work lost and queued work cancelled.
 */

/** How long after startup every project's leftover sessions are settled. */
const STARTUP_RECOVERY_DELAY = Duration.seconds(5);

/** How long the idle sweep waits between passes, however short the timeout is. */
const IDLE_SWEEP_MINIMUM_MS = 1_000;

const SERVER_RESTART_REASON = "The server restarted while this session was running.";
const TRANSPORT_CLOSED_REASON = "The runtime stopped without saying why.";
const TRANSPORT_FAILED_REASON = "The connection to the runtime failed.";
const ADMISSION_TIMEOUT_REASON =
  "Execution admission timed out; the runtime was closed to avoid uncertain execution.";
const PERSISTENCE_FAILED_REASON = "Unable to persist compute session state.";

/** Why a run was lost, read from Scient's own fixed reasons; anything else is `exited`. */
function computeLossReason(failureReason: string | null | undefined): ComputeLossReason {
  if (failureReason === SERVER_RESTART_REASON) return "server-restart";
  if (failureReason === TRANSPORT_FAILED_REASON) return "transport-failed";
  if (failureReason === ADMISSION_TIMEOUT_REASON) return "admission-timeout";
  if (failureReason === PERSISTENCE_FAILED_REASON) return "persistence-failed";
  const bridge = COMPUTE_BRIDGE_LOSS_PREFIXES.find(([prefix]) => failureReason?.startsWith(prefix));
  return bridge?.[1] ?? "exited";
}
/** A reservation's runtime before launch chooses one: a requested selector, not a real runtime. */
const UNRESOLVED_RUNTIME_LABEL = "Selecting runtime";
/** The runtime a session launched with, or null when its start never chose one. */
export const chosenRuntime = (
  record: Pick<ComputeSessionRecord, "runtime">,
): ComputeRuntimeProfile | null =>
  record.runtime == null || record.runtime.displayName === UNRESOLVED_RUNTIME_LABEL
    ? null
    : record.runtime;
/** Scient could not keep its own files for a run. */
const STORAGE_FAILURE = {
  failureOwner: "scient",
  failureCategory: "persistence-failed",
} as const;
/** Why a check refused a runtime, when its adapter gave no more exact reason. */
const READINESS_PROBLEMS: Readonly<
  Record<ComputeRuntimeVerification["readiness"], ComputeRuntimeProblem>
> = {
  ready: "unusable",
  unusable: "unusable",
  "missing-requirement": "missing-requirement",
  "unsupported-version": "unsupported-version",
};
/** Looking for runtimes failed, which says nothing about whether the computer has one. */
const SEARCH_FAILED: ComputeFailureMark = {
  step: "discovery",
  attribution: { failureOwner: "unknown", failureCategory: "runtime-missing" },
};
const RESTART_DETAIL = "The session was restarted before this ran.";
const STOP_DETAIL = "The session was stopped before this ran.";
const INTERRUPT_TIMEOUT_DETAIL = "The runtime did not answer an interrupt.";
const sameExecutionSource = Schema.toEquivalence(ComputeExecutionSource);
const sameRunOnce = (
  left: ComputeStartSessionInput["runOnce"],
  right: ComputeStartSessionInput["runOnce"],
): boolean =>
  left === undefined
    ? right === undefined
    : right !== undefined &&
      left.executionId === right.executionId &&
      left.code === right.code &&
      left.actor?.threadId === right.actor?.threadId &&
      left.publishResults === right.publishResults &&
      JSON.stringify(left.parameters) === JSON.stringify(right.parameters) &&
      JSON.stringify(left.inputs) === JSON.stringify(right.inputs) &&
      sameExecutionSource(left.source, right.source);

/** A language and the transport that can carry it, paired at wiring time. */
export interface ComputeRuntimeBinding {
  readonly adapter: ComputeLanguageAdapter;
  readonly transport: ComputeTransport;
  readonly descriptor?: ComputeRuntimeDescriptor;
  /** Languages whose kernels appeared after startup, including ones only a project has. */
  readonly lateBindings?: (
    projectRoot: string | null,
  ) => Effect.Effect<ReadonlyArray<ComputeRuntimeBinding>>;
  /** Libraries Scient adds to a Python on demand; Python only. */
  readonly libraries?: PythonLibraries;
  readonly toolkitSupport?:
    | {
        readonly descriptors: ReadonlyArray<ComputeToolkitDescriptor>;
        readonly assess: (
          verification: ComputeRuntimeVerification,
        ) => ReadonlyArray<ComputeToolkitAssessment>;
      }
    | undefined;
  readonly managedRuntime?:
    | {
        readonly isRemoving: () => boolean;
        /** Production bindings may enforce precise process-scoped environment ownership. */
        readonly tracksUsage?: boolean;
        /** Setup replaces files live sessions load from, so it waits for them like removal. */
        readonly rebuildsInPlace?: boolean;
        readonly status: () => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
        readonly manage: (
          action: ComputeManagedRuntimeAction,
          options?: ComputeManagedRuntimeProvisionOptions,
        ) => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
        readonly cancel: () => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
      }
    | undefined;
}

export interface ComputeManagedRuntimeProvisionOptions {
  readonly toolkitChange?: ComputeManagedToolkitChange;
  readonly toolkitIds?: ReadonlyArray<ComputeToolkitId>;
  readonly selectionAfterInstall?: "managed" | "existing";
}

/** Data-only adapter metadata safe to expose through the shared product UI. */
export interface ComputeRuntimeDescriptor {
  readonly languageId: ComputeLanguageId;
  readonly displayName: string;
  readonly sourceExtensions: ReadonlyArray<string>;
  readonly capabilities: ReadonlyArray<ComputeCapability>;
  readonly setup?: { readonly needs: string; readonly url?: string };
}

export interface ComputeRuntimeInspectionRequest {
  readonly projectRoot: string | null;
  readonly workingDirectory: string;
  readonly configuredExecutables: Readonly<Record<string, string | null>>;
  /** Languages whose configured executable was chosen for this project, not this machine. */
  readonly chosenForProject?: ReadonlySet<string>;
  /** "snapshot" reads fresh discovery files without clearing interpreter probes for other projects. */
  readonly refresh: boolean | "snapshot";
  /** Absent means every language. */
  readonly languageIds?: ReadonlySet<string>;
}

export interface ComputeRuntimeInspectionResult {
  readonly descriptor: ComputeRuntimeDescriptor;
  readonly managedRuntime?: ComputeManagedRuntimeStatus | null | undefined;
  readonly toolkits: ReadonlyArray<ComputeToolkitDescriptor>;
  /** The chosen or blocking runtime first, then the rest in discovery order. */
  readonly runtimes: ReadonlyArray<{
    readonly profile: ComputeRuntimeProfile;
    readonly verification: ComputeRuntimeVerification;
    readonly toolkits: ReadonlyArray<ComputeToolkitAssessment>;
  }>;
  readonly selection?: {
    readonly mode: RuntimeChoice["mode"];
    readonly executable: string | null;
    readonly problem: string | null;
  };
  readonly failure?: string | null;
}

export interface ComputeRuntimeInventoryResult {
  readonly descriptor: ComputeRuntimeDescriptor;
  readonly managedRuntime: ComputeManagedRuntimeStatus | null;
  readonly toolkits: ReadonlyArray<ComputeToolkitDescriptor>;
  readonly installations: ReadonlyArray<ComputeRuntimeInstallation>;
  readonly tools?: ReadonlyArray<ComputeFoundTool>;
  readonly failureMessage: string | null;
}

export interface ComputeRuntimeInventorySnapshot {
  readonly languages: ReadonlyArray<ComputeRuntimeInventoryResult>;
  readonly incomplete: boolean;
}

export interface ComputeRuntimeVerificationRequest {
  readonly languageId: ComputeLanguageId;
  readonly executable: string;
  readonly workingDirectory: string;
  readonly refresh: boolean;
}

/**
 * Default idle reclamation stays disabled because discarding a user's namespace requires server
 * policy. Keep execution/session output ceilings separate so runaway cells and accumulated session
 * output report distinct causes.
 */
export interface ComputeSessionServiceOptions {
  readonly maximumConcurrentStarts: number;
  readonly maximumPendingExecutions?: number;
  readonly maximumExecutionSources?: number;
  readonly idleTimeoutMs: number | null;
  readonly maximumExecutionOutputBytes: number;
  readonly maximumSessionOutputBytes: number;
}

export const DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS: ComputeSessionServiceOptions = {
  maximumConcurrentStarts: 2,
  idleTimeoutMs: null,
  maximumExecutionOutputBytes: 8 * 1024 * 1024,
  maximumSessionOutputBytes: 32 * 1024 * 1024,
};

/**
 * A safety minimum, not a timer: how long an agent's session must be unused before another agent
 * may take its slot on a full host. Without it two chats would keep closing each other's session.
 */
const AGENT_SESSION_IN_USE_MS = 10 * 60 * 1000;
const CLOSED_FOR_ROOM_REASON = "Closed to make room for another session.";

const DEFAULT_MAXIMUM_EXECUTION_SOURCES = 256;

type ExecutionSourceMap = NonNullable<ComputeDiagnosticContext["executionSources"]>;
type ExecutionSourceEntry =
  ExecutionSourceMap extends ReadonlyMap<string, infer Value> ? Value : never;

function recordExecutionSource(
  previous: ExecutionSourceMap,
  executionId: ComputeExecutionId,
  entry: ExecutionSourceEntry,
  limit = DEFAULT_MAXIMUM_EXECUTION_SOURCES,
): ExecutionSourceMap {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError(
      `maximumExecutionSources must be a non-negative safe integer, received ${String(limit)}.`,
    );
  }
  const next = new Map(previous);
  next.set(executionId, entry);
  while (next.size > limit) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

type ComputeOperation = ComputeOperationError["operation"];
type ComputeReason = ComputeOperationError["reason"];

function computeError(
  operation: ComputeOperation,
  reason: ComputeReason,
  message: string,
  cause?: unknown,
): ComputeOperationError {
  return new ComputeOperationError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

const managedRuntimeRemoved = () =>
  markComputeFailure(
    computeError(
      "start",
      "runtime-unusable",
      "The Scient-managed runtime is being removed. Wait for removal to finish, then refresh runtimes.",
    ),
    { step: "admission", managed: true },
  );

/** Durable text fields are bounded by their schemas; clamp before encoding. */
/** A language with no file check: nothing is known to be missing, so Run finds out. */
const unassessed = (profile: ComputeRuntimeProfile): ComputeRuntimeVerification => ({
  profile,
  readiness: "ready",
  connection: "detected",
  missingRequirements: [],
  message: null,
  packages: [],
});

function shortText(value: string): string {
  return value.slice(0, 4096);
}

function labelText(value: string): string {
  return value.slice(0, 256);
}

function positiveHostLimit(value: string | undefined, fallback: number): number {
  if (value === undefined || !/^[1-9][0-9]*$/u.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function codeHash(code: string): string {
  return `sha256:${NodeCrypto.createHash("sha256").update(code, "utf8").digest("hex")}`;
}

export interface ComputeSettledRun {
  readonly projectId: ComputeProjectId;
  /** The folder the run's relative paths belong to. */
  readonly root: string;
  /** What reading the session back must be admitted with. */
  readonly workspace: ComputeWorkspaceReceipt | null;
  readonly execution: ComputeExecutionRecord;
  /** The session as it was when the run settled: its language and runtime. */
  readonly session: ComputeSessionRecord;
  /** A fresh notebook job's run, whose job copies its output into the notebook. */
  readonly notebookJob: boolean;
  readonly packageEvidence?: ComputeRuntimePackageEvidence;
}

/** How much of a transcript is already spent, and what it is allowed to spend. */
interface OutputBudget {
  readonly bytes: number;
  readonly truncated: boolean;
  readonly ceiling: number;
}

/**
 * Both ceilings an output has to fit under.
 *
 * `execution` is null for output the runtime attributed to no request. The
 * session ceiling always applies, because a transcript that grows by a modest
 * amount per execution grows without bound otherwise.
 */
interface OutputBudgets {
  readonly session: OutputBudget;
  readonly execution: OutputBudget | null;
}

/** Which transcripts a loss of output has to be reported against. */
interface TruncatedScopes {
  readonly session: boolean;
  readonly execution: boolean;
}

interface ComputeDispatch {
  readonly executionId: ComputeExecutionId;
  readonly generation: ComputeSessionGeneration;
  readonly code: string;
  readonly sourceContext?: ComputeExecuteSourceContext;
}

interface InterruptTarget {
  readonly executionId: ComputeExecutionId;
  readonly generation: ComputeSessionGeneration;
}

/**
 * Hold only nonterminal executions in memory; durable history must not grow live-session memory.
 * Commands and event drain share mutation ownership but never hold it across transport calls, or a
 * slow interrupt could block the output it needs to stop.
 */
interface LiveComputeSession {
  readonly workspaceReceipt: ComputeWorkspaceReceipt | null;
  readonly releaseWorkspace: Effect.Effect<void>;
  readonly projectId: ComputeProjectId;
  readonly sessionId: ComputeSessionId;
  readonly workingDirectory: string;
  readonly adapter: ComputeLanguageAdapter;
  readonly scope: Scope.Closeable;
  readonly releaseCapacity: Effect.Effect<void>;
  channel: ComputeChannel | null;
  cleanup: Deferred.Deferred<void, ComputeOperationError> | null;
  startupFiber: Fiber.Fiber<void, ComputeOperationError> | null;
  /** Work that uses the session without running code in it, such as a package being added. */
  holds: number;
  /** Why Scient itself is stopping the session; saved with its end, so no reader sees it without. */
  closeReason: string | null;
  /** The runtime a start chose, known before the runtime opens and is recorded. */
  chosenRuntime?: ComputeRuntimeProfile;
  /** Whose failure an unsuccessful start was, for the session's telemetry and its run's. */
  startFailure?: ComputeStartFailure;
  /** How a start decided its runtime, for the telemetry of its failure. */
  startChoice?: Pick<ComputeFailureMark, "runtimeChoice" | "runtimesFound" | "managedFound">;
  /** What telemetry says about the end beyond the record; none of it changes the session. */
  readonly ending: { finished?: true; appQuit?: true; idleMs?: number };
  packageEvidence?: ComputeRuntimePackageEvidence;
  /** Where packages Scient adds for this Python session go, as its kernel was launched. */
  pythonPackages?: {
    readonly executable: string;
    readonly folder: string;
    readonly privateFolder: string | null;
  };
  /** Orders short wire dispatch against stop/restart admission, never output draining. */
  readonly dispatchLock: Semaphore.Semaphore;
  readonly mutation: Semaphore.Semaphore;
  readonly recordRef: Ref.Ref<ComputeSessionRecord>;
  readonly queueRef: Ref.Ref<ComputeQueueState>;
  readonly pendingRef: Ref.Ref<ReadonlyMap<ComputeExecutionId, ComputeExecutionRecord>>;
  readonly notebookBatches: Map<
    ComputeExecutionId,
    { remaining: number; summary: ComputeNotebookBatchSummary }
  >;
  readonly executionSourcesRef: Ref.Ref<NonNullable<ComputeDiagnosticContext["executionSources"]>>;
  /** Listens to the project for the runtime scope, so each execution reads what it wrote. */
  readonly projectOutputs: ComputeProjectOutputWatch;
  readonly projectOutputObservationsRef: Ref.Ref<
    ReadonlyMap<ComputeExecutionId, ComputeProjectOutputObservation>
  >;
  readonly readyRef: Ref.Ref<Deferred.Deferred<ComputeSessionRecord, ComputeOperationError> | null>;
  readonly runOnceDone: Deferred.Deferred<void>;
  readonly capabilitiesRef: Ref.Ref<ReadonlySet<ComputeCapability>>;
  readonly journalRef: Ref.Ref<number>;
  readonly sessionOutputRef: Ref.Ref<{ readonly bytes: number; readonly truncated: boolean }>;
  readonly startRequest: Pick<
    ComputeStartSessionInput,
    | "languageId"
    | "workingDirectory"
    | "configuredExecutable"
    | "chosenForProject"
    | "requestedExecutable"
    | "runOnce"
    | "notebookRun"
  >;
}

const channelFor = (
  live: LiveComputeSession,
  operation: ComputeOperation,
): Effect.Effect<ComputeChannel, ComputeOperationError> =>
  live.channel === null
    ? Effect.fail(computeError(operation, "session-not-running", "The runtime is still starting."))
    : Effect.succeed(live.channel);

export class ComputeSessionService extends Context.Service<
  ComputeSessionService,
  {
    readonly runtimeDescriptors: ReadonlyArray<ComputeRuntimeDescriptor>;
    readonly runtimeInventory: (
      input: Pick<ComputeRuntimeInspectionRequest, "configuredExecutables"> & {
        readonly refresh?: boolean;
      },
    ) => Effect.Effect<ComputeRuntimeInventorySnapshot, ComputeOperationError>;
    readonly inspectRuntimes: (
      input: ComputeRuntimeInspectionRequest,
    ) => Effect.Effect<ReadonlyArray<ComputeRuntimeInspectionResult>, ComputeOperationError>;
    readonly verifyRuntime: (
      input: ComputeRuntimeVerificationRequest,
    ) => Effect.Effect<ComputeRuntimeVerification, ComputeOperationError>;
    readonly managedRuntimeStatus: (
      languageId: ComputeLanguageId,
    ) => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
    readonly manageRuntime: (
      languageId: ComputeLanguageId,
      action: ComputeManagedRuntimeAction,
      options?: ComputeManagedRuntimeProvisionOptions,
    ) => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
    readonly cancelManagedRuntime: (
      languageId: ComputeLanguageId,
    ) => Effect.Effect<ComputeManagedRuntimeStatus, ComputeOperationError>;
    /** Adds a package for the Python a session runs (or ran), for its next run. */
    readonly addPythonLibrary: (input: {
      readonly projectId: ComputeProjectId;
      readonly sessionId: ComputeSessionId;
      readonly distribution: string;
      readonly into?: ComputePythonPackageDestination;
    }) => Effect.Effect<ComputePythonPackageAddition, ComputeOperationError>;
    readonly startSession: (
      input: ComputeStartSessionInput,
    ) => Effect.Effect<ComputeSessionRecord, ComputeOperationError>;
    readonly submitExecutions: (input: {
      readonly projectId: ComputeProjectId;
      readonly sessionId: ComputeSessionId;
      readonly submissions: ReadonlyArray<ComputeSubmitExecutionInput>;
      readonly notebookRun?: ComputeExecutionId;
    }) => Effect.Effect<ReadonlyArray<ComputeExecutionRecord>, ComputeOperationError>;
    readonly submitExecution: (
      input: ComputeSubmitExecutionInput,
    ) => Effect.Effect<ComputeExecutionRecord, ComputeOperationError>;
    readonly cancelExecution: (
      input: ComputeExecutionCommandInput,
    ) => Effect.Effect<ComputeExecutionRecord, ComputeOperationError>;
    readonly interruptSession: (
      input: ComputeSessionCommandInput,
    ) => Effect.Effect<ComputeSessionRecord, ComputeOperationError>;
    readonly restartSession: (
      input: ComputeSessionCommandInput,
    ) => Effect.Effect<ComputeSessionRecord, ComputeOperationError>;
    readonly stopSession: (
      input: ComputeStopSessionInput,
    ) => Effect.Effect<ComputeSessionRecord, ComputeOperationError>;
    readonly inspectVariables: (
      input: ComputeSessionCommandInput,
    ) => Effect.Effect<ComputeVariableSnapshot, ComputeOperationError>;
    /** One page of a table-like variable, read silently from the live namespace. */
    readonly readTable: (
      input: ComputeSessionCommandInput & {
        readonly name: string;
        readonly query: DataTableQuery;
        readonly profile?: boolean;
      },
    ) => Effect.Effect<DataTablePage, ComputeOperationError>;
    readonly listSessions: (
      input: ComputeListSessionsInput & { readonly sessionId?: ComputeSessionId },
    ) => Effect.Effect<ReadonlyArray<ComputeSessionRecord>, ComputeOperationError>;
    readonly getSession: (
      input: ComputeGetSessionInput,
    ) => Effect.Effect<ComputeSessionRecord | null, ComputeOperationError>;
    readonly listExecutions: (
      input: ComputeListExecutionsInput,
    ) => Effect.Effect<ReadonlyArray<ComputeExecutionRecord>, ComputeOperationError>;
    readonly historyExecutionRefs: (
      input: ComputeGetSessionInput,
    ) => Effect.Effect<
      ReadonlyArray<LocalComputeStore.ComputeHistoryExecutionRef>,
      ComputeOperationError
    >;
    readonly historyExecutions: (
      input: ComputeGetSessionInput & { readonly executionIds: ReadonlyArray<ComputeExecutionId> },
    ) => Effect.Effect<ReadonlyArray<ComputeExecutionRecord>, ComputeOperationError>;
    readonly listOutputs: (
      input: ComputeListOutputsInput,
    ) => Effect.Effect<ComputeExecutionOutputs, ComputeOperationError>;
    readonly listJournal: (
      input: ComputeGetSessionInput,
    ) => Effect.Effect<ReadonlyArray<ComputeSessionJournalEntry>, ComputeOperationError>;
    readonly resolveOutputImage: (
      ref: ComputeOutputResourceRef,
    ) => Effect.Effect<ResolvedComputeOutputImage | null, ComputeOperationError>;
    readonly resolveOutputResource: (
      ref: ComputeOutputResourceRef,
    ) => Effect.Effect<ResolvedComputeOutputResource | null, ComputeOperationError>;
    readonly subscribeSessions: (
      input: ComputeSubscribeSessionsInput,
    ) => Effect.Effect<
      Stream.Stream<ComputeSessionStreamEvent>,
      ComputeOperationError,
      Scope.Scope
    >;
    /** Every run that has finished, for work that must happen with no client attached. */
    readonly settledRuns: Stream.Stream<ComputeSettledRun>;
    /** The notebook has what a run left, so its output can give way to newer runs. */
    readonly settledRunRecorded: (
      sessionId: ComputeSessionId,
      executionId: ComputeExecutionId,
    ) => Effect.Effect<void>;
    /** Runs executing or waiting in any session. */
    readonly activeWork: Effect.Effect<number>;
    /** Completes once sessions an earlier server left open are settled in every project. */
    readonly startupRecovered: Effect.Effect<void>;
  }
>()("t3/scient/compute/ComputeSessionService") {}

/**
 * Empty by default: a server with no compute runtime wired in refuses to start
 * a session with a message naming the language, rather than pretending it could
 * have run it.
 */
class ComputeRuntimeBindings extends Context.Reference<ReadonlyArray<ComputeRuntimeBinding>>(
  "t3/scient/compute/ComputeRuntimeBindings",
  { defaultValue: (): ReadonlyArray<ComputeRuntimeBinding> => [] },
) {}

class ComputeSessionServiceConfig extends Context.Reference<ComputeSessionServiceOptions>(
  "t3/scient/compute/ComputeSessionServiceOptions",
  { defaultValue: () => DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS },
) {}

const make = Effect.gen(function* () {
  const toolDiscovery = yield* ToolDiscovery;
  const hostCapacity = yield* ComputeHostCapacity.ComputeHostCapacity;
  const observeOperation = yield* makeOperationAnalytics;
  const observeComputeOutputs = yield* makeComputeOutputAnalytics;
  const sessionAnalytics = yield* makeComputeSessionAnalytics;
  let packageInstallCount = 0;
  const bindings = [...(yield* ComputeRuntimeBindings)];
  const options = yield* ComputeSessionServiceConfig;
  const maximumPending = options.maximumPendingExecutions ?? MAXIMUM_PENDING_COMPUTE_EXECUTIONS;
  if (!Number.isSafeInteger(maximumPending) || maximumPending < 0) {
    return yield* Effect.die(
      new RangeError(
        `maximumPendingExecutions must be a non-negative safe integer, received ${String(maximumPending)}.`,
      ),
    );
  }
  const maximumExecutionSources = options.maximumExecutionSources;
  if (
    maximumExecutionSources !== undefined &&
    (!Number.isSafeInteger(maximumExecutionSources) || maximumExecutionSources < 0)
  ) {
    return yield* Effect.die(
      new RangeError(
        `maximumExecutionSources must be a non-negative safe integer, received ${String(maximumExecutionSources)}.`,
      ),
    );
  }
  const hostEnvironment = yield* HostProcess.Environment;
  const startupSlots = yield* Semaphore.make(
    positiveHostLimit(
      hostEnvironment.SCIENT_COMPUTE_MAX_CONCURRENT_STARTS,
      options.maximumConcurrentStarts,
    ),
  );
  const store = yield* LocalComputeStore.LocalComputeStore;
  const config = yield* ServerConfig.ServerConfig;
  const projectOutputObserver = yield* ComputeProjectOutputObserver;
  const serviceScope = yield* Scope.make("sequential");
  const startLock = yield* Semaphore.make(1);
  const recoveryLock = yield* Semaphore.make(1);
  const sessionsRef = yield* Ref.make(new Map<string, LiveComputeSession>());
  const verifyingRef = yield* Ref.make(new Map<ComputeLanguageId, number>());
  const recoveredProjectsRef = yield* Ref.make(new Set<string>());
  const notifications = yield* makeComputeSessionNotifications;
  const settledRuns = yield* PubSub.unbounded<ComputeSettledRun>();
  /** Finished notebook runs whose notebook has not taken their output yet. */
  /** Runs whose output a notebook still needs, by session and execution. */
  const unrecordedRuns = new Set<string>();
  const runKey = (sessionId: ComputeSessionId, executionId: ComputeExecutionId) =>
    `${sessionId}\u0000${executionId}`;

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const sessionKey = (projectId: ComputeProjectId, sessionId: ComputeSessionId): string =>
    `${projectId}/${sessionId}`;
  const analyticsExecutionKey = (
    live: LiveComputeSession,
    executionId: string,
    generation: number,
  ) =>
    [live.projectId, live.sessionId, String(generation), executionId]
      .map((part) => `${part.length}:${part}`)
      .join("|");

  const descriptorFor = (binding: ComputeRuntimeBinding): ComputeRuntimeDescriptor =>
    binding.descriptor ?? {
      languageId: binding.adapter.languageId,
      displayName: binding.adapter.languageId,
      sourceExtensions: [],
      capabilities: [...REQUIRED_COMPUTE_CAPABILITIES],
    };

  /** A kernel installed while Scient runs needs no restart, whatever its language. */
  const bindNewLanguages = Effect.fn("ComputeSessionService.bindNewLanguages")(function* (
    projectRoot: string | null,
  ) {
    for (const source of bindings.flatMap((binding) => binding.lateBindings ?? [])) {
      for (const binding of yield* source(projectRoot)) {
        if (!bindings.some((known) => known.adapter.languageId === binding.adapter.languageId))
          bindings.push(binding);
      }
    }
  });

  const runtimeEnvironment = () => sanitizeHostEnvironment(hostEnvironment);

  const runtimeDirectory = (
    operation: "inspect" | "verify" | "start",
    workingDirectory: string,
  ): Effect.Effect<string, ComputeOperationError> =>
    Effect.try({
      try: () => validateProjectRoot(workingDirectory),
      catch: (cause) =>
        computeError(
          operation,
          "runtime-unusable",
          "Runtime inspection requires an absolute, canonical working directory.",
          cause,
        ),
    });

  const runtimeInventory = Effect.fn("ComputeSessionService.runtimeInventory")(function* (
    input: Pick<ComputeRuntimeInspectionRequest, "configuredExecutables"> & {
      readonly refresh?: boolean;
    },
  ) {
    const snapshot =
      toolDiscovery === null ? null : yield* toolDiscovery.snapshot(input.refresh === true);
    yield* bindNewLanguages(null);
    const context = yield* discoveryContext;
    const toolsOf = (languageId: string) => {
      const found = (snapshot?.tools.get(languageId) ?? []).map((tool) => ({
        name: tool.name,
        executable: tool.executable,
        version: tool.version,
        origin: tool.origin,
      }));
      return found.length === 0 ? {} : { tools: found.slice(0, 32) };
    };
    const bound = yield* Effect.forEach(
      bindings,
      (binding) =>
        Effect.gen(function* () {
          let failureMessage: string | null = null;
          const managedRuntime =
            binding.managedRuntime === undefined
              ? null
              : yield* binding.managedRuntime.status().pipe(
                  Effect.catch((cause) => {
                    failureMessage = shortText(cause.message);
                    return Effect.succeed(null);
                  }),
                );
          const installations =
            binding.adapter.listInstallations === undefined
              ? []
              : yield* binding.adapter
                  .listInstallations({
                    projectRoot: null,
                    configuredExecutable:
                      input.configuredExecutables[binding.adapter.languageId] ?? null,
                    refresh: input.refresh === true,
                  })
                  .pipe(
                    Effect.catch((cause) => {
                      failureMessage = shortText(cause.message);
                      return Effect.succeed([]);
                    }),
                  );
          return {
            descriptor: descriptorFor(binding),
            managedRuntime,
            toolkits: binding.toolkitSupport?.descriptors ?? [],
            installations,
            ...toolsOf(binding.adapter.languageId),
            failureMessage,
          };
        }),
      { concurrency: 2 },
    );
    if (toolDiscovery === null) return { languages: bound, incomplete: false };
    // The rest of the list: what is on this computer, whether or not Scient can run it yet.
    const known = new Set<string>(bound.map((language) => language.descriptor.languageId));
    const named = COMPUTE_LANGUAGE_CATALOG.flatMap((group) => group.languages)
      .filter((language) => !known.has(language.languageId))
      .map((language) => {
        const added = input.configuredExecutables[language.languageId] ?? null;
        const tools = toolsOf(language.languageId).tools ?? [];
        return {
          descriptor: {
            languageId: language.languageId as ComputeLanguageId,
            displayName: language.name,
            sourceExtensions: [],
            capabilities: [],
          },
          managedRuntime: null,
          toolkits: [],
          installations: [],
          tools:
            added !== null && !tools.some((tool) => tool.executable === added)
              ? [
                  {
                    name: pathModule(context.platform).basename(added),
                    executable: added,
                    version: null,
                    origin: COMPUTE_ADDED_LOCATION,
                    ...(context.host.kind(added) === null
                      ? { problem: "This location was not found." }
                      : {}),
                  },
                  ...tools,
                ]
              : tools,
          failureMessage: null,
        };
      });
    return { languages: [...bound, ...named], incomplete: !(snapshot?.complete ?? true) };
  });

  const managedStatusOrFallback = (binding: ComputeRuntimeBinding) =>
    binding.managedRuntime === undefined
      ? Effect.succeed(null)
      : binding.managedRuntime.status().pipe(
          Effect.catch((cause) =>
            Effect.logWarning("managed compute runtime status unavailable", {
              languageId: binding.adapter.languageId,
              cause,
            }).pipe(
              Effect.as({
                installed: false,
                selection: "existing" as const,
                updateAvailable: false,
                runtimeVersion: null,
                toolkitRevision: null,
                operation: null,
                failureMessage: shortText(cause.message),
              }),
            ),
          ),
        );

  const inspectLanguage = Effect.fn("ComputeSessionService.inspectLanguage")(function* (
    binding: ComputeRuntimeBinding,
    input: {
      readonly projectRoot: string | null;
      readonly workingDirectory: string;
      readonly configuredExecutable: string | null;
      readonly chosenForProject: boolean;
      readonly refresh: boolean;
    },
  ): Effect.fn.Return<ComputeRuntimeInspectionResult> {
    const managedRuntime = yield* managedStatusOrFallback(binding);
    const base = {
      descriptor: descriptorFor(binding),
      managedRuntime,
      toolkits: binding.toolkitSupport?.descriptors ?? [],
    };
    const request = {
      projectRoot: input.projectRoot,
      configuredExecutable: input.configuredExecutable,
      refresh: input.refresh,
    };
    return yield* Effect.gen(function* () {
      const profiles = yield* binding.adapter.discover(request);
      // Inspecting reads files. Nothing starts until someone presses Run or Test.
      const assess = binding.adapter.assess;
      const runtimes = yield* Effect.forEach(
        profiles,
        (profile) =>
          (assess === undefined ? Effect.succeed(unassessed(profile)) : assess(profile)).pipe(
            Effect.catch((cause) =>
              Effect.succeed({
                profile,
                readiness: "unusable" as const,
                missingRequirements: [],
                message: shortText(cause.message),
                packages: [],
              }),
            ),
            Effect.map((verification) => ({
              profile,
              verification,
              toolkits: binding.toolkitSupport?.assess(verification) ?? [],
            })),
          ),
        { concurrency: 4 },
      );
      // A choice remembered for this project outranks the machine's Scient-managed selection.
      const explicit =
        input.chosenForProject || binding.adapter.selectedExecutable === undefined
          ? input.configuredExecutable
          : yield* binding.adapter.selectedExecutable(request);
      const choice = yield* chooseRuntime(
        profiles,
        explicit,
        (profile) => Effect.succeed(runtimes.find((runtime) => runtime.profile === profile)!),
        { chosenForProject: input.chosenForProject },
      );
      return {
        ...base,
        runtimes: orderByChoice(runtimes, choice),
        selection: {
          mode: choice.mode,
          executable: choice.selected?.profile.executable ?? null,
          problem: choice.problem === null ? null : shortText(choice.problem),
        },
        failure: null,
      };
    }).pipe(
      // A failed check is reported as such, never as an empty list that reads "not installed".
      Effect.catch((cause) =>
        Effect.succeed({ ...base, runtimes: [], failure: shortText(cause.message) }),
      ),
    );
  });

  // Served at once from the last result; a stale one is refreshed in the background.
  const inspections = makeRuntimeProbeCache<ComputeRuntimeInspectionResult, never>({
    successTtlMs: 0,
    concurrency: 8,
  });
  const inspectionSnapshots = new Map<
    string,
    { readonly result: ComputeRuntimeInspectionResult; readonly at: number }
  >();
  const INSPECTION_STALE_MS = 30_000;
  /** Explicit refreshes per inspection key, so an older inspection cannot overwrite a newer one. */
  const inspectionRequests = new Map<string, number>();

  const inspectionSnapshot = Effect.fn("ComputeSessionService.inspectionSnapshot")(function* (
    key: string,
    inspect: Effect.Effect<ComputeRuntimeInspectionResult>,
    refresh: boolean,
  ) {
    const now = yield* Clock.currentTimeMillis;
    // An explicit refresh starts its own inspection rather than joining one begun before it.
    if (refresh) inspections.forget(key);
    const asked = (inspectionRequests.get(key) ?? 0) + (refresh ? 1 : 0);
    inspectionRequests.set(key, asked);
    const store = inspections.get(
      key,
      inspect.pipe(
        Effect.tap((result) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((at) => {
              // A newer refresh owns the snapshot.
              if ((inspectionRequests.get(key) ?? 0) === asked)
                inspectionSnapshots.set(key, { result, at });
            }),
          ),
        ),
      ),
    );
    const snapshot = refresh ? undefined : inspectionSnapshots.get(key);
    if (snapshot === undefined) return yield* store;
    if (now - snapshot.at >= INSPECTION_STALE_MS) yield* Effect.forkIn(store, serviceScope);
    return snapshot.result;
  });

  const inspectRuntimes = Effect.fn("ComputeSessionService.inspectRuntimes")(function* (
    input: ComputeRuntimeInspectionRequest,
  ) {
    // Sets aside any folder that stopped answering, before the blocking reads below.
    if (toolDiscovery !== null) yield* toolDiscovery.snapshot(false);
    const workingDirectory = yield* runtimeDirectory("inspect", input.workingDirectory);
    const projectRoot =
      input.projectRoot === null ? null : yield* runtimeDirectory("inspect", input.projectRoot);
    yield* bindNewLanguages(projectRoot);
    const requested = bindings.filter(
      (binding) =>
        input.languageIds === undefined || input.languageIds.has(binding.adapter.languageId),
    );
    // Each language is independent: a slow R probe never holds back Python.
    return yield* Effect.forEach(
      requested,
      (binding) => {
        const languageId = binding.adapter.languageId;
        const configuredExecutable = input.configuredExecutables[languageId] ?? null;
        return inspectionSnapshot(
          JSON.stringify([
            languageId,
            projectRoot,
            workingDirectory,
            configuredExecutable,
            input.chosenForProject?.has(languageId) === true,
          ]),
          inspectLanguage(binding, {
            projectRoot,
            workingDirectory,
            configuredExecutable,
            chosenForProject: input.chosenForProject?.has(languageId) === true,
            refresh: input.refresh === true,
          }),
          input.refresh !== false,
        );
      },
      { concurrency: "unbounded" },
    );
  });

  const requireBinding = (
    operation: ComputeOperation,
    languageId: ComputeLanguageId,
  ): Effect.Effect<ComputeRuntimeBinding, ComputeOperationError> => {
    const binding = bindings.find((candidate) => candidate.adapter.languageId === languageId);
    if (binding !== undefined) return Effect.succeed(binding);
    return Effect.fail(
      computeError(
        operation,
        "runtime-missing",
        `No compute runtime is registered for '${languageId}'.`,
      ),
    );
  };

  const managedController = (
    languageId: ComputeLanguageId,
  ): Effect.Effect<NonNullable<ComputeRuntimeBinding["managedRuntime"]>, ComputeOperationError> => {
    const binding = bindings.find((candidate) => candidate.adapter.languageId === languageId);
    if (binding?.managedRuntime !== undefined) return Effect.succeed(binding.managedRuntime);
    return Effect.fail(
      computeError(
        "manage",
        "runtime-missing",
        `No Scient-managed runtime is available for '${languageId}'.`,
      ),
    );
  };

  /**
   * Adds a package for the Python a session runs, taken from the server's own record, never the
   * caller's. A live session's kernel names the folders it reads; a session that has ended (a
   * fresh file run, an idle one Scient stopped) still names its Python, whose next session finds
   * the package. Only a session that has not yet chosen its Python has nothing to add to.
   */
  const addSessionLibrary = Effect.fn("ComputeSessionService.addSessionLibrary")(function* (input: {
    readonly projectId: ComputeProjectId;
    readonly sessionId: ComputeSessionId;
    readonly distribution: string;
    readonly into?: ComputePythonPackageDestination;
  }) {
    yield* ensureProjectRecovered("manage", input.projectId);
    const live = (yield* Ref.get(sessionsRef)).get(sessionKey(input.projectId, input.sessionId));
    // A session being stopped stays listed until its cleanup ends, so read its state under the
    // same lock Stop takes; an add admitted before Stop may finish on its own.
    const release =
      live === undefined
        ? Effect.void
        : live.mutation.withPermits(1)(
            Effect.gen(function* () {
              live.holds -= 1;
              const lastActivityAt = yield* nowIso;
              yield* Ref.update(live.recordRef, (record) =>
                record.status === "ready" ? { ...record, lastActivityAt } : record,
              );
            }),
          );
    const record =
      live === undefined
        ? yield* loadStoredSession("manage", input.projectId, input.sessionId)
        : yield* live.mutation.withPermits(1)(
            Effect.suspend(() => {
              live.holds += 1;
              return Ref.get(live.recordRef);
            }),
          );
    // The add counts as use: the session stays open while it runs and is idle only from its end.
    return yield* addLibraryFor(live, record, input).pipe(Effect.ensuring(release));
  });

  const addLibraryFor = Effect.fn("ComputeSessionService.addLibraryFor")(function* (
    live: LiveComputeSession | undefined,
    record: ComputeSessionRecord | null,
    input: {
      readonly projectId: ComputeProjectId;
      readonly distribution: string;
      readonly into?: ComputePythonPackageDestination | "auto";
    },
  ) {
    if (record === null)
      return yield* computeError("manage", "session-not-found", "There is no such session.");
    if (record.languageId !== "python")
      return yield* computeError("manage", "capability-missing", "This session is not Python.");
    const launched =
      live !== undefined && record.status === "ready" ? live.pythonPackages : undefined;
    const executable = launched?.executable ?? chosenRuntime(record)?.executable;
    if (executable === undefined)
      return yield* computeError(
        "manage",
        "session-not-running",
        record.status === "starting"
          ? "This session has not chosen its Python yet. Try again once it is ready."
          : "This session never chose a Python, so there is nothing to add the package to.",
      );
    const libraries = bindings.find(
      (candidate) => candidate.adapter.languageId === record.languageId,
    )?.libraries;
    if (libraries === undefined)
      return yield* computeError(
        "manage",
        "capability-missing",
        "Scient cannot add packages on this computer: its package installer is unavailable.",
      );
    return yield* libraries
      .add({
        executable,
        projectRoot: live?.workingDirectory ?? record.workingDirectory,
        distribution: input.distribution,
        into: input.into ?? "scient",
        ...(launched === undefined
          ? {}
          : {
              launched: { folder: launched.folder, privateFolder: launched.privateFolder },
            }),
      })
      .pipe(
        Effect.mapError((cause) =>
          markPackageInstallRuntime(
            computeError("manage", "operation-failed", shortText(cause.message), cause),
            (live?.chosenRuntime ?? chosenRuntime(record))?.source === "managed",
          ),
        ),
      );
  });

  /**
   * One `compute-package-install` operation per request, from the person's library panel or an
   * agent's setup call (an agent's tool call carries its invocation context).
   */
  const addPythonLibrary = Effect.fn("ComputeSessionService.addPythonLibrary")(function* (
    input: Parameters<typeof addSessionLibrary>[0],
  ) {
    const actor = Option.isSome(yield* Effect.serviceOption(AgentInvocationContext))
      ? ("agent" as const)
      : ("user" as const);
    const observation = {
      // Local-only correlation; never serialized into the analytics payload.
      key: `package-install|${String((packageInstallCount += 1))}`,
      operationKind: "compute-package-install" as const,
      startedAt: yield* Clock.currentTimeMillis,
      trigger: actor,
      actor,
      language: "python",
    };
    const details = {
      packageName: analyticsRequirementName(input.distribution) ?? "unlisted",
      installer: "uv" as const,
    };
    yield* observeOperation({ ...observation, status: "active", details });
    return yield* addSessionLibrary(input).pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const finishedAt = yield* Clock.currentTimeMillis;
          if (Exit.isSuccess(exit)) {
            const packageDestination = exit.value.into === "environment" ? "project" : "beside";
            yield* observeOperation({
              ...observation,
              status: "completed",
              finishedAt,
              details: { ...details, packageDestination },
            });
            return;
          }
          const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
          const facts = packageInstallFacts(error);
          const failure =
            facts.failure ??
            (error?.reason === "session-not-running" || error?.reason === "session-not-found"
              ? "session-not-running"
              : error?.reason === "capability-missing"
                ? "unsupported-runtime"
                : undefined);
          yield* observeOperation({
            ...observation,
            status: Cause.hasInterruptsOnly(exit.cause) ? "cancelled" : "failed",
            finishedAt,
            attribution: packageInstallAttribution(failure, facts.managed),
            details: {
              ...details,
              ...(facts.step === undefined ? {} : { installStep: facts.step }),
            },
          });
        }),
      ),
    );
  });

  const managedRuntimeStatus = (languageId: ComputeLanguageId) =>
    managedController(languageId).pipe(Effect.flatMap((controller) => controller.status()));

  const manageRuntime = Effect.fn("ComputeSessionService.manageRuntime")(
    function* (
      languageId: ComputeLanguageId,
      action: ComputeManagedRuntimeAction,
      options?: ComputeManagedRuntimeProvisionOptions,
    ) {
      const controller = yield* managedController(languageId);
      const destructive =
        action === "remove" ||
        (controller.rebuildsInPlace === true && (action === "install" || action === "repair"));
      if (destructive && !controller.tracksUsage) {
        const liveSessions = yield* Ref.get(sessionsRef);
        if (
          [...liveSessions.values()].some((session) => session.adapter.languageId === languageId) ||
          ((yield* Ref.get(verifyingRef)).get(languageId) ?? 0) > 0
        ) {
          return yield* computeError(
            "manage",
            "operation-failed",
            action === "remove"
              ? `Stop live ${languageId} sessions and finish connection verification before removing its Scient-managed runtime.`
              : `Stop live ${languageId} sessions before rebuilding its kernel.`,
          );
        }
      }
      return yield* controller.manage(action, options);
    },
    (effect) => effect.pipe(startLock.withPermits(1)),
  );

  const cancelManagedRuntime = (languageId: ComputeLanguageId) =>
    managedController(languageId).pipe(Effect.flatMap((controller) => controller.cancel()));

  const verifyRuntime = Effect.fn("ComputeSessionService.verifyRuntime")(
    function* (input: ComputeRuntimeVerificationRequest) {
      const workspaceReceipt = yield* ComputeWorkspaceAdmission;
      if (workspaceReceipt) yield* workspaceReceipt.assertCurrent;
      const binding = yield* requireBinding("verify", input.languageId);
      const workingDirectory = yield* runtimeDirectory("verify", input.workingDirectory);
      const { environment } = runtimeEnvironment();
      const profiles = yield* binding.adapter
        .discover({
          projectRoot: null,
          configuredExecutable: input.executable,
          refresh: input.refresh,
        })
        .pipe(
          Effect.mapError((cause) =>
            computeError("verify", "runtime-unusable", cause.message, cause),
          ),
        );
      const profile =
        profiles.find((candidate) => candidate.executable === input.executable) ??
        profiles.find((candidate) => candidate.source === "configured");
      if (profile === undefined) {
        return yield* computeError(
          "verify",
          "runtime-missing",
          `The configured ${input.languageId} runtime was not found.`,
        );
      }
      const verification = yield* binding.adapter
        .verify({ profile, cwd: workingDirectory, environment })
        .pipe(
          Effect.mapError((cause) =>
            computeError("verify", "runtime-unusable", cause.message, cause),
          ),
        );
      // Adapters mark a successful probe `connection: "detected"`. Inspect uses
      // that probe only. This gate is what makes verifyRuntime actually start
      // and close a session, the same way MATLAB Test does.
      if (verification.readiness !== "ready" || verification.connection !== "detected")
        return verification;
      if (binding.managedRuntime?.isRemoving() && !binding.managedRuntime.tracksUsage) {
        return yield* computeError(
          "verify",
          "runtime-unusable",
          "Wait for runtime removal to finish before verifying the connection.",
        );
      }
      // Explicit verification exercises the same launch and shutdown as a real
      // session, without creating project history or keeping a licensed session.
      return yield* Effect.gen(function* () {
        const launch = yield* binding.adapter.prepareLaunch({
          profile,
          cwd: workingDirectory,
          environment,
        });
        if (workspaceReceipt) yield* workspaceReceipt.assertCurrent;
        const channel = yield* binding.transport.open({
          sessionId: ComputeSessionId.make(`verify-${NodeCrypto.randomUUID()}`),
          generation: INITIAL_COMPUTE_SESSION_GENERATION,
          languageId: binding.adapter.languageId,
          transportKind: binding.adapter.transportKind,
          launch,
          requiredCapabilities: [...REQUIRED_COMPUTE_CAPABILITIES],
        });
        yield* channel.shutdown({ expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION });
        return {
          ...verification,
          connection: "verified" as const,
          message: "Connection verified. The test session was closed.",
        };
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed({
            ...verification,
            readiness: "unusable" as const,
            message: shortText(
              `Could not start and close this runtime. Check the installation and license, then verify again. ${cause.message}`,
            ),
          }),
        ),
      );
    },
    (effect, input: ComputeRuntimeVerificationRequest) =>
      effect.pipe((verification) =>
        Effect.acquireUseRelease(
          startLock.withPermits(1)(
            withComputeWorkspaceReservation(input.workingDirectory, (releaseWorkspace) =>
              Effect.gen(function* () {
                const binding = bindings.find(
                  (candidate) => candidate.adapter.languageId === input.languageId,
                );
                if (binding?.managedRuntime?.isRemoving() && !binding.managedRuntime.tracksUsage)
                  return yield* computeError(
                    "verify",
                    "runtime-unusable",
                    "Wait for runtime removal to finish before verifying the connection.",
                  );
                const releaseCapacity = yield* hostCapacity.acquire();
                yield* Ref.update(verifyingRef, (counts) =>
                  new Map(counts).set(input.languageId, (counts.get(input.languageId) ?? 0) + 1),
                );
                return {
                  releaseCapacity,
                  releaseWorkspace,
                  scope: yield* Scope.make("sequential"),
                };
              }),
            ),
          ),
          ({ scope }) =>
            verification.pipe(
              Effect.provideService(Scope.Scope, scope),
              startupSlots.withPermits(1),
            ),
          ({ releaseCapacity, releaseWorkspace, scope }, exit) =>
            Scope.close(scope, exit).pipe(
              Effect.andThen(releaseWorkspace),
              Effect.andThen(
                Ref.update(verifyingRef, (counts) => {
                  const next = new Map(counts);
                  const count = (next.get(input.languageId) ?? 1) - 1;
                  if (count === 0) next.delete(input.languageId);
                  else next.set(input.languageId, count);
                  return next;
                }),
              ),
              Effect.andThen(releaseCapacity),
            ),
        ),
      ),
  );

  const notificationOwner = (projectId: string, workspace?: ComputeSessionRecord["workspace"]) =>
    workspace
      ? JSON.stringify([projectId, workspace.bindingId, workspace.authorityGeneration])
      : projectId;
  /** The chat and language an agent session serves; local correlation only. */
  const agentChatKey = (record: ComputeSessionRecord) =>
    record.owner?._tag === "agent" && record.lifetime !== "fresh"
      ? JSON.stringify([record.projectId, record.owner.threadId, record.languageId])
      : undefined;

  const sessionEndReason = (
    session: ComputeSessionRecord,
    live: LiveComputeSession | undefined,
  ): ComputeSessionEndReason | undefined => {
    if (session.status === "lost") return computeLossReason(session.lostReason);
    if (session.status !== "stopped") return undefined;
    if (live !== undefined && live.closeReason !== null) return "reclaimed";
    if (live?.ending.appQuit) return "app-quit";
    return live?.ending.finished ? "completed" : "stopped";
  };

  /**
   * Session telemetry from the record as published; never its paths, labels or messages. `before`
   * is a session a previous server left open, as it was before this one settled it.
   */
  const observeSessionRecord = Effect.fn("ComputeSessionService.observeSessionRecord")(function* (
    session: ComputeSessionRecord,
    before?: ComputeSessionRecord,
  ) {
    const key = sessionKey(session.projectId, session.sessionId);
    const live = (yield* Ref.get(sessionsRef)).get(key);
    const runtime = live?.chosenRuntime ?? chosenRuntime(session);
    const endReason = sessionEndReason(session, live);
    const chat = agentChatKey(session);
    yield* sessionAnalytics.observe({
      key,
      status: session.status,
      language: session.languageId,
      kind: computeSessionKind(session),
      actor:
        (session.requester ?? (session.owner?._tag === "agent" ? "agent" : "person")) === "agent"
          ? "agent"
          : "user",
      lifetime: session.lifetime === "fresh" ? "fresh" : "session",
      createdAt: Date.parse(session.createdAt),
      // Nobody saw a session that outlived its server end; its last activity is what is known.
      observedAt: Date.parse(
        before === undefined ? (session.closedAt ?? session.lastActivityAt) : before.lastActivityAt,
      ),
      ...(runtime === null
        ? {}
        : {
            runtime: {
              source: runtime.source,
              languageVersion: session.identity?.languageVersion ?? runtime.languageVersion,
              origin: runtime.origin,
              architecture: runtime.architecture,
            },
          }),
      ...(live?.pythonPackages === undefined
        ? {}
        : { privateKernel: live.pythonPackages.privateFolder !== null }),
      ...(live?.startFailure === undefined ? {} : { startFailure: live.startFailure }),
      ...(endReason === undefined ? {} : { endReason }),
      ...(live?.ending.idleMs === undefined ? {} : { idleMs: live.ending.idleMs }),
      ...(chat === undefined ? {} : { chat }),
      ...(before === undefined ? {} : { recoveredFrom: before.status }),
    });
  });

  /** A start that ended before a session existed. A reused or conflicting name is not a start. */
  const observeRefusedStart = Effect.fn("ComputeSessionService.observeRefusedStart")(function* (
    input: ComputeStartSessionInput,
    error: ComputeOperationError,
  ) {
    if (error.reason === "session-terminal" || error.reason === "session-conflict") return;
    const key = sessionKey(input.projectId, input.sessionId);
    if ((yield* Ref.get(sessionsRef)).has(key)) return;
    const fresh = input.runOnce !== undefined || input.notebookRun !== undefined;
    yield* sessionAnalytics.refused({
      key,
      language: input.languageId,
      kind: computeSessionKind({
        owner: input.owner,
        lifetime: fresh ? "fresh" : undefined,
        runOnceExecutionId: input.runOnce?.executionId,
      }),
      actor: input.requester === "agent" ? "agent" : "user",
      lifetime: fresh ? "fresh" : "session",
      failure: computeStartFailure(error),
      waiting:
        error.reason === "capacity-reached" &&
        ComputeHostCapacity.roomMayCome(error, input.waitsForRoomMs ?? 0),
    });
  });

  const publishSession = (session: ComputeSessionRecord, before?: ComputeSessionRecord) =>
    notifications
      .publish(notificationOwner(session.projectId, session.workspace), (eventSequence) => ({
        _tag: "session-updated",
        eventSequence,
        session,
      }))
      .pipe(Effect.andThen(observeSessionRecord(session, before)));

  /** The record calls a run its session never started for "cancelled", but nobody stopped it. */
  const stoppedByFailedStart = (
    live: LiveComputeSession,
    result: ComputeExecutionRecord["result"],
  ) =>
    result?.status === "cancelled" && result.startedAt === null && live.startFailure !== undefined;

  const computeRunDimensions = Effect.fn("ComputeSessionService.computeRunDimensions")(function* (
    live: LiveComputeSession,
    execution: ComputeExecutionRecord,
  ) {
    const record = yield* Ref.get(live.recordRef);
    // A run settled before launch chose a runtime has none yet, whatever the reservation says.
    const runtime = live.chosenRuntime ?? chosenRuntime(record);
    const runtimeSource = runtime?.source ?? "unresolved";
    const { source, actor } = execution.request;
    const result = execution.result;
    const facts: ComputeRunFailureFacts | null =
      result === null
        ? null
        : result.status === "failed"
          ? failedExecutionFacts(result)
          : result.status === "lost"
            ? // An admission that timed out never started, but the runtime did not fail to start.
              result.startedAt === null &&
              computeLossReason(result.failureReason) !== "admission-timeout"
              ? { kind: "runtime-start", start: live.startFailure }
              : { kind: "lost", reason: computeLossReason(result.failureReason) }
            : stoppedByFailedStart(live, result)
              ? { kind: "runtime-start", start: live.startFailure }
              : null;
    const attribution =
      facts === null ? undefined : computeRunAttribution(facts, runtimeSource === "managed");
    // Only a public package name leaves the computer; a lab's own module is reported unlisted.
    const missingModule =
      attribution?.failureCategory === "missing-dependency"
        ? missingPythonModule(result?.diagnostics[0]?.message)
        : undefined;
    const version = record.identity?.languageVersion ?? runtime?.languageVersion;
    return {
      actor: actor === undefined ? ("user" as const) : ("agent" as const),
      entry: source?._tag === "document" ? source.origin : ("console" as const),
      runtimeSource,
      ...(attribution === undefined ? {} : { attribution }),
      details: {
        lifetime: record.lifetime === "fresh" ? ("fresh" as const) : ("session" as const),
        ...(runtime === null || version === undefined ? {} : { runtimeVersion: version }),
        ...(missingModule === undefined
          ? {}
          : { missingPackage: analyticsPackageName(missingModule) ?? "unlisted" }),
      },
    };
  });

  const publishExecution = Effect.fn("ComputeSessionService.publishExecution")(function* (
    live: LiveComputeSession,
    execution: ComputeExecutionRecord,
    change: "status" | "admission" | "storage" = "status",
  ) {
    yield* notifications.publish(
      notificationOwner(live.projectId, live.workspaceReceipt?.scope),
      (eventSequence) => ({
        _tag: "execution-updated",
        eventSequence,
        projectId: live.projectId,
        sessionId: live.sessionId,
        execution,
      }),
    );
    // Reclaiming a transcript updates the receipt without settling the cell again.
    if (change === "storage") return;
    const isNewExecution = change === "admission";
    const result = execution.result;
    const status = result?.status;
    if (status !== undefined && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(status)) {
      const { source } = execution.request;
      if (source?._tag === "document" && source.cell !== undefined)
        unrecordedRuns.add(runKey(live.sessionId, execution.request.executionId));
      yield* PubSub.publish(settledRuns, {
        projectId: live.projectId,
        root: live.workspaceReceipt?.scope.workspaceRoot ?? live.workingDirectory,
        workspace: live.workspaceReceipt,
        execution,
        session: yield* Ref.get(live.recordRef),
        notebookJob: live.startRequest.notebookRun !== undefined,
        ...(live.packageEvidence === undefined ? {} : { packageEvidence: live.packageEvidence }),
      });
    }
    // Queue/phase changes must not recreate a start.
    if (
      !isNewExecution &&
      (status === undefined || !TERMINAL_COMPUTE_EXECUTION_STATUSES.has(status))
    )
      return;
    const key = analyticsExecutionKey(
      live,
      execution.request.executionId,
      execution.request.generation,
    );
    yield* observeOperation({
      // Local-only correlation; never serialized into the analytics payload.
      key,
      operationKind: "compute-run",
      status:
        status === "succeeded"
          ? "completed"
          : status === "cancelled" && !stoppedByFailedStart(live, result)
            ? "cancelled"
            : status === "cancelled" || status === "failed" || status === "lost"
              ? "failed"
              : "active",
      startedAt: Date.parse(execution.request.submittedAt),
      ...(result?.finishedAt ? { finishedAt: Date.parse(result.finishedAt) } : {}),
      failureClass: status === "lost" ? "process-crash" : "unknown",
      language: live.adapter.languageId,
      ...(yield* computeRunDimensions(live, execution)),
    });
    if (
      status === "succeeded" ||
      status === "failed" ||
      status === "cancelled" ||
      status === "lost"
    ) {
      yield* observeComputeOutputs({
        key,
        phase: "finished",
        ...(result?.finishedAt ? { finishedAt: Date.parse(result.finishedAt) } : {}),
      });
    } else if (isNewExecution) {
      yield* observeComputeOutputs({
        key,
        phase: "started",
        startedAt: Date.parse(execution.request.submittedAt),
      });
    }
  });

  const publishOutputs = (
    live: LiveComputeSession,
    executionId: ComputeExecutionId | null,
    outputs: ReadonlyArray<ComputeOutput>,
  ) =>
    notifications.publish(
      notificationOwner(live.projectId, live.workspaceReceipt?.scope),
      (eventSequence) => ({
        _tag: "execution-output",
        eventSequence,
        projectId: live.projectId,
        sessionId: live.sessionId,
        executionId,
        outputs,
      }),
    );

  const persistenceError = (operation: ComputeOperation, message: string) => (cause: unknown) =>
    computeError(operation, "persistence-failed", message, cause);

  const persistSession = (operation: ComputeOperation, record: ComputeSessionRecord) =>
    store
      .writeSession(record)
      .pipe(Effect.mapError(persistenceError(operation, "Unable to record the compute session.")));

  const persistResult = (
    operation: ComputeOperation,
    live: LiveComputeSession,
    result: ComputeExecutionResultRecord,
  ) =>
    store
      .writeExecutionResult(live.projectId, live.sessionId, result)
      .pipe(Effect.mapError(persistenceError(operation, "Unable to record the execution result.")));

  const appendJournal = Effect.fn("ComputeSessionService.appendJournal")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    event: ComputeSessionJournalEvent,
    detail: string | null,
    executionId: ComputeExecutionId | null,
  ) {
    const record = yield* Ref.get(live.recordRef);
    const sequence = yield* Ref.getAndUpdate(live.journalRef, (value) => value + 1);
    const observedAt = yield* nowIso;
    yield* store
      .appendJournal(live.projectId, live.sessionId, {
        sequence,
        observedAt,
        event,
        generation: record.generation,
        executionId,
        detail: detail === null ? null : shortText(detail),
      })
      .pipe(Effect.mapError(persistenceError(operation, "Unable to record what the session did.")));
  });

  const measureStorage = (live: LiveComputeSession, fallback: ComputeSessionStorage) =>
    store.measureSessionStorage(live.projectId, live.sessionId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("compute session storage could not be measured", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          operation: cause.operation,
        }),
      ),
      Effect.orElseSucceed(() => fallback),
    );

  // State transitions, all taken with the session lease held

  const setSessionStatusEffect = Effect.fn("ComputeSessionService.setSessionStatus")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    next: ComputeSessionStatus,
    change: (record: ComputeSessionRecord) => ComputeSessionRecord,
  ) {
    const current = yield* Ref.get(live.recordRef);
    const status = yield* transitionComputeSessionStatus(current.status, next).pipe(
      Effect.mapError((cause) => computeError(operation, "session-terminal", cause.message, cause)),
    );
    const lastActivityAt = yield* nowIso;
    const record = change({ ...current, status, lastActivityAt });
    yield* persistSession(operation, record);
    yield* Ref.set(live.recordRef, record);
    yield* publishSession(record);
    return record;
  });

  const setSessionStatus = (
    operation: ComputeOperation,
    live: LiveComputeSession,
    next: ComputeSessionStatus,
    change: (record: ComputeSessionRecord) => ComputeSessionRecord = (record) => record,
  ) => setSessionStatusEffect(operation, live, next, change);

  /**
   * Late transport settlement after Stop is normal. Log/drop reports for ended or no-longer-held
   * executions rather than forcing another status transition.
   */
  const noteNotebookCellEnded = Effect.fn("ComputeSessionService.noteNotebookCellEnded")(function* (
    live: LiveComputeSession,
    execution: ComputeExecutionRecord,
  ) {
    const request = execution.request;
    const { source } = request;
    const result = execution.result;
    if (source._tag !== "document" || !source.notebookBatch || !result) return;
    const { id, mode, index, count } = source.notebookBatch;
    const saved = live.notebookBatches.get(id);
    const remaining = (saved?.remaining ?? count) - 1;
    const previous = saved?.summary;
    const failedCell =
      result.status === "failed"
        ? Math.min(previous?.failedCell ?? Infinity, index + 1)
        : previous?.failedCell;
    const firstFailure =
      result.status === "failed" && index + 1 === failedCell && source.cell !== undefined
        ? { path: source.path, cell: source.cell, generation: request.generation }
        : previous?.firstFailure;
    const notRun =
      (previous?.notRun ?? 0) +
      (result.status === "cancelled" && result.startedAt === null ? 1 : 0);
    const status =
      failedCell !== undefined
        ? "failed"
        : result.status === "lost" || previous?.status === "lost"
          ? "lost"
          : result.status === "cancelled" || previous?.status === "cancelled"
            ? "cancelled"
            : "succeeded";
    const summary = {
      id,
      mode,
      count,
      status,
      ...(failedCell === undefined ? {} : { failedCell }),
      ...(firstFailure === undefined ? {} : { firstFailure }),
      ...(notRun === 0 ? {} : { notRun }),
    } satisfies ComputeNotebookBatchSummary;
    if (remaining > 0) {
      live.notebookBatches.set(id, { remaining, summary });
      // A partial submission may leave a group whose later cells were never admitted.
      if (live.notebookBatches.size > MAXIMUM_PENDING_COMPUTE_EXECUTIONS)
        live.notebookBatches.delete(live.notebookBatches.keys().next().value!);
      return;
    }
    live.notebookBatches.delete(id);
    const current = yield* Ref.get(live.recordRef);
    const next = { ...current, lastNotebookBatch: summary };
    yield* Ref.set(live.recordRef, next);
    yield* publishSession(next);
  });

  const setExecutionStatusEffect = Effect.fn("ComputeSessionService.setExecutionStatus")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
    next: ComputeExecutionStatus,
    change: (result: ComputeExecutionResultRecord) => ComputeExecutionResultRecord,
  ) {
    const existing = (yield* Ref.get(live.pendingRef)).get(executionId);
    if (existing === undefined || existing.result === null) return null;
    const status = yield* transitionComputeExecutionStatus(existing.result.status, next).pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("compute execution report ignored", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          executionId,
          message: cause.message,
        }),
      ),
      Effect.orElseSucceed(() => null),
    );
    if (status === null) return null;
    const observedAt = yield* nowIso;
    const terminal = TERMINAL_COMPUTE_EXECUTION_STATUSES.has(status);
    const result = change({
      ...existing.result,
      status,
      outcome:
        status === "succeeded" || status === "failed" || status === "cancelled"
          ? status
          : existing.result.outcome,
      queuePosition: status === "queued" ? existing.result.queuePosition : null,
      startedAt:
        status === "running" && existing.result.startedAt === null
          ? observedAt
          : existing.result.startedAt,
      finishedAt: terminal ? observedAt : existing.result.finishedAt,
    });
    const execution: ComputeExecutionRecord = { request: existing.request, result };
    yield* persistResult(operation, live, result);
    yield* Ref.update(live.pendingRef, (map) => {
      const updated = new Map(map);
      if (terminal) updated.delete(executionId);
      else updated.set(executionId, execution);
      return updated;
    });
    yield* publishExecution(live, execution);
    if (terminal) yield* noteNotebookCellEnded(live, execution);
    if (terminal && live.startRequest.runOnce?.executionId === executionId) {
      yield* Deferred.succeed(live.runOnceDone, undefined);
    }
    return execution;
  });

  const setExecutionStatus = (
    operation: ComputeOperation,
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
    next: ComputeExecutionStatus,
    change: (result: ComputeExecutionResultRecord) => ComputeExecutionResultRecord = (result) =>
      result,
  ) => setExecutionStatusEffect(operation, live, executionId, next, change);

  /**
   * Queue position is a current view, not history, and is null after restart. Rewriting every
   * queued result on each cancellation would add cost without durable meaning.
   */
  const republishQueuePositions = Effect.fn("ComputeSessionService.republishQueuePositions")(
    function* (live: LiveComputeSession) {
      const queue = yield* Ref.get(live.queueRef);
      const positions = new Map(
        computeQueueEntries(queue).map((entry) => [entry.executionId, entry.position] as const),
      );
      const pending = yield* Ref.get(live.pendingRef);
      const updated = new Map(pending);
      const changed: Array<ComputeExecutionRecord> = [];
      for (const [executionId, execution] of pending) {
        if (execution.result?.status !== "queued" || execution.result.queuePosition === null)
          continue;
        const position = positions.get(executionId) ?? null;
        if (execution.result.queuePosition === position) continue;
        const next: ComputeExecutionRecord = {
          request: execution.request,
          result: { ...execution.result, queuePosition: position },
        };
        updated.set(executionId, next);
        changed.push(next);
      }
      if (changed.length === 0) return;
      yield* Ref.set(live.pendingRef, updated);
      yield* Effect.forEach(changed, (execution) => publishExecution(live, execution), {
        discard: true,
      });
    },
  );

  /** A notebook stops at the first cell that did not succeed; later cells depend on it. */
  const cancelQueuedNotebookCells = Effect.fn("ComputeSessionService.cancelQueuedNotebookCells")(
    function* (live: LiveComputeSession, source: ComputeExecutionSource) {
      if (source._tag !== "document" || source.cell === undefined) return;
      const pending = yield* Ref.get(live.pendingRef);
      for (const executionId of (yield* Ref.get(live.queueRef)).pending) {
        const queued = pending.get(executionId)?.request.source;
        if (queued?._tag !== "document" || queued.cell === undefined) continue;
        if (queued.path !== source.path) continue;
        yield* Ref.update(
          live.queueRef,
          (queue) => cancelComputeExecution(queue, executionId).state,
        );
        yield* setExecutionStatus("submit", live, executionId, "cancelled");
        yield* appendJournal("submit", live, "execution-cancelled", null, executionId);
      }
    },
  );

  /** Brings the session record back in line with the queue after it moves. */
  const syncQueueCounters = Effect.fn("ComputeSessionService.syncQueueCounters")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    durable = true,
  ) {
    const queue = yield* Ref.get(live.queueRef);
    const current = yield* Ref.get(live.recordRef);
    const lastActivityAt = yield* nowIso;
    const record: ComputeSessionRecord = {
      ...current,
      activity: queue.active === null ? "idle" : "busy",
      activeExecutionId: queue.active,
      pendingCount: queue.pending.length,
      lastActivityAt,
    };
    if (durable) yield* persistSession(operation, record);
    yield* Ref.set(live.recordRef, record);
    yield* publishSession(record);
    yield* republishQueuePositions(live);
    return record;
  });

  const completePendingReady = Effect.fn("ComputeSessionService.completePendingReady")(function* (
    live: LiveComputeSession,
    record: ComputeSessionRecord,
  ) {
    const ready = yield* Ref.getAndSet(live.readyRef, null);
    if (ready !== null) yield* Deferred.succeed(ready, record);
  });

  const failPendingReady = Effect.fn("ComputeSessionService.failPendingReady")(function* (
    live: LiveComputeSession,
    error: ComputeOperationError,
  ) {
    const ready = yield* Ref.getAndSet(live.readyRef, null);
    if (ready !== null) yield* Deferred.fail(ready, error);
  });

  const appendOutputs = (
    live: LiveComputeSession,
    executionId: ComputeExecutionId | null,
    outputs: ReadonlyArray<ComputeOutput>,
  ) =>
    store
      .appendOutputs({
        projectId: live.projectId,
        sessionId: live.sessionId,
        executionId,
        outputs,
      })
      .pipe(Effect.mapError(persistenceError("outputs", "Unable to record compute output.")));

  const readBudgets = Effect.fn("ComputeSessionService.readBudgets")(function* (
    live: LiveComputeSession,
    executionId: ComputeExecutionId | null,
  ) {
    const spent = yield* Ref.get(live.sessionOutputRef);
    const session: OutputBudget = {
      bytes: spent.bytes,
      truncated: spent.truncated,
      ceiling: options.maximumSessionOutputBytes,
    };
    if (executionId === null) return { session, execution: null } satisfies OutputBudgets;
    const execution =
      (yield* Ref.get(live.pendingRef)).get(executionId) ??
      (yield* store
        .loadExecution(live.projectId, live.sessionId, executionId)
        .pipe(Effect.mapError(persistenceError("outputs", "Unable to read output ownership."))));
    if (execution === null || execution === undefined || execution.result === null) return null;
    return {
      session,
      execution: {
        bytes: execution.result.outputBytes,
        truncated: execution.result.truncated,
        ceiling: options.maximumExecutionOutputBytes,
      },
    } satisfies OutputBudgets;
  });

  const chargeSessionOutput = (live: LiveComputeSession, bytes: number, truncated: boolean) =>
    Ref.update(live.sessionOutputRef, (session) => ({
      bytes: session.bytes + bytes,
      truncated: session.truncated || truncated,
    }));

  /**
   * Append-only output.ndjson is durable truth; update result counters on status changes instead of
   * replacing a file per line. Recovery recounts in-flight transcripts because only those counters
   * may lag.
   */
  const chargeBudget = Effect.fn("ComputeSessionService.chargeBudget")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    executionId: ComputeExecutionId | null,
    bytes: number,
    count: number,
    imageCount: number,
    truncated: TruncatedScopes,
  ) {
    // Every byte kept counts against the session, whether or not an execution
    // claimed it. The session's counter is the only one that spans them.
    yield* chargeSessionOutput(live, bytes, truncated.session);
    if (executionId === null) return;
    const pending = yield* Ref.get(live.pendingRef);
    const wasPending = pending.has(executionId);
    const existing =
      pending.get(executionId) ??
      (yield* store
        .loadExecution(live.projectId, live.sessionId, executionId)
        .pipe(Effect.mapError(persistenceError(operation, "Unable to read output ownership."))));
    if (existing === null || existing === undefined || existing.result === null) return;
    const result: ComputeExecutionResultRecord = {
      ...existing.result,
      outputCount: existing.result.outputCount + count,
      imageCount: existing.result.imageCount + imageCount,
      outputBytes: existing.result.outputBytes + bytes,
      truncated: existing.result.truncated || truncated.execution,
    };
    if (wasPending) {
      yield* Ref.update(live.pendingRef, (map) =>
        new Map(map).set(executionId, { request: existing.request, result }),
      );
    }
    // Saying the transcript is incomplete is worth a write of its own; the
    // counters alone are not, and ride along with the next status change.
    if (!wasPending || (truncated.execution && !existing.result.truncated)) {
      yield* persistResult(operation, live, result);
      yield* publishExecution(live, { request: existing.request, result });
    }
  });

  /**
   * Use the refused output's sequence for its truncation marker: one product owns that transcript
   * position. Drop later output in that execution without repeated markers.
   */
  const truncationMarker = (
    output: ComputeOutput,
    scope: "execution" | "session",
    ceiling: number,
  ): ComputeOutput => ({
    _tag: "system",
    sequence: output.sequence,
    observedAt: output.observedAt,
    event: "output-truncated",
    detail: shortText(
      scope === "execution"
        ? `Output stopped being kept after ${ceiling} bytes. The execution carried on; the rest of its output was not retained.`
        : `This session stopped keeping output after ${ceiling} bytes in total. The code carried on; nothing further was retained.`,
    ),
  });

  /**
   * The session's ceiling rolls: the oldest finished runs give up their output, so the newest always
   * has room. A notebook run gives way only once its notebook has taken its results.
   */
  const reclaimSessionOutput = Effect.fn("ComputeSessionService.reclaimSessionOutput")(function* (
    live: LiveComputeSession,
    running: ComputeExecutionId | null,
    needed: number,
  ) {
    const executions = yield* store
      .loadExecutions(live.projectId, live.sessionId)
      .pipe(Effect.mapError(persistenceError("outputs", "Unable to read output ownership.")));
    const oldestFirst = executions.toSorted((left, right) =>
      left.request.submittedAt.localeCompare(right.request.submittedAt),
    );
    // Freeing a little more than asked keeps this from running for every line of output.
    const target = Math.max(needed, Math.floor(options.maximumSessionOutputBytes / 4));
    let freed = 0;
    for (const execution of oldestFirst) {
      if (freed >= target) break;
      const { request, result } = execution;
      if (
        result === null ||
        result.outputCount === 0 ||
        (result.truncated && result.outputCount === 1) ||
        request.executionId === running ||
        unrecordedRuns.has(runKey(live.sessionId, request.executionId)) ||
        !TERMINAL_COMPUTE_EXECUTION_STATUSES.has(result.status)
      )
        continue;
      yield* store
        .removeExecutionOutputs(live.projectId, live.sessionId, request.executionId)
        .pipe(Effect.mapError(persistenceError("outputs", "Unable to make room for new output.")));
      const marker: ComputeOutput = {
        _tag: "system",
        sequence: 0,
        observedAt: yield* nowIso,
        event: "output-truncated",
        detail: "This run's output was removed to make room for newer runs.",
      };
      yield* appendOutputs(live, request.executionId, [marker]);
      const trimmed: ComputeExecutionResultRecord = {
        ...result,
        outputCount: 1,
        imageCount: 0,
        outputBytes: computeOutputByteLength(marker),
        truncated: true,
      };
      yield* persistResult("outputs", live, trimmed);
      yield* publishExecution(live, { request, result: trimmed }, "storage");
      freed += result.outputBytes;
    }
    yield* Ref.update(live.sessionOutputRef, (session) => ({
      ...session,
      bytes: Math.max(0, session.bytes - freed),
    }));
    return freed >= needed;
  });

  const persistOutput = Effect.fn("ComputeSessionService.persistOutput")(function* (
    live: LiveComputeSession,
    event: Extract<ComputeTransportEvent, { readonly _tag: "output" }>,
  ) {
    const record = yield* Ref.get(live.recordRef);
    // Output minted by a namespace that has been replaced belongs to nothing
    // a client is looking at.
    if (event.generation !== record.generation)
      return { retained: false, reason: "observation-unavailable" as const };
    const executionId = event.requestId === null ? null : ComputeExecutionId.make(event.requestId);
    const budgets = yield* readBudgets(live, executionId);
    if (budgets === null) return { retained: false, reason: "observation-unavailable" as const };
    // A transcript that has already said it is incomplete says it once;
    // everything after the marker is dropped in silence.
    const silenced = budgets.execution?.truncated ?? budgets.session.truncated;
    if (silenced) return { retained: false, reason: "output-limit" as const };
    const size = computeOutputByteLength(event.output);
    const overSession = budgets.session.bytes + size - budgets.session.ceiling;
    const crossed =
      budgets.execution !== null && budgets.execution.bytes + size > budgets.execution.ceiling
        ? { scope: "execution" as const, ceiling: budgets.execution.ceiling }
        : overSession > 0 && !(yield* reclaimSessionOutput(live, executionId, overSession))
          ? { scope: "session" as const, ceiling: budgets.session.ceiling }
          : null;
    if (crossed !== null) {
      const marker = truncationMarker(event.output, crossed.scope, crossed.ceiling);
      yield* appendOutputs(live, executionId, [marker]);
      // A full session has also cut this execution's transcript short, so
      // both are marked. A full execution has not filled the session.
      yield* chargeBudget("outputs", live, executionId, computeOutputByteLength(marker), 1, 0, {
        execution: true,
        session: crossed.scope === "session",
      });
      yield* publishOutputs(live, executionId, [marker]);
      return { retained: false, reason: "output-limit" as const };
    }
    // Missing or refused bytes must produce the same visible loss marker as a ceiling, even when
    // an internal transport supplied the invalid image.
    const recordInvalidOutput = Effect.gen(function* () {
      const scope = budgets.execution === null ? "session" : "execution";
      const ceiling =
        budgets.execution === null ? budgets.session.ceiling : budgets.execution.ceiling;
      const marker = truncationMarker(event.output, scope, ceiling);
      yield* appendOutputs(live, executionId, [marker]);
      yield* chargeBudget("outputs", live, executionId, computeOutputByteLength(marker), 1, 0, {
        execution: executionId !== null,
        session: executionId === null,
      });
      yield* publishOutputs(live, executionId, [marker]);
    });
    // Store image bytes before their transcript reference.
    if (event.output._tag === "image") {
      const carried = event.image;
      if (carried === null) {
        yield* Effect.logWarning("compute output image arrived without bytes", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          executionId,
          contentHash: event.output.contentHash,
        });
        yield* recordInvalidOutput;
        return { retained: false, reason: "missing-resource" as const };
      }
      yield* store
        .writeOutputImage({
          projectId: live.projectId,
          sessionId: live.sessionId,
          executionId,
          contentHash: event.output.contentHash,
          mediaType: event.output.mediaType,
          bytes: carried.bytes,
        })
        .pipe(Effect.mapError(persistenceError("outputs", "Unable to record an output image.")));
    }
    if (
      event.output._tag === "display-data" ||
      event.output._tag === "execute-result" ||
      event.output._tag === "display-update"
    ) {
      const expected = event.output.bundle.representations.flatMap((representation) =>
        representation.data._tag === "resource"
          ? [
              {
                mediaType: representation.mediaType,
                contentHash: representation.data.contentHash,
                byteLength: representation.data.byteLength,
              },
            ]
          : [],
      );
      const carried = new Map(
        event.resources.map((resource) => [
          `${resource.mediaType}\0${resource.contentHash}`,
          resource,
        ]),
      );
      const complete =
        carried.size === event.resources.length &&
        carried.size === expected.length &&
        expected.every((resource) => {
          const candidate = carried.get(`${resource.mediaType}\0${resource.contentHash}`);
          return candidate !== undefined && candidate.bytes.byteLength === resource.byteLength;
        });
      if (!complete) {
        yield* Effect.logWarning("compute representation resources did not match their bundle", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          executionId,
          expected: expected.length,
          carried: event.resources.length,
        });
        yield* recordInvalidOutput;
        return { retained: false, reason: "resource-mismatch" as const };
      }
      for (const resource of event.resources) {
        yield* store
          .writeOutputResource({
            projectId: live.projectId,
            sessionId: live.sessionId,
            executionId,
            mediaType: resource.mediaType,
            contentHash: resource.contentHash,
            bytes: resource.bytes,
          })
          .pipe(
            Effect.mapError(
              persistenceError("outputs", "Unable to record a rich output resource."),
            ),
          );
      }
    } else if (event.resources.length > 0) {
      return yield* persistenceError(
        "outputs",
        "A transport attached rich resources to an output that cannot name them.",
      )(new Error("Unexpected compute output resources."));
    }
    yield* appendOutputs(live, executionId, [event.output]);
    const richImageCount =
      (event.output._tag === "display-data" || event.output._tag === "execute-result") &&
      event.output.bundle.representations.some(
        (representation) =>
          representation.mediaType === "image/png" || representation.mediaType === "image/svg+xml",
      )
        ? 1
        : 0;
    yield* chargeBudget(
      "outputs",
      live,
      executionId,
      size,
      1,
      event.output._tag === "image" ? 1 : richImageCount,
      {
        execution: false,
        session: false,
      },
    );
    yield* publishOutputs(live, executionId, [event.output]);
    return { retained: true };
  });

  const applyOutput = Effect.fn("ComputeSessionService.applyOutput")(function* (
    live: LiveComputeSession,
    event: Extract<ComputeTransportEvent, { readonly _tag: "output" }>,
  ) {
    const output = event.output;
    const rich =
      output._tag === "image" ||
      ((output._tag === "display-data" ||
        output._tag === "execute-result" ||
        output._tag === "display-update") &&
        output.bundle.representations.some(
          (representation) => representation.mediaType !== "text/plain",
        ));
    if (!rich || event.requestId === null)
      return yield* persistOutput(live, event).pipe(Effect.map((receipt) => receipt.retained));
    const record = yield* Ref.get(live.recordRef);
    if (event.generation !== record.generation)
      return yield* persistOutput(live, event).pipe(Effect.map((receipt) => receipt.retained));
    const key = analyticsExecutionKey(live, event.requestId, event.generation);
    return yield* persistOutput(live, event).pipe(
      Effect.onExit((exit) =>
        observeComputeOutputs({
          key,
          phase: "output",
          retained: Exit.isSuccess(exit) && exit.value.retained,
          ...(Exit.isSuccess(exit)
            ? "reason" in exit.value
              ? { reason: exit.value.reason }
              : {}
            : { reason: "persistence-failed" as const }),
        }),
      ),
      Effect.map((receipt) => receipt.retained),
    );
  });

  /**
   * File changes observed during execution do not prove producer attribution; retain project-file
   * origin separately from runtime displays. The Scient observer decides which reported or
   * watched files may be read; a runtime's write report is a list of candidates, not authority.
   */
  const collectProjectOutputs = Effect.fn("ComputeSessionService.collectProjectOutputs")(function* (
    live: LiveComputeSession,
    event: Extract<ComputeTransportEvent, { readonly _tag: "completed" }>,
  ) {
    const executionId = ComputeExecutionId.make(event.requestId);
    const observations = yield* Ref.get(live.projectOutputObservationsRef);
    const observation = observations.get(executionId);
    if (observation === undefined) return;
    yield* Ref.set(
      live.projectOutputObservationsRef,
      new Map([...observations].filter(([candidate]) => candidate !== executionId)),
    );
    const budgets = yield* readBudgets(live, executionId);
    if (budgets === null || budgets.execution === null) return;
    const maximumBytes = Math.max(
      0,
      Math.min(
        budgets.execution.ceiling - budgets.execution.bytes,
        budgets.session.ceiling - budgets.session.bytes,
      ),
    );
    const pending = yield* Ref.get(live.pendingRef);
    const source = pending.get(executionId)?.request.source;
    const preferFileScan =
      source?._tag === "document" &&
      source.cell !== undefined &&
      (yield* Ref.get(live.queueRef)).pending.some((id) => {
        const next = pending.get(id)?.request.source;
        return next?._tag === "document" && next.cell !== undefined && next.path === source.path;
      });
    const includeWrittenFiles =
      source?._tag === "document" &&
      source.origin === "file" &&
      pending.get(executionId)?.request.actor !== undefined;
    const collection = yield* live.projectOutputs
      .collect(observation, { maximumBytes, preferFileScan, includeWrittenFiles }, event.writes)
      .pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? observeComputeOutputs({
                key: analyticsExecutionKey(live, event.requestId, event.generation),
                phase: "coverage",
                capture: {
                  coverage: "unavailable",
                  coverageReason: "observation-unavailable",
                  rejectedCount: 0,
                },
              })
            : Effect.void,
        ),
      );
    yield* observeComputeOutputs({
      key: analyticsExecutionKey(live, event.requestId, event.generation),
      phase: "coverage",
      capture: collection.capture ?? {
        coverage: collection.warnings.length > 0 ? "unavailable" : "complete",
        ...(collection.warnings.length > 0
          ? { coverageReason: "observation-unavailable" as const }
          : {}),
        rejectedCount: 0,
      },
    });
    for (const image of collection.images) {
      yield* applyOutput(live, {
        _tag: "output",
        requestId: event.requestId,
        generation: event.generation,
        output: {
          _tag: "image",
          sequence: event.sequence,
          observedAt: event.observedAt,
          mediaType: image.mediaType,
          contentHash: image.contentHash,
          byteLength: image.bytes.byteLength,
          width: image.width,
          height: image.height,
          origin: {
            _tag: "project-file",
            path: image.relativePath,
            revision: image.contentHash,
          },
        },
        image: { bytes: image.bytes },
        resources: [],
      });
    }
    for (const warning of collection.warnings) {
      yield* applyOutput(live, {
        _tag: "output",
        requestId: event.requestId,
        generation: event.generation,
        output: {
          _tag: "system",
          sequence: event.sequence,
          observedAt: event.observedAt,
          event: "runtime-warning",
          detail: shortText(warning),
        },
        image: null,
        resources: [],
      });
    }
    return { writtenFiles: collection.writtenFiles, changedFiles: collection.changedFiles };
  });

  const recordDiagnostics = Effect.fn("ComputeSessionService.recordDiagnostics")(function* (
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
    diagnostics: ReadonlyArray<ComputeDiagnostic>,
  ) {
    const pending = yield* Ref.get(live.pendingRef);
    const wasPending = pending.has(executionId);
    const existing =
      pending.get(executionId) ??
      (yield* store
        .loadExecution(live.projectId, live.sessionId, executionId)
        .pipe(
          Effect.mapError(persistenceError("outputs", "Unable to read diagnostic ownership.")),
        ));
    if (existing === null || existing === undefined || existing.result === null) return;
    const first = diagnostics[0];
    const result: ComputeExecutionResultRecord = {
      ...existing.result,
      // Bounded by the schema at 64: the first errors are the ones that
      // explain the failure, and a runtime that reports thousands is telling
      // a client nothing more.
      diagnostics: [...existing.result.diagnostics, ...diagnostics].slice(0, 64),
      failureReason:
        existing.result.failureReason ??
        (first === undefined ? null : shortText(`${first.errorName}: ${first.message}`)),
    };
    if (wasPending) {
      yield* Ref.update(live.pendingRef, (map) =>
        new Map(map).set(executionId, { request: existing.request, result }),
      );
    }
    yield* persistResult("outputs", live, result);
    yield* publishExecution(live, { request: existing.request, result });
  });

  /** Moves the queue forward under the session lease and says what to send. */
  const takeNextDispatch = Effect.fn("ComputeSessionService.takeNextDispatch")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
  ) {
    const record = yield* Ref.get(live.recordRef);
    // A session that is still starting may hold a queue -- a user is allowed
    // to type ahead of a kernel -- but nothing is sent until it is ready.
    if (record.status !== "ready") return null;
    const queue = yield* Ref.get(live.queueRef);
    const advanced = startNextComputeExecution(queue);
    if (advanced.started === null) return null;
    const executionId = advanced.started;
    const execution = (yield* Ref.get(live.pendingRef)).get(executionId);
    if (execution === undefined || execution.result === null) {
      yield* Ref.set(live.queueRef, finishComputeExecution(advanced.state, executionId));
      return null;
    }
    yield* Ref.set(live.queueRef, advanced.state);
    yield* setExecutionStatus(operation, live, executionId, "submitting");
    // Batch cell receipts are already durable. Recovery derives queue state from those receipts.
    const batchCell =
      execution.request.source._tag === "document" &&
      execution.request.source.cell !== undefined &&
      execution.result.queuePosition === null;
    yield* syncQueueCounters(operation, live, !batchCell);
    if (execution.request.source._tag === "document") {
      const source = execution.request.source;
      // Keep provenance after completion, not the full submitted code. Old
      // functions can still fail; evicted entries must produce no guessed link.
      yield* Ref.update(live.executionSourcesRef, (previous) =>
        recordExecutionSource(
          previous,
          executionId,
          {
            relativePath: source.path,
            startLine: source.range?.startLine ?? 0,
            lineCount: execution.request.code.split("\n").length,
          },
          maximumExecutionSources,
        ),
      );
    }
    return {
      executionId,
      generation: record.generation,
      code: execution.request.code,
      ...(execution.request.source._tag === "console"
        ? {}
        : {
            sourceContext: {
              kind: execution.request.source.origin,
              filePath: execution.request.source.path,
              sourceBytesHash: execution.request.codeHash,
              ...(execution.request.source.revision === null
                ? {}
                : {
                    sourceRevision: execution.request.source.revision,
                  }),
              saved: execution.request.source.bufferState === "saved",
              ...execution.request.source.range,
            },
          }),
    } satisfies ComputeDispatch;
  });

  const failDispatch = Effect.fn("ComputeSessionService.failDispatch")(function* (
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
    message: string,
  ) {
    yield* Ref.update(live.projectOutputObservationsRef, (observations) => {
      const next = new Map(observations);
      next.delete(executionId);
      return next;
    });
    const failed = yield* setExecutionStatus("submit", live, executionId, "failed", (result) => ({
      ...result,
      failureReason: shortText(message),
    }));
    if (failed === null) return null;
    yield* Ref.update(live.queueRef, (queue) => finishComputeExecution(queue, executionId));
    yield* cancelQueuedNotebookCells(live, failed.request.source);
    // A refused send has no completion event to advance the remaining work.
    const next = yield* takeNextDispatch("submit", live);
    if (next === null) yield* syncQueueCounters("submit", live);
    return next;
  });

  /** The short send lease orders wire admission against stop/restart, not result delivery. */
  const dispatch = (
    live: LiveComputeSession,
    next: ComputeDispatch | null,
  ): Effect.Effect<void, ComputeOperationError> =>
    next === null
      ? Effect.void
      : live.dispatchLock
          .withPermits(1)(
            Effect.gen(function* () {
              const record = yield* Ref.get(live.recordRef);
              const execution = (yield* Ref.get(live.pendingRef)).get(next.executionId);
              if (
                record.status !== "ready" ||
                record.generation !== next.generation ||
                execution?.result?.status !== "submitting"
              )
                return;
              const observation = yield* live.projectOutputs.begin;
              yield* Ref.update(live.projectOutputObservationsRef, (observations) =>
                new Map(observations).set(next.executionId, observation),
              );
              const channel = yield* channelFor(live, "submit");
              if (live.workspaceReceipt) yield* live.workspaceReceipt.assertCurrent;
              yield* channel
                .execute({
                  requestId: ComputeRequestId.make(next.executionId),
                  expectedGeneration: next.generation,
                  code: next.code,
                  ...(next.sourceContext === undefined
                    ? {}
                    : { sourceContext: next.sourceContext }),
                })
                .pipe(
                  Effect.timeoutOrElse({
                    duration: "5 seconds",
                    orElse: () =>
                      endSessionUnderLease(live, ADMISSION_TIMEOUT_REASON).pipe(
                        Effect.ensuring(closeRuntimeScope(live).pipe(Effect.orDie)),
                        Effect.andThen(
                          Effect.fail(
                            computeError(
                              "submit",
                              "transport-failed",
                              "The runtime did not acknowledge execution admission.",
                            ),
                          ),
                        ),
                      ),
                  }),
                );
            }).pipe(
              Effect.as(null),
              Effect.catch((cause) =>
                cause._tag === "ComputeOperationError" && cause.reason === "workspace-changed"
                  ? endSessionUnderLease(live, cause.message).pipe(
                      Effect.andThen(retireLiveSession(live)),
                      Effect.as(null),
                    )
                  : live.mutation.withPermits(1)(
                      failDispatch(live, next.executionId, cause.message),
                    ),
              ),
            ),
          )
          .pipe(Effect.flatMap((following) => dispatch(live, following)));

  const advanceQueue = (operation: ComputeOperation, live: LiveComputeSession) =>
    live.mutation
      .withPermits(1)(takeNextDispatch(operation, live))
      .pipe(Effect.flatMap((next) => dispatch(live, next)));

  /**
   * Empties the queue. Whatever was running ends as `activeStatus`; everything
   * waiting is cancelled, because it never reached the runtime at all.
   */
  const cancelEverything = Effect.fn("ComputeSessionService.cancelEverything")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    reason: string,
    activeStatus: "lost" | "cancelled",
  ) {
    const drained = drainComputeQueue(yield* Ref.get(live.queueRef));
    yield* Ref.set(live.queueRef, drained.state);
    yield* Ref.set(live.projectOutputObservationsRef, new Map());
    // Restart already drained the admission queue while its active request
    // awaits acknowledgement. Pending records, not the queue, own unsettled work.
    for (const [executionId, execution] of yield* Ref.get(live.pendingRef)) {
      yield* setExecutionStatus(
        operation,
        live,
        executionId,
        execution.result?.status === "queued" ? "cancelled" : activeStatus,
        (result) => ({ ...result, failureReason: result.failureReason ?? shortText(reason) }),
      );
      yield* appendJournal(operation, live, "execution-cancelled", reason, executionId);
    }
  });

  /** A start's error, marked with the step that failed and whose runtime it was. */
  const startError = (
    live: LiveComputeSession,
    mark: ComputeFailureMark,
    reason: ComputeOperationError["reason"],
    message: string,
    cause?: unknown,
  ) =>
    markComputeFailure(computeError("start", reason, message, cause), {
      languageId: live.startRequest.languageId,
      managed: live.chosenRuntime?.source === "managed",
      ...(live.chosenRuntime === undefined ? {} : { runtime: live.chosenRuntime }),
      ...live.startChoice,
      ...mark,
    });

  /** Keeps why a start failed, for its session's telemetry, its run's and the tool that asked. */
  const noteFailedStart = (live: LiveComputeSession, error: ComputeOperationError) => {
    live.startFailure = computeStartFailure(error);
    rememberFailedStart(live.sessionId, error);
  };

  /**
   * The first terminal lease winner settles once. An end during requested Stop is stopped; every
   * other unexpected end is lost. Later transport/command paths must observe the terminal record
   * and leave it unchanged.
   */
  const endSession = Effect.fn("ComputeSessionService.endSession")(
    function* (live: LiveComputeSession, reason: string) {
      const current = yield* Ref.get(live.recordRef);
      if (TERMINAL_COMPUTE_SESSION_STATUSES.has(current.status)) return current;
      const stopping = current.status === "stopping";
      const unready = startError(
        live,
        {
          step: "handshake",
          ...(reason === PERSISTENCE_FAILED_REASON ? { attribution: STORAGE_FAILURE } : {}),
        },
        stopping ? "session-terminal" : "transport-failed",
        shortText(reason),
      );
      // A runtime that ends before it is ready is a failed start, for the session and its run alike.
      if (current.status === "starting" && live.startFailure === undefined)
        noteFailedStart(live, unready);
      yield* cancelEverything("stop", live, reason, stopping ? "cancelled" : "lost");
      const settled = yield* Ref.get(live.recordRef);
      const storage = yield* measureStorage(live, settled.storage);
      const observedAt = yield* nowIso;
      const status = yield* transitionComputeSessionStatus(
        settled.status,
        stopping ? "stopped" : "lost",
      ).pipe(Effect.orDie);
      const record: ComputeSessionRecord = {
        ...settled,
        status,
        activity: "idle",
        activeExecutionId: null,
        pendingCount: 0,
        storage,
        lastActivityAt: observedAt,
        closedAt: observedAt,
        lostReason: stopping ? (live.closeReason ?? settled.lostReason) : shortText(reason),
      };
      yield* persistSession("stop", record);
      yield* appendJournal(
        "stop",
        live,
        stopping ? "session-stopped" : "session-lost",
        stopping ? null : reason,
        null,
      );
      yield* Ref.set(live.recordRef, record);
      yield* publishSession(record);
      yield* failPendingReady(live, unready);
      return record;
    },
    (effect, live, reason) =>
      // An end that cannot be saved is still reported; saving it later reports nothing more.
      effect.pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            const record = yield* Ref.get(live.recordRef);
            if (TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status)) return;
            yield* observeSessionRecord({
              ...record,
              status: record.status === "stopping" ? "stopped" : "lost",
              closedAt: yield* nowIso,
              lostReason: shortText(reason),
            });
          }),
        ),
      ),
  );

  const endSessionUnderLease = (live: LiveComputeSession, reason: string) =>
    live.mutation.withPermits(1)(endSession(live, reason));

  const closeRuntimeScope = Effect.fn("ComputeSessionService.closeRuntimeScope")(function* (
    live: LiveComputeSession,
  ) {
    if (live.cleanup !== null) return yield* Deferred.await(live.cleanup);
    const completion = Deferred.makeUnsafe<void, ComputeOperationError>();
    live.cleanup = completion;
    yield* Deferred.complete(
      completion,
      Scope.close(live.scope, Exit.void).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const error = computeError(
              "stop",
              "transport-failed",
              "Runtime cleanup failed. Its host reservation is retained; shutdown could not be confirmed.",
              cause,
            );
            yield* live.mutation.withPermits(1)(
              Effect.gen(function* () {
                const record = { ...(yield* Ref.get(live.recordRef)), lostReason: error.message };
                yield* persistSession("stop", record);
                yield* Ref.set(live.recordRef, record);
                yield* publishSession(record);
              }),
            );
            return yield* error;
          }),
        ),
      ),
    );
    return yield* Deferred.await(completion);
  }, Effect.uninterruptible);

  const failClosedOnPersistenceError = (live: LiveComputeSession, error: ComputeOperationError) =>
    error.reason !== "persistence-failed"
      ? Effect.void
      : endSessionUnderLease(live, PERSISTENCE_FAILED_REASON).pipe(
          Effect.ensuring(closeRuntimeScope(live).pipe(Effect.orDie)),
          Effect.ignore,
        );

  const retireLiveSession = Effect.fn("ComputeSessionService.retireLiveSession")(
    function* (live: LiveComputeSession) {
      // Keep ownership until physical cleanup finishes, including failed startup.
      // Removal and tab-close acknowledgement must not race a still-live process.
      yield* closeRuntimeScope(live);
      yield* endSessionUnderLease(live, TRANSPORT_CLOSED_REASON);
      yield* live.releaseWorkspace;
      yield* failPendingReady(
        live,
        computeError("start", "transport-failed", TRANSPORT_CLOSED_REASON),
      );
      yield* Ref.update(sessionsRef, (sessions) => {
        const next = new Map(sessions);
        const key = sessionKey(live.projectId, live.sessionId);
        if (next.get(key) === live) next.delete(key);
        return next;
      });
      yield* live.releaseCapacity;
    },
    (effect, live: LiveComputeSession) =>
      effect.pipe(
        Effect.tapCause((cause) =>
          Effect.logError("compute session retirement failed", {
            projectId: live.projectId,
            sessionId: live.sessionId,
            cause,
          }),
        ),
      ),
  );

  const applyEvent = Effect.fn("ComputeSessionService.applyEvent")(function* (
    live: LiveComputeSession,
    event: ComputeTransportEvent,
  ): Effect.fn.Return<boolean, ComputeOperationError> {
    const current = yield* Ref.get(live.recordRef);
    if (current.status === "stopping" || TERMINAL_COMPUTE_SESSION_STATUSES.has(current.status))
      return false;
    switch (event._tag) {
      case "ready": {
        const missing = missingComputeCapabilities(event.capabilities);
        if (missing.length > 0) {
          // Refusing here is better than discovering it from a stop button
          // that does nothing.
          const unsupported = startError(
            live,
            { step: "handshake" },
            "capability-missing",
            `This ${live.adapter.languageId} runtime cannot ${missing.join(", ")}, which a session needs.`,
          );
          noteFailedStart(live, unsupported);
          yield* setSessionStatus("start", live, "failed", (record) => ({
            ...record,
            identity: event.runtime,
          }));
          yield* appendJournal(
            "start",
            live,
            "session-failed",
            `The runtime cannot ${missing.join(", ")}.`,
            null,
          );
          yield* failPendingReady(live, unsupported);
          return false;
        }
        yield* Ref.set(live.capabilitiesRef, new Set(event.capabilities));
        if (event.packageEvidence !== undefined) live.packageEvidence = event.packageEvidence;
        const record = yield* setSessionStatus("start", live, "ready", (current) => ({
          ...current,
          identity: event.runtime,
        }));
        yield* appendJournal("start", live, "session-ready", null, null);
        yield* completePendingReady(live, record);
        return true;
      }
      case "accepted": {
        const record = yield* Ref.get(live.recordRef);
        if (event.generation !== record.generation) return false;
        const executionId = ComputeExecutionId.make(event.requestId);
        yield* setExecutionStatus("submit", live, executionId, "running");
        yield* appendJournal("submit", live, "execution-started", null, executionId);
        return false;
      }
      case "output": {
        yield* applyOutput(live, event);
        return false;
      }
      case "runtime-error": {
        const record = yield* Ref.get(live.recordRef);
        if (event.generation !== record.generation) return false;
        const executionId =
          event.requestId === null ? null : ComputeExecutionId.make(event.requestId);
        const execution =
          executionId === null ? undefined : (yield* Ref.get(live.pendingRef)).get(executionId);
        const source = execution?.request.source;
        const diagnostics = live.adapter.normalizeDiagnostic(event.report, {
          projectRoot: live.workingDirectory,
          executionSources: yield* Ref.get(live.executionSourcesRef),
          submittedSource:
            source?._tag === "document"
              ? {
                  relativePath: source.path,
                  startLine: source.range?.startLine ?? 0,
                }
              : null,
        });
        if (diagnostics.length === 0) return false;
        // The diagnostics land at the sequence the error happened at, so they
        // read in the transcript where the failure actually occurred. When an
        // adapter derives more than one they share that position rather than
        // inventing sequence numbers the runtime never minted.
        const outputs: ReadonlyArray<ComputeOutput> = diagnostics.map((diagnostic) => ({
          _tag: "diagnostic" as const,
          sequence: event.sequence,
          observedAt: event.observedAt,
          diagnostic,
        }));
        const retained: ComputeDiagnostic[] = [];
        for (const [index, output] of outputs.entries()) {
          const kept = yield* applyOutput(live, {
            _tag: "output",
            requestId: event.requestId,
            generation: event.generation,
            output,
            image: null,
            resources: [],
          });
          if (kept && diagnostics[index] !== undefined) retained.push(diagnostics[index]);
        }
        if (executionId !== null && retained.length > 0) {
          yield* recordDiagnostics(live, executionId, retained);
        }
        return false;
      }
      case "completed": {
        const record = yield* Ref.get(live.recordRef);
        if (event.generation !== record.generation) return false;
        const executionId = ComputeExecutionId.make(event.requestId);
        const { writtenFiles, changedFiles } = (yield* collectProjectOutputs(live, event)) ?? {};
        const finished = (yield* Ref.get(live.pendingRef)).get(executionId);
        const {
          reads,
          readsTruncated,
          readsOutsideProject,
          outsideDataPaths,
          directoryReads,
          inputWrites,
        } = event.writes ?? {};
        yield* setExecutionStatus("submit", live, executionId, event.outcome, (result) => ({
          ...result,
          ...(event.executionCount === undefined ? {} : { executionCount: event.executionCount }),
          ...(writtenFiles === undefined ? {} : { writtenFiles }),
          ...(changedFiles === undefined ? {} : { changedFiles }),
          ...(reads === undefined
            ? {}
            : {
                reads: {
                  files: reads,
                  truncated: readsTruncated === true,
                  ...(directoryReads === undefined ? {} : { directories: directoryReads }),
                  ...(readsOutsideProject === undefined ? {} : { readsOutsideProject }),
                  ...(outsideDataPaths === undefined ? {} : { outsideDataPaths }),
                  ...(inputWrites === undefined ? {} : { inputWrites }),
                },
              }),
        }));
        yield* Ref.update(live.queueRef, (queue) => finishComputeExecution(queue, executionId));
        yield* appendJournal("submit", live, "execution-finished", event.outcome, executionId);
        if (event.outcome !== "succeeded" && finished !== undefined) {
          yield* cancelQueuedNotebookCells(live, finished.request.source);
        }
        // Taking the next dispatch publishes the new active id and count together.
        if (record.status !== "ready" || (yield* Ref.get(live.queueRef)).pending.length === 0) {
          yield* syncQueueCounters("submit", live);
        }
        return true;
      }
      case "restarted": {
        // Whatever the old namespace was still holding is settled here; the
        // restart command already cancelled everything that was waiting.
        yield* cancelEverything("restart", live, RESTART_DETAIL, "cancelled");
        yield* Ref.set(live.executionSourcesRef, new Map());
        const current = yield* Ref.get(live.recordRef);
        yield* Ref.set(live.recordRef, {
          ...current,
          generation: event.generation,
          identity: event.runtime,
        });
        const record = yield* setSessionStatus("restart", live, "ready");
        yield* appendJournal("restart", live, "session-restarted", null, null);
        yield* completePendingReady(live, record);
        return true;
      }
      case "lost": {
        yield* endSession(live, event.reason);
        return false;
      }
    }
  });

  const handleEvent = (live: LiveComputeSession, event: ComputeTransportEvent) =>
    live.mutation
      .withPermits(1)(applyEvent(live, event))
      .pipe(
        Effect.flatMap((advance) =>
          advance
            ? advanceQueue("submit", live)
            : event._tag === "ready"
              ? Effect.gen(function* () {
                  // A rejected handshake must close outside the mutation lease.
                  if ((yield* Ref.get(live.recordRef)).status === "failed")
                    yield* retireLiveSession(live);
                })
              : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logError("compute session event handling failed", {
            projectId: live.projectId,
            sessionId: live.sessionId,
            event: event._tag,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.andThen(endSessionUnderLease(live, "Unable to record runtime state.")),
            Effect.ignore,
          ),
        ),
      );

  const drain = (live: LiveComputeSession, channel: ComputeChannel) =>
    channel.events.pipe(
      Stream.runForEach((event) => handleEvent(live, event)),
      Effect.catchCause((cause) =>
        Effect.logWarning("compute session transport failed", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          cause,
        }).pipe(Effect.andThen(endSessionUnderLease(live, TRANSPORT_FAILED_REASON))),
      ),
      // However the stream ended -- a `lost` event, a transport failure, or a
      // clean shutdown -- this is the one place a session stops being live.
      Effect.ensuring(retireLiveSession(live).pipe(Effect.orDie)),
    );

  const loadStoredSession = (
    operation: ComputeOperation,
    projectId: ComputeProjectId,
    sessionId: ComputeSessionId,
  ) =>
    store
      .loadSession(projectId, sessionId)
      .pipe(
        Effect.mapError(persistenceError(operation, "Unable to read the compute session record.")),
      );

  const recoverSession = Effect.fn("ComputeSessionService.recoverSession")(function* (
    operation: ComputeOperation,
    record: ComputeSessionRecord,
  ) {
    const observedAt = yield* nowIso;
    const executions = yield* store
      .loadExecutions(record.projectId, record.sessionId)
      .pipe(Effect.mapError(persistenceError(operation, "Unable to read the session history.")));
    for (const execution of executions) {
      const result = execution.result;
      if (result !== null && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(result.status)) continue;
      // A queued execution never reached the runtime, so it is cancelled; a
      // request with no result, or one that was running, was in flight and is
      // lost. Neither is replayed: re-running code a user did not ask for
      // again is worse than telling them it did not run.
      const wasQueued = result !== null && result.status === "queued";
      const status: ComputeExecutionStatus = wasQueued ? "cancelled" : "lost";
      // The transcript is the durable truth for counters, so recount it here
      // rather than trusting a result file that was being updated as the
      // server stopped.
      const counted = yield* store
        .loadOutputs(record.projectId, record.sessionId, execution.request.executionId)
        .pipe(
          Effect.map((loaded) => ({
            outputCount: loaded.outputs.length,
            imageCount: loaded.outputs.filter((output) => output._tag === "image").length,
            outputBytes: loaded.outputs.reduce(
              (total, output) => total + computeOutputByteLength(output),
              0,
            ),
            truncated: loaded.corruptLineCount > 0,
          })),
          Effect.orElseSucceed(() => ({
            outputCount: result?.outputCount ?? 0,
            imageCount: result?.imageCount ?? 0,
            outputBytes: result?.outputBytes ?? 0,
            truncated: true,
          })),
        );
      yield* store
        .writeExecutionResult(record.projectId, record.sessionId, {
          executionId: execution.request.executionId,
          status,
          outcome: wasQueued ? "cancelled" : null,
          queuePosition: null,
          startedAt: result?.startedAt ?? null,
          finishedAt: observedAt,
          diagnostics: result?.diagnostics ?? [],
          outputCount: counted.outputCount,
          imageCount: counted.imageCount,
          outputBytes: counted.outputBytes,
          truncated: (result?.truncated ?? false) || counted.truncated,
          failureReason: wasQueued
            ? (result?.failureReason ?? null)
            : shortText(SERVER_RESTART_REASON),
        })
        .pipe(
          Effect.mapError(
            persistenceError(operation, "Unable to record an interrupted execution."),
          ),
        );
    }
    const storage = yield* store
      .measureSessionStorage(record.projectId, record.sessionId)
      .pipe(Effect.orElseSucceed(() => record.storage));
    const status = yield* transitionComputeSessionStatus(record.status, "lost").pipe(Effect.orDie);
    const recovered: ComputeSessionRecord = {
      ...record,
      status,
      activity: "idle",
      activeExecutionId: null,
      pendingCount: 0,
      storage,
      lastActivityAt: observedAt,
      closedAt: observedAt,
      lostReason: shortText(SERVER_RESTART_REASON),
    };
    yield* store
      .writeSession(recovered)
      .pipe(Effect.mapError(persistenceError(operation, "Unable to record a recovered session.")));
    const journal = yield* store
      .loadJournal(record.projectId, record.sessionId)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<ComputeSessionJournalEntry> => []));
    yield* store
      .appendJournal(record.projectId, record.sessionId, {
        sequence: (journal.at(-1)?.sequence ?? -1) + 1,
        observedAt,
        event: "session-recovered",
        generation: record.generation,
        executionId: null,
        detail: shortText(SERVER_RESTART_REASON),
      })
      .pipe(Effect.mapError(persistenceError(operation, "Unable to record a recovered session.")));
    yield* publishSession(recovered, record);
  });

  /** Chats whose latest session was closed for room before this server started. */
  const noteClosedForRoom = Effect.fn("ComputeSessionService.noteClosedForRoom")(function* (
    stored: ReadonlyArray<ComputeSessionRecord>,
  ) {
    const latest = new Map<string, ComputeSessionRecord>();
    for (const record of stored) {
      const chat = agentChatKey(record);
      if (chat === undefined) continue;
      if ((latest.get(chat)?.createdAt ?? "") <= record.createdAt) latest.set(chat, record);
    }
    for (const [chat, record] of latest)
      if (record.lostReason === CLOSED_FOR_ROOM_REASON) yield* sessionAnalytics.closedForRoom(chat);
  });

  /**
   * Settles what a previous run of this server left behind, once per project. Every caller awaits
   * it, and one lock covers all projects, so opening a project waits for another's scan. A pass at
   * startup visits the rest, reading a history only for a session that was still open.
   */
  const ensureProjectRecovered = Effect.fn("ComputeSessionService.ensureProjectRecovered")(
    function* (operation: ComputeOperation, projectId: ComputeProjectId) {
      if ((yield* Ref.get(recoveredProjectsRef)).has(projectId)) return;
      yield* recoveryLock.withPermits(1)(
        Effect.gen(function* () {
          // Recheck under the lease so concurrent readers share one scan.
          if ((yield* Ref.get(recoveredProjectsRef)).has(projectId)) return;
          const stored = yield* store
            .loadSessions(projectId)
            .pipe(Effect.mapError(persistenceError(operation, "Unable to read compute sessions.")));
          const live = yield* Ref.get(sessionsRef);
          for (const record of stored) {
            if (TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status)) continue;
            // A session this process is holding open is not an orphan.
            if (live.has(sessionKey(projectId, record.sessionId))) continue;
            yield* recoverSession(operation, record);
          }
          yield* noteClosedForRoom(stored);
          yield* Ref.update(recoveredProjectsRef, (projects) => new Set(projects).add(projectId));
        }),
      );
    },
  );

  const requireLiveSession = Effect.fn("ComputeSessionService.requireLiveSession")(function* (
    operation: ComputeOperation,
    projectId: ComputeProjectId,
    sessionId: ComputeSessionId,
  ) {
    yield* ensureProjectRecovered(operation, projectId);
    const live = (yield* Ref.get(sessionsRef)).get(sessionKey(projectId, sessionId));
    if (live !== undefined) return live;
    const stored = yield* loadStoredSession(operation, projectId, sessionId);
    return yield* stored === null
      ? computeError(
          operation,
          "session-not-found",
          `There is no compute session '${sessionId}' in this project.`,
        )
      : computeError(
          operation,
          "session-terminal",
          `Compute session '${sessionId}' is ${stored.status} and is not running.`,
        );
  });

  const requireCurrentGeneration = Effect.fn("ComputeSessionService.requireCurrentGeneration")(
    function* (
      operation: ComputeOperation,
      live: LiveComputeSession,
      record: ComputeSessionRecord,
      expectedGeneration: ComputeSessionGeneration,
    ) {
      const check = checkComputeSessionGeneration(record.generation, expectedGeneration);
      if (check._tag === "current") return;
      if (check._tag === "ahead") {
        // Nothing hands out a generation this session has not reached, so a
        // caller holding one is a defect worth seeing rather than a user error.
        yield* Effect.logWarning("compute command claimed a future session generation", {
          projectId: live.projectId,
          sessionId: live.sessionId,
          currentGeneration: check.currentGeneration,
          expectedGeneration,
        });
      }
      return yield* computeError(
        operation,
        "generation-stale",
        `This session is now at generation ${check.currentGeneration} and the command was for generation ${expectedGeneration}; it has been restarted since you last saw it.`,
      );
    },
  );

  const openLiveSession = Effect.fn("ComputeSessionService.openLiveSession")(function* (
    live: LiveComputeSession,
    input: ComputeStartSessionInput,
  ) {
    const inStep = <E extends object>(step: ComputeStartStep) =>
      Effect.mapError((error: E) => markComputeStep(error, step));
    if (live.workspaceReceipt) yield* live.workspaceReceipt.assertCurrent.pipe(inStep("project"));
    yield* bindNewLanguages(input.workingDirectory);
    const binding = yield* requireBinding("start", input.languageId).pipe(inStep("discovery"));
    // Removal admission shares the start lock. Once admitted, its background
    // operation must finish before another session can claim this runtime.
    if (binding.managedRuntime?.isRemoving() && !binding.managedRuntime.tracksUsage)
      return yield* managedRuntimeRemoved();
    const projectRoot = yield* Effect.try({
      try: () => validateProjectRoot(input.workingDirectory),
      catch: (cause) =>
        startError(
          live,
          {
            step: "project",
            attribution: { failureOwner: "input", failureCategory: "unknown" },
          },
          "runtime-unusable",
          "A session working directory must be an absolute, canonical path.",
          cause,
        ),
    });
    const { environment: hostRuntimeEnvironment } = runtimeEnvironment();
    const once = input.runOnce;
    const environment = { ...hostRuntimeEnvironment };
    const resultsFolder = (executionId: ComputeExecutionId) =>
      store
        .prepareResultsFolder(input.projectId, input.sessionId, executionId)
        .pipe(
          Effect.mapError((cause) =>
            startError(
              live,
              { step: "setup", attribution: STORAGE_FAILURE },
              "runtime-unusable",
              "The results folder could not be made.",
              cause,
            ),
          ),
        );
    if (
      once?.source._tag === "document" &&
      (once.publishResults === true || once.parameters !== undefined || once.inputs !== undefined)
    ) {
      const scriptPath = once.source.path;
      const setup = yield* Effect.tryPromise({
        try: () =>
          prepareResultRun(
            { computeDir: config.computeDir },
            {
              projectId: input.projectId,
              root: projectRoot,
              scriptPath,
              parameters: once.parameters ?? (once.publishResults ? undefined : {}),
              inputs: once.inputs ?? (once.publishResults ? undefined : []),
            },
          ),
        catch: (cause) =>
          startError(
            live,
            // The script's declared inputs, its parameters or Scient's own files.
            {
              step: "setup",
              attribution: { failureOwner: "unknown", failureCategory: "setup-failed" },
            },
            "operation-failed",
            cause instanceof Error ? cause.message : "The result run setup could not be read.",
            cause,
          ),
      });
      if (setup.parameterJson !== undefined)
        environment[RESULTS_PARAMETERS_VARIABLE] = setup.parameterJson;
      if (once.publishResults) {
        const stagingFolder = yield* resultsFolder(once.executionId);
        yield* Effect.tryPromise({
          try: () => writeResultRunSetup(stagingFolder, setup),
          catch: (cause) =>
            startError(
              live,
              { step: "setup", attribution: STORAGE_FAILURE },
              "runtime-unusable",
              "The result run setup could not be recorded.",
              cause,
            ),
        });
        environment[RESULTS_FOLDER_VARIABLE] = stagingFolder;
      }
    }
    if (input.notebookRun !== undefined) {
      environment[RESULTS_FOLDER_VARIABLE] = yield* resultsFolder(input.notebookRun.executionId);
      environment[RESULTS_PARAMETERS_VARIABLE] = input.notebookRun.parameters;
    }
    const profiles = yield* binding.adapter
      .discover({
        projectRoot,
        configuredExecutable: input.requestedExecutable ?? input.configuredExecutable,
      })
      .pipe(
        Effect.mapError((cause) =>
          startError(live, SEARCH_FAILED, "runtime-missing", cause.message, cause),
        ),
      );
    live.startChoice = {
      runtimesFound: profiles.length,
      managedFound: profiles.some((profile) => profile.source === "managed"),
    };
    const verifyCandidate = (profile: ComputeRuntimeProfile) =>
      binding.adapter.verify({ profile, cwd: projectRoot, environment }).pipe(
        Effect.map((verification) => ({ profile, verification })),
        Effect.mapError((cause) =>
          startError(
            live,
            { step: "verification", managed: profile.source === "managed" },
            "runtime-unusable",
            cause.message,
            cause,
          ),
        ),
      );
    // A one-run choice is exact; otherwise the same rule as inspection decides, so Automatic never
    // treats the first runtime found as a pin and an explicit or project runtime is never replaced.
    const requested =
      input.requestedExecutable === undefined
        ? null
        : (profiles.find((profile) => profile.executable === input.requestedExecutable) ??
          profiles.find((profile) => profile.source === "configured"));
    if (input.requestedExecutable !== undefined && requested == null) {
      return yield* startError(
        live,
        { step: "discovery", problem: "selected-missing", runtimeChoice: "explicit" },
        "runtime-missing",
        "The selected runtime is no longer available. Refresh runtimes and choose it again.",
      );
    }
    const explicit =
      input.chosenForProject === true || binding.adapter.selectedExecutable === undefined
        ? input.configuredExecutable
        : yield* binding.adapter
            .selectedExecutable({ projectRoot, configuredExecutable: input.configuredExecutable })
            .pipe(
              Effect.mapError((cause) =>
                startError(live, SEARCH_FAILED, "runtime-missing", cause.message, cause),
              ),
            );
    const choice =
      requested != null
        ? yield* verifyCandidate(requested).pipe(
            Effect.map((checked) =>
              checked.verification.readiness === "ready"
                ? { selected: checked, problem: null }
                : { selected: null, problem: checked.verification.message, blocker: checked },
            ),
          )
        : yield* chooseRuntime(profiles, explicit, verifyCandidate, {
            chosenForProject: input.chosenForProject === true,
          });
    const runtimeChoice = "mode" in choice ? choice.mode : "explicit";
    live.startChoice = { ...live.startChoice, runtimeChoice };
    if (choice.selected === null) {
      const blocker = "blocker" in choice ? choice.blocker : null;
      return yield* startError(
        live,
        blocker == null
          ? {
              step: "discovery",
              problem:
                runtimeChoice === "explicit"
                  ? "selected-missing"
                  : (computeRuntimeProblem(profiles) ?? "none-found"),
            }
          : {
              step: "verification",
              managed: blocker.profile.source === "managed",
              problem:
                computeRuntimeProblem(blocker.verification) ??
                READINESS_PROBLEMS[blocker.verification.readiness],
              runtime: blocker.profile,
            },
        blocker == null ? "runtime-missing" : "runtime-unusable",
        choice.problem ??
          (blocker == null
            ? `No ${input.languageId} runtime was found for this project.`
            : `The ${input.languageId} runtime at ${blocker.profile.executable} cannot be used.`),
      );
    }
    const { verification } = choice.selected;
    live.chosenRuntime = verification.profile;
    const launch = yield* binding.adapter
      .prepareLaunch({ profile: verification.profile, cwd: projectRoot, environment })
      .pipe(
        Effect.mapError((cause) =>
          startError(live, { step: "launch" }, "runtime-unusable", cause.message, cause),
        ),
      );
    const packagesFolder = launch.environment[PYTHON_LIBRARIES_VARIABLE];
    if (packagesFolder !== undefined)
      live.pythonPackages = {
        executable: verification.profile.executable,
        folder: packagesFolder,
        privateFolder: privateKernelFolder(launch.kernel?.argv ?? []),
      };
    // A fingerprint is a nicety rather than a precondition: a session whose
    // environment cannot be summarized is still a session a user can work in.
    const environmentFingerprint = yield* binding.adapter
      .fingerprintEnvironment(verification.profile)
      .pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("compute environment fingerprint unavailable", {
            sessionId: input.sessionId,
            message: cause.message,
          }),
        ),
        Effect.orElseSucceed(() => null),
      );
    if (live.workspaceReceipt) yield* live.workspaceReceipt.assertCurrent.pipe(inStep("project"));
    const channel = yield* binding.transport
      .open({
        sessionId: input.sessionId,
        generation: INITIAL_COMPUTE_SESSION_GENERATION,
        languageId: binding.adapter.languageId,
        transportKind: binding.adapter.transportKind,
        launch,
        requiredCapabilities: [...REQUIRED_COMPUTE_CAPABILITIES],
      })
      .pipe(
        Effect.provideService(Scope.Scope, live.scope),
        Effect.mapError((cause) =>
          startError(live, { step: "connection" }, "transport-failed", cause.message, cause),
        ),
      );
    yield* live.mutation.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(live.recordRef);
        if (current.status !== "starting") {
          return yield* computeError("start", "session-terminal", STOP_DETAIL);
        }
        const record: ComputeSessionRecord = {
          ...current,
          runtime: verification.profile,
          environmentFingerprint,
        };
        yield* persistSession("start", record).pipe(inStep("connection"));
        yield* Ref.set(live.recordRef, record);
        live.channel = channel;
      }),
    );
    // Drain outside the session scope so retirement can safely close that scope.
    yield* drain(live, channel).pipe(Effect.forkIn(serviceScope));
  });

  /** Reserve ownership before discovery or native startup, so Stop can always address it. */
  const reserveSession = Effect.fn("ComputeSessionService.reserveSession")(function* (
    input: ComputeStartSessionInput,
    binding: ComputeRuntimeBinding,
    releaseCapacity: Effect.Effect<void>,
    releaseWorkspace: Effect.Effect<void>,
  ) {
    const workspaceReceipt = yield* ComputeWorkspaceAdmission;
    if (workspaceReceipt) {
      yield* workspaceReceipt.assertCurrent;
      if (input.workingDirectory !== workspaceReceipt.scope.workspaceRoot)
        return yield* computeError(
          "start",
          "workspace-changed",
          "The runtime workspace does not match its admission.",
        );
    }
    const projectRoot = yield* runtimeDirectory("start", input.workingDirectory);
    const createdAt = yield* nowIso;
    const requestedExecutable = input.requestedExecutable ?? input.configuredExecutable;
    const record: ComputeSessionRecord = {
      sessionId: input.sessionId,
      projectId: input.projectId,
      label: labelText(input.label),
      ...(input.owner === undefined ? {} : { owner: input.owner }),
      requester: input.requester ?? "person",
      languageId: binding.adapter.languageId,
      transportKind: binding.adapter.transportKind,
      workingDirectory: shortText(projectRoot),
      ...(workspaceReceipt ? { workspace: workspaceReceipt.scope } : {}),
      // This is a requested selector, not a verified runtime identity. Launch replaces it.
      runtime: {
        languageId: input.languageId,
        source: requestedExecutable == null ? "path" : "configured",
        executable: requestedExecutable ?? input.languageId,
        languageVersion: "unknown",
        architecture: null,
        displayName: UNRESOLVED_RUNTIME_LABEL,
      },
      identity: null,
      environmentFingerprint: null,
      generation: INITIAL_COMPUTE_SESSION_GENERATION,
      status: "starting",
      activity: "idle",
      activeExecutionId: null,
      pendingCount: 0,
      storage: EMPTY_COMPUTE_SESSION_STORAGE,
      createdAt,
      lastActivityAt: createdAt,
      closedAt: null,
      lostReason: null,
      ...(input.runOnce === undefined && input.notebookRun === undefined
        ? {}
        : { lifetime: "fresh" as const }),
      ...(input.runOnce === undefined ? {} : { runOnceExecutionId: input.runOnce.executionId }),
    };
    const ready = yield* Deferred.make<ComputeSessionRecord, ComputeOperationError>();
    const runtimeScope = yield* Scope.make("sequential");
    const live: LiveComputeSession = {
      workspaceReceipt,
      releaseWorkspace,
      projectId: input.projectId,
      sessionId: input.sessionId,
      workingDirectory: projectRoot,
      adapter: binding.adapter,
      scope: runtimeScope,
      releaseCapacity,
      channel: null,
      cleanup: null,
      startupFiber: null,
      holds: 0,
      closeReason: null,
      ending: {},
      dispatchLock: yield* Semaphore.make(1),
      mutation: yield* Semaphore.make(1),
      recordRef: yield* Ref.make(record),
      queueRef: yield* Ref.make(EMPTY_COMPUTE_QUEUE),
      notebookBatches: new Map(),
      executionSourcesRef: yield* Ref.make<
        NonNullable<ComputeDiagnosticContext["executionSources"]>
      >(new Map()),
      pendingRef: yield* Ref.make<ReadonlyMap<ComputeExecutionId, ComputeExecutionRecord>>(
        new Map(),
      ),
      projectOutputs: yield* projectOutputObserver
        .watch(projectRoot)
        .pipe(Scope.provide(runtimeScope)),
      projectOutputObservationsRef: yield* Ref.make<
        ReadonlyMap<ComputeExecutionId, ComputeProjectOutputObservation>
      >(new Map()),
      readyRef: yield* Ref.make<Deferred.Deferred<
        ComputeSessionRecord,
        ComputeOperationError
      > | null>(ready),
      runOnceDone: yield* Deferred.make<void>(),
      capabilitiesRef: yield* Ref.make<ReadonlySet<ComputeCapability>>(new Set()),
      journalRef: yield* Ref.make(0),
      sessionOutputRef: yield* Ref.make({ bytes: 0, truncated: false }),
      startRequest: {
        languageId: input.languageId,
        workingDirectory: input.workingDirectory,
        configuredExecutable: input.configuredExecutable,
        chosenForProject: input.chosenForProject,
        requestedExecutable: input.requestedExecutable,
        ...(input.runOnce === undefined ? {} : { runOnce: input.runOnce }),
        ...(input.notebookRun === undefined ? {} : { notebookRun: input.notebookRun }),
      },
    };
    const once = input.runOnce;
    if (once?.publishResults === true && once.source._tag === "document") {
      const scriptPath = once.source.path;
      yield* Effect.tryPromise({
        try: () =>
          beginResultAttempt(
            { computeDir: config.computeDir },
            {
              projectId: input.projectId,
              sessionId: input.sessionId,
              executionId: once.executionId,
              scriptPath,
            },
          ),
        catch: (cause) =>
          computeError(
            "start",
            "persistence-failed",
            "The result run could not be recorded.",
            cause,
          ),
      }).pipe(Effect.tapError(() => Scope.close(live.scope, Exit.void)));
    }
    yield* persistSession("start", record).pipe(
      Effect.tapError(() => Scope.close(live.scope, Exit.void)),
    );
    yield* appendJournal("start", live, "session-created", null, null).pipe(
      Effect.tapError(() => Scope.close(live.scope, Exit.void)),
    );
    yield* Ref.update(sessionsRef, (sessions) =>
      new Map(sessions).set(sessionKey(input.projectId, input.sessionId), live),
    );
    yield* publishSession(record);
    live.startupFiber = yield* openLiveSession(live, input).pipe(
      startupSlots.withPermits(1),
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Ref.set(live.readyRef, null);
          yield* closeRuntimeScope(live);
          yield* live.mutation
            .withPermits(1)(
              Effect.gen(function* () {
                const current = yield* Ref.get(live.recordRef);
                if (current.status !== "starting") return;
                const closedAt = yield* nowIso;
                // The run waiting for this session fails with it, so it needs the same answer.
                noteFailedStart(live, error);
                yield* cancelEverything("start", live, error.message, "lost");
                yield* setSessionStatus("start", live, "failed", (record) => ({
                  ...record,
                  closedAt,
                  lostReason: shortText(error.message),
                }));
                yield* appendJournal("start", live, "session-failed", error.message, null);
              }),
            )
            .pipe(Effect.ensuring(retireLiveSession(live).pipe(Effect.orDie)));
        }).pipe(Effect.ensuring(Deferred.fail(ready, error))),
      ),
      Effect.onInterrupt(() => retireLiveSession(live).pipe(Effect.orDie)),
      Effect.forkIn(serviceScope),
    );
    if (input.runOnce !== undefined) {
      yield* runOnceSession(live, ready, input.runOnce).pipe(Effect.forkIn(serviceScope));
    }
    return { live, ready };
  });

  const startSession = Effect.fn("ComputeSessionService.startSession")(function* (
    input: ComputeStartSessionInput,
  ) {
    // Serialize identity admission, not discovery or native startup. Registered
    // starting sessions also exclude unsafe managed-runtime removal.
    const admitted = yield* ensureProjectRecovered("start", input.projectId).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const key = sessionKey(input.projectId, input.sessionId);
          const existing = (yield* Ref.get(sessionsRef)).get(key);
          // Idempotent by session id: a retried start must not leave a second
          // runtime behind for the same panel. An entry that has already ended
          // is on its way out of the registry and is a history rather than a
          // session to hand back, so it falls through to the answer below.
          if (existing !== undefined) {
            const record = yield* Ref.get(existing.recordRef);
            // Recheck under identity admission: a concurrent start can win after
            // the outer read, including a new authority at the same path.
            if (!ownsRecord(yield* ComputeWorkspaceAdmission, record))
              return yield* computeError(
                "start",
                "workspace-changed",
                "This session identifier belongs to another workspace.",
              );
            if (!TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status)) {
              if (
                existing.startRequest.languageId !== input.languageId ||
                existing.startRequest.workingDirectory !== input.workingDirectory ||
                existing.startRequest.configuredExecutable !== input.configuredExecutable ||
                existing.startRequest.chosenForProject !== input.chosenForProject ||
                existing.startRequest.requestedExecutable !== input.requestedExecutable ||
                !sameRunOnce(existing.startRequest.runOnce, input.runOnce) ||
                existing.startRequest.notebookRun?.executionId !== input.notebookRun?.executionId ||
                existing.startRequest.notebookRun?.parameters !== input.notebookRun?.parameters
              ) {
                return yield* computeError(
                  "start",
                  "session-conflict",
                  `Compute session '${input.sessionId}' is already live with a different start request.`,
                );
              }
              return { live: existing, ready: yield* Ref.get(existing.readyRef) };
            }
          }
          const stored = yield* loadStoredSession("start", input.projectId, input.sessionId);
          if (stored !== null) {
            // Every stored session is terminal by now: recovery ran above. A
            // name that has been used names a history, and reusing it would
            // write a second session's output into the first one's transcript.
            return yield* computeError(
              "start",
              "session-terminal",
              `Compute session '${input.sessionId}' has already ended; start a new session rather than reusing its name.`,
            );
          }
          const binding = yield* requireBinding("start", input.languageId);
          if (binding.managedRuntime?.isRemoving() && !binding.managedRuntime.tracksUsage)
            return yield* managedRuntimeRemoved();
          // Once ownership is persisted, interruption of the requesting RPC must
          // not strand a reservation before its independent startup fiber exists.
          return yield* Effect.gen(function* () {
            const releaseCapacity = yield* hostCapacity.acquire({
              requester: input.requester,
              oneRun: input.requester === "agent" && input.runOnce !== undefined,
            });
            return yield* withComputeWorkspaceReservation(
              input.workingDirectory,
              (releaseWorkspace) =>
                reserveSession(input, binding, releaseCapacity, releaseWorkspace),
            ).pipe(
              Effect.onError(() =>
                Effect.gen(function* () {
                  if (!(yield* Ref.get(sessionsRef)).has(key)) yield* releaseCapacity;
                }),
              ),
            );
          }).pipe(Effect.uninterruptible);
        }).pipe(startLock.withPermits(1)),
      ),
      // A start refused before its session existed failed at admission, whatever refused it.
      Effect.mapError((error) => markComputeStep(error, "admission")),
      Effect.tapError((error) => observeRefusedStart(input, error)),
    );
    // Fresh execution is server-owned once admitted. Returning the starting
    // record lets the owner cancel native startup without waiting for it.
    return input.runOnce !== undefined || admitted.ready === null
      ? yield* Ref.get(admitted.live.recordRef)
      : yield* Deferred.await(admitted.ready);
  });

  /** Whether a recorded request is this submission again, which may then be answered twice. */
  const sameSubmittedCode = (
    live: LiveComputeSession,
    record: ComputeSessionRecord,
    input: ComputeSubmitExecutionInput,
    request: ComputeExecutionRequestRecord,
  ) =>
    request.sessionId === live.sessionId &&
    request.generation === record.generation &&
    request.codeHash === codeHash(input.code) &&
    request.code === input.code &&
    sameExecutionSource(request.source, input.source);

  const admitSubmission = Effect.fn("ComputeSessionService.admitSubmission")(function* (
    live: LiveComputeSession,
    input: ComputeSubmitExecutionInput,
    batch?: {
      readonly notebookRun?: ComputeExecutionId | undefined;
      readonly stored: ReadonlyMap<
        ComputeExecutionId,
        Effect.Success<ReturnType<typeof store.loadExecution>>
      >;
      readonly journal: Omit<ComputeSessionJournalEntry, "sequence">[];
    },
  ) {
    if (live.startRequest.notebookRun?.executionId !== batch?.notebookRun) {
      return yield* computeError(
        "submit",
        "execution-conflict",
        "A clean notebook run accepts only its own cells.",
      );
    }
    const once = live.startRequest.runOnce;
    if (
      once !== undefined &&
      (once.executionId !== input.executionId ||
        once.code !== input.code ||
        !sameExecutionSource(once.source, input.source))
    ) {
      return yield* computeError(
        "submit",
        "execution-conflict",
        "A fresh session accepts only its original execution.",
      );
    }
    const record = yield* Ref.get(live.recordRef);
    yield* requireCurrentGeneration("submit", live, record, input.expectedGeneration);
    if (record.status !== "starting" && record.status !== "ready") {
      return yield* computeError(
        "submit",
        "session-not-running",
        `This session is ${record.status} and cannot run code.`,
      );
    }
    if (
      record.languageId === "matlab" &&
      input.source._tag === "document" &&
      input.source.origin === "file"
    ) {
      const capability = classifyMatlabSource({ path: input.source.path, code: input.code });
      if (!capability.runnableAsFile) {
        return yield* computeError(
          "submit",
          "source-not-runnable",
          capability.reason ?? "This MATLAB definition cannot be run as a script.",
        );
      }
    }
    const sameSubmission = (request: ComputeExecutionRequestRecord) =>
      sameSubmittedCode(live, record, input, request);
    // Idempotent only for the same immutable request. Reusing an identifier
    // for different code would otherwise overwrite history or return the
    // result of work the caller did not submit.
    const existing = (yield* Ref.get(live.pendingRef)).get(input.executionId);
    if (existing !== undefined) {
      if (sameSubmission(existing.request)) return { execution: existing, dispatch: null };
      return yield* computeError(
        "submit",
        "execution-conflict",
        `Execution '${input.executionId}' already names different submitted code.`,
      );
    }
    const stored =
      batch === undefined
        ? yield* store
            .loadExecution(live.projectId, live.sessionId, input.executionId)
            .pipe(
              Effect.mapError(persistenceError("submit", "Unable to inspect the execution id.")),
            )
        : (batch.stored.get(input.executionId) ?? null);
    if (stored !== null && !sameSubmission(stored.request)) {
      return yield* computeError(
        "submit",
        "execution-conflict",
        `Execution '${input.executionId}' already names different submitted code.`,
      );
    }
    if (
      stored?.result !== null &&
      stored?.result !== undefined &&
      TERMINAL_COMPUTE_EXECUTION_STATUSES.has(stored.result.status)
    ) {
      return { execution: stored, dispatch: null };
    }
    const admission = yield* admitComputeExecution(
      yield* Ref.get(live.queueRef),
      input.executionId,
      maximumPending,
    ).pipe(
      Effect.tapError((cause) =>
        appendJournal("submit", live, "queue-rejected", cause.message, input.executionId),
      ),
      Effect.mapError((cause) => computeError("submit", "queue-full", cause.message, cause)),
    );
    const submittedAt = yield* nowIso;
    const request: ComputeExecutionRequestRecord = stored?.request ?? {
      executionId: input.executionId,
      sessionId: live.sessionId,
      generation: record.generation,
      code: input.code,
      codeHash: codeHash(input.code),
      source: input.source,
      ...(input.actor === undefined ? {} : { actor: input.actor }),
      ...(once?.parameters === undefined ? {} : { parameters: once.parameters }),
      ...(once?.inputs === undefined ? {} : { inputs: once.inputs }),
      submittedAt,
      environmentFingerprint: record.environmentFingerprint,
    };
    const result: ComputeExecutionResultRecord = stored?.result ?? {
      executionId: input.executionId,
      status: "queued",
      outcome: null,
      queuePosition:
        batch !== undefined && input.source._tag === "document" && input.source.cell !== undefined
          ? null
          : admission.position,
      startedAt: null,
      finishedAt: null,
      diagnostics: [],
      outputCount: 0,
      imageCount: 0,
      outputBytes: 0,
      truncated: false,
      failureReason: null,
    };
    const initialResult = batch === undefined || stored !== null ? undefined : result;
    if (stored === null) {
      yield* store
        .writeExecutionRequest(live.projectId, request, initialResult)
        .pipe(Effect.mapError(persistenceError("submit", "Unable to record the submitted code.")));
    }
    if (initialResult === undefined) yield* persistResult("submit", live, result);
    const execution: ComputeExecutionRecord = { request, result };
    if (batch === undefined) {
      yield* appendJournal("submit", live, "execution-submitted", null, input.executionId);
    } else {
      batch.journal.push({
        observedAt: submittedAt,
        event: "execution-submitted",
        generation: record.generation,
        executionId: input.executionId,
        detail: null,
      });
    }
    yield* Ref.set(live.queueRef, admission.state);
    yield* Ref.update(live.pendingRef, (map) => new Map(map).set(input.executionId, execution));
    if (batch === undefined) yield* syncQueueCounters("submit", live);
    yield* publishExecution(live, execution, stored === null ? "admission" : "status");
    const next = batch === undefined ? yield* takeNextDispatch("submit", live) : null;
    const current = (yield* Ref.get(live.pendingRef)).get(input.executionId) ?? execution;
    return { execution: current, dispatch: next };
  });

  const submitExecution = Effect.fn("ComputeSessionService.submitExecution")(function* (
    input: ComputeSubmitExecutionInput,
  ) {
    const live = yield* requireLiveSession("submit", input.projectId, input.sessionId);
    const admitted = yield* live.mutation
      .withPermits(1)(admitSubmission(live, input))
      .pipe(Effect.tapError((error) => failClosedOnPersistenceError(live, error)));
    yield* dispatch(live, admitted.dispatch);
    return admitted.execution;
  });

  /** One admission: no cell can finish and stop the run while later cells are still arriving. */
  const submitExecutions = Effect.fn("ComputeSessionService.submitExecutions")(function* (input: {
    readonly projectId: ComputeProjectId;
    readonly sessionId: ComputeSessionId;
    readonly submissions: ReadonlyArray<ComputeSubmitExecutionInput>;
    readonly notebookRun?: ComputeExecutionId;
  }) {
    const live = yield* requireLiveSession("submit", input.projectId, input.sessionId);
    const ids = new Set(input.submissions.map((submission) => submission.executionId));
    if (ids.size !== input.submissions.length) {
      return yield* computeError("submit", "execution-conflict", "A run repeats an execution id.");
    }
    const admitted: Array<Effect.Success<ReturnType<typeof admitSubmission>>> = [];
    let dispatchNext: ComputeDispatch | null = null;
    const outcome = yield* live.mutation
      .withPermits(1)(
        Effect.gen(function* () {
          const stored = new Map(
            yield* Effect.forEach(
              input.submissions,
              ({ executionId }) =>
                store
                  .loadExecution(live.projectId, live.sessionId, executionId)
                  .pipe(Effect.map((execution) => [executionId, execution] as const)),
              { concurrency: 8 },
            ).pipe(
              Effect.mapError(persistenceError("submit", "Unable to inspect the execution ids.")),
            ),
          );
          // Checked whole before anything is admitted, so a refused batch leaves nothing running.
          const queue = yield* Ref.get(live.queueRef);
          const pendingNow = yield* Ref.get(live.pendingRef);
          const record = yield* Ref.get(live.recordRef);
          let newWork = 0;
          for (const submission of input.submissions) {
            const earlier = stored.get(submission.executionId);
            const prior = pendingNow.get(submission.executionId)?.request ?? earlier?.request;
            if (prior !== undefined && !sameSubmittedCode(live, record, submission, prior)) {
              return yield* computeError(
                "submit",
                "execution-conflict",
                `Execution '${submission.executionId}' already names different submitted code.`,
              );
            }
            const settled =
              earlier?.result != null &&
              TERMINAL_COMPUTE_EXECUTION_STATUSES.has(earlier.result.status);
            if (!pendingNow.has(submission.executionId) && !settled) newWork += 1;
          }
          if (newWork > maximumPending - queue.pending.length) {
            return yield* computeError(
              "submit",
              "queue-full",
              "This run has more cells than the session can queue.",
            );
          }
          const journal: Omit<ComputeSessionJournalEntry, "sequence">[] = [];
          const prepared = yield* Effect.gen(function* () {
            for (const submission of input.submissions) {
              admitted.push(
                yield* admitSubmission(live, submission, { ...input, stored, journal }),
              );
            }
          }).pipe(Effect.exit);
          if (journal.length > 0) {
            const first = yield* Ref.getAndUpdate(
              live.journalRef,
              (value) => value + journal.length,
            );
            yield* store
              .appendJournalBatch(
                live.projectId,
                live.sessionId,
                journal.map((entry, index) => ({ ...entry, sequence: first + index })),
              )
              .pipe(
                Effect.mapError(
                  persistenceError("submit", "Unable to record what the session did."),
                ),
              );
          }
          if (admitted.length > 0) {
            dispatchNext = yield* takeNextDispatch("submit", live);
            if (dispatchNext === null) yield* syncQueueCounters("submit", live);
          }
          if (Exit.isFailure(prepared)) return yield* Effect.failCause(prepared.cause);
        }),
      )
      .pipe(
        Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
        Effect.exit,
      );
    // Whatever was admitted has a queue slot, so it must run even if a later cell was refused.
    const pending = yield* Ref.get(live.pendingRef);
    const executions = admitted.map(
      ({ execution }) => pending.get(execution.request.executionId) ?? execution,
    );
    yield* dispatch(live, dispatchNext);
    if (Exit.isFailure(outcome)) return yield* Effect.failCause(outcome.cause);
    return executions;
  });

  const loadStoredExecution = (
    operation: ComputeOperation,
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
  ) =>
    store
      .loadExecution(live.projectId, live.sessionId, executionId)
      .pipe(Effect.mapError(persistenceError(operation, "Unable to read the session history.")));

  const applyInterruptOutcome = Effect.fn("ComputeSessionService.applyInterruptOutcome")(function* (
    operation: ComputeOperation,
    live: LiveComputeSession,
    executionId: ComputeExecutionId,
    outcome: ComputeInterruptOutcome,
  ) {
    switch (outcome) {
      case "interrupted":
      case "terminal":
        // What became of the execution arrives on the event stream; that the
        // signal landed is all this answered.
        break;
      case "rejected": {
        // The runtime refused the signal, so the execution is still running
        // and saying otherwise would be a lie.
        yield* setExecutionStatus(operation, live, executionId, "running");
        break;
      }
      case "timeout": {
        // The runtime did not answer at all. The execution is in an unknown
        // state and it is the session that is wrong, not the cell: the next
        // thing the runtime says will clear this.
        const current = yield* Ref.get(live.recordRef);
        const lastActivityAt = yield* nowIso;
        const record: ComputeSessionRecord = {
          ...current,
          activity: "unresponsive",
          lastActivityAt,
        };
        yield* persistSession(operation, record);
        yield* Ref.set(live.recordRef, record);
        yield* appendJournal(
          operation,
          live,
          "session-unresponsive",
          INTERRUPT_TIMEOUT_DETAIL,
          executionId,
        );
        yield* publishSession(record);
        break;
      }
    }
    const live_ = (yield* Ref.get(live.pendingRef)).get(executionId);
    if (live_ !== undefined) return live_;
    const stored = yield* loadStoredExecution(operation, live, executionId);
    if (stored !== null) return stored;
    return yield* computeError(
      operation,
      "execution-not-found",
      `There is no execution '${executionId}' in this session.`,
    );
  });

  const interruptActive = (
    operation: ComputeOperation,
    live: LiveComputeSession,
    target: InterruptTarget,
  ) =>
    channelFor(live, operation).pipe(
      Effect.flatMap((channel) =>
        channel.interrupt({
          requestId: ComputeRequestId.make(target.executionId),
          expectedGeneration: target.generation,
        }),
      ),
      Effect.mapError((cause) => computeError(operation, "transport-failed", cause.message, cause)),
      Effect.flatMap((outcome) =>
        live.mutation.withPermits(1)(
          applyInterruptOutcome(operation, live, target.executionId, outcome),
        ),
      ),
    );

  const decideCancellation = Effect.fn("ComputeSessionService.decideCancellation")(function* (
    live: LiveComputeSession,
    input: ComputeExecutionCommandInput,
  ) {
    const record = yield* Ref.get(live.recordRef);
    yield* requireCurrentGeneration("cancel", live, record, input.expectedGeneration);
    const outcome = cancelComputeExecution(yield* Ref.get(live.queueRef), input.executionId);
    if (outcome.removed === "pending") {
      // It never reached the runtime, so there is nothing to interrupt.
      yield* Ref.set(live.queueRef, outcome.state);
      const execution = yield* setExecutionStatus("cancel", live, input.executionId, "cancelled");
      yield* appendJournal("cancel", live, "execution-cancelled", null, input.executionId);
      yield* syncQueueCounters("cancel", live);
      if (execution !== null) return { execution, interrupt: null };
    } else if (outcome.removed === "active") {
      const execution = yield* setExecutionStatus(
        "cancel",
        live,
        input.executionId,
        "interrupting",
      );
      if (execution !== null) {
        return {
          execution,
          interrupt: {
            executionId: input.executionId,
            generation: record.generation,
          } satisfies InterruptTarget,
        };
      }
    }
    const stored = yield* loadStoredExecution("cancel", live, input.executionId);
    if (stored === null) {
      return yield* computeError(
        "cancel",
        "execution-not-found",
        `There is no execution '${input.executionId}' in this session.`,
      );
    }
    return yield* computeError(
      "cancel",
      "execution-already-finished",
      `Execution '${input.executionId}' has already ${stored.result?.status ?? "ended"}.`,
    );
  });

  const cancelExecution = Effect.fn("ComputeSessionService.cancelExecution")(function* (
    input: ComputeExecutionCommandInput,
  ) {
    const live = yield* requireLiveSession("cancel", input.projectId, input.sessionId);
    const decision = yield* live.mutation
      .withPermits(1)(decideCancellation(live, input))
      .pipe(Effect.tapError((error) => failClosedOnPersistenceError(live, error)));
    if (decision.interrupt === null) return decision.execution;
    return yield* interruptActive("cancel", live, decision.interrupt).pipe(
      Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
    );
  });

  const interruptSession = Effect.fn("ComputeSessionService.interruptSession")(function* (
    input: ComputeSessionCommandInput,
  ) {
    const live = yield* requireLiveSession("interrupt", input.projectId, input.sessionId);
    const target = yield* live.mutation
      .withPermits(1)(
        Effect.gen(function* () {
          const record = yield* Ref.get(live.recordRef);
          yield* requireCurrentGeneration("interrupt", live, record, input.expectedGeneration);
          const queue = yield* Ref.get(live.queueRef);
          // Interrupting an idle session is not an error; there is simply
          // nothing to interrupt.
          if (queue.active === null) return null;
          yield* setExecutionStatus("interrupt", live, queue.active, "interrupting");
          return {
            executionId: queue.active,
            generation: record.generation,
          } satisfies InterruptTarget;
        }),
      )
      .pipe(Effect.tapError((error) => failClosedOnPersistenceError(live, error)));
    if (target !== null) {
      yield* interruptActive("interrupt", live, target).pipe(
        Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
      );
    }
    return yield* Ref.get(live.recordRef);
  });

  /**
   * The idle current generation's channel, for a read of the live namespace. A slow read must
   * never hold the lifecycle lease and prevent Stop; the transport rechecks generation at send.
   */
  const idleNamespaceChannel = Effect.fn("ComputeSessionService.idleNamespaceChannel")(function* (
    operation: "variables" | "table",
    input: ComputeSessionCommandInput,
  ) {
    const live = yield* requireLiveSession(operation, input.projectId, input.sessionId);
    const capability = operation === "table" ? "tables" : "variables";
    const generation = yield* live.mutation.withPermits(1)(
      Effect.gen(function* () {
        const record = yield* Ref.get(live.recordRef);
        yield* requireCurrentGeneration(operation, live, record, input.expectedGeneration);
        if (record.status !== "ready" || record.activity !== "idle") {
          return yield* computeError(
            operation,
            "session-not-running",
            record.activity === "busy"
              ? "Current variables are available after the running code finishes."
              : `This session is ${record.status} and cannot inspect variables.`,
          );
        }
        if (!(yield* Ref.get(live.capabilitiesRef)).has(capability)) {
          return yield* computeError(
            operation,
            "capability-missing",
            operation === "table"
              ? `This ${live.adapter.languageId} runtime cannot show variables as tables.`
              : `This ${live.adapter.languageId} runtime does not support variable inspection.`,
          );
        }
        return record.generation;
      }),
    );
    if (live.workspaceReceipt) yield* live.workspaceReceipt.assertCurrent;
    return { generation, channel: yield* channelFor(live, operation) };
  });

  const inspectVariables = Effect.fn("ComputeSessionService.inspectVariables")(function* (
    input: ComputeSessionCommandInput,
  ) {
    const { generation, channel } = yield* idleNamespaceChannel("variables", input);
    return yield* channel
      .inspectVariables({
        requestId: ComputeRequestId.make(NodeCrypto.randomUUID()),
        expectedGeneration: generation,
      })
      .pipe(
        Effect.mapError((cause) =>
          computeError("variables", "operation-failed", cause.message, cause),
        ),
      );
  });

  const readTable = Effect.fn("ComputeSessionService.readTable")(function* (
    input: ComputeSessionCommandInput & {
      readonly name: string;
      readonly query: DataTableQuery;
      readonly profile?: boolean;
    },
  ) {
    const { generation, channel } = yield* idleNamespaceChannel("table", input);
    return yield* channel
      .inspectTable({
        requestId: ComputeRequestId.make(NodeCrypto.randomUUID()),
        expectedGeneration: generation,
        name: input.name,
        query: input.query,
        ...(input.profile === undefined ? {} : { profile: input.profile }),
      })
      .pipe(
        Effect.mapError((cause) => computeError("table", "operation-failed", cause.message, cause)),
      );
  });

  const restartSession = Effect.fn("ComputeSessionService.restartSession")(function* (
    input: ComputeSessionCommandInput,
  ) {
    const live = yield* requireLiveSession("restart", input.projectId, input.sessionId);
    if (live.workspaceReceipt) yield* live.workspaceReceipt.assertCurrent;
    if (live.startRequest.runOnce !== undefined || live.startRequest.notebookRun !== undefined) {
      return yield* computeError(
        "restart",
        "session-conflict",
        "Run fresh again to start a new runtime; a fresh run cannot be restarted.",
      );
    }
    const plan = yield* live.mutation
      .withPermits(1)(
        Effect.gen(function* () {
          const record = yield* Ref.get(live.recordRef);
          yield* requireCurrentGeneration("restart", live, record, input.expectedGeneration);
          if (record.status !== "ready") {
            return yield* computeError(
              "restart",
              "session-not-running",
              `This session is ${record.status} and cannot be restarted.`,
            );
          }
          // Everything waiting is cancelled here, because it was written for a
          // namespace that is about to stop existing and must not silently run
          // in the one that replaces it. History is untouched.
          const drained = drainComputeQueue(yield* Ref.get(live.queueRef));
          yield* Ref.set(live.queueRef, drained.state);
          for (const executionId of drained.cancelled) {
            yield* setExecutionStatus("restart", live, executionId, "cancelled");
            yield* appendJournal(
              "restart",
              live,
              "execution-cancelled",
              RESTART_DETAIL,
              executionId,
            );
          }
          yield* setSessionStatus("restart", live, "restarting");
          yield* syncQueueCounters("restart", live);
          const ready = yield* Deferred.make<ComputeSessionRecord, ComputeOperationError>();
          yield* Ref.set(live.readyRef, ready);
          return { ready, generation: record.generation };
        }),
      )
      .pipe(
        live.dispatchLock.withPermits(1),
        Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
      );
    yield* (yield* channelFor(live, "restart"))
      .restart({
        expectedGeneration: plan.generation,
        nextGeneration: nextComputeSessionGeneration(plan.generation),
      })
      .pipe(
        Effect.mapError((cause) =>
          computeError("restart", "transport-failed", cause.message, cause),
        ),
        // Restart is destructive and a failed acknowledgement is ambiguous.
        // The transport reports loss; never claim the old namespace is ready
        // after asking it to be replaced.
        Effect.tapError((error) => live.mutation.withPermits(1)(Deferred.fail(plan.ready, error))),
      );
    return yield* Deferred.await(plan.ready);
  });

  const closeLiveSession = Effect.fn("ComputeSessionService.closeLiveSession")(
    function* (live: LiveComputeSession, generation: ComputeSessionGeneration) {
      if (live.startupFiber !== null) yield* Fiber.interrupt(live.startupFiber);
      // A shutdown request that fails is not a reason to keep the process: the
      // scope closing below is what actually ends it.
      if (live.channel !== null)
        yield* live.channel.shutdown({ expectedGeneration: generation }).pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }),
          Effect.tapError((cause) =>
            Effect.logWarning("compute session shutdown request failed", {
              projectId: live.projectId,
              sessionId: live.sessionId,
              message: cause.message,
            }),
          ),
          Effect.ignore,
        );
      // Ending the stream may already have retired the session through the
      // drain; `endSession` is written so whichever arrives second finds a
      // terminal record and returns it unchanged.
      yield* closeRuntimeScope(live);
      const record = yield* endSessionUnderLease(live, STOP_DETAIL);
      yield* retireLiveSession(live);
      return record;
    },
    (effect) => effect.pipe(Effect.uninterruptible),
  );

  /** Announces the stop, or reports that the session has already ended. */
  const beginStop = Effect.fn("ComputeSessionService.beginStop")(function* (
    live: LiveComputeSession,
  ) {
    const record = yield* Ref.get(live.recordRef);
    if (TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status)) return null;
    // A second stop while the first is in flight is not an error; it is a
    // user pressing the button twice.
    if (record.status !== "stopping") {
      if (
        record.lifetime === "fresh" &&
        record.status === "ready" &&
        (yield* Ref.get(live.pendingRef)).size === 0
      )
        live.ending.finished = true;
      yield* setSessionStatus("stop", live, "stopping");
      yield* appendJournal("stop", live, "session-stopping", null, null);
      yield* cancelEverything("stop", live, STOP_DETAIL, "cancelled");
    }
    return record.generation;
  });

  const stopSession = Effect.fn("ComputeSessionService.stopSession")(
    function* (input: ComputeStopSessionInput & { readonly closeReason?: string }) {
      const live = yield* requireLiveSession("stop", input.projectId, input.sessionId);
      const generation = yield* live.mutation
        .withPermits(1)(
          Effect.gen(function* () {
            const record = yield* Ref.get(live.recordRef);
            yield* requireCurrentGeneration("stop", live, record, input.expectedGeneration);
            // Admission shares the submission lock: a stale idle read cannot cancel new work.
            if (
              input.onlyIfIdle &&
              (record.status !== "ready" ||
                record.activity !== "idle" ||
                live.holds > 0 ||
                (yield* Ref.get(live.pendingRef)).size > 0)
            ) {
              return yield* computeError(
                "stop",
                "session-not-running",
                "The session changed or is busy. Wait for it to finish before switching environments.",
              );
            }
            if (input.closeReason !== undefined) live.closeReason = shortText(input.closeReason);
            return yield* beginStop(live);
          }),
        )
        .pipe(
          live.dispatchLock.withPermits(1),
          Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
        );
      if (generation === null) {
        yield* retireLiveSession(live);
        return yield* Ref.get(live.recordRef);
      }
      return yield* closeLiveSession(live, generation).pipe(
        Effect.tapError((error) => failClosedOnPersistenceError(live, error)),
      );
    },
    (effect) => effect.pipe(Effect.uninterruptible),
  );

  /** One owned lifetime using the ordinary transport, transcript and stop path. */
  const runOnceSessionEffect = Effect.fn("ComputeSessionService.runOnceSession")(
    function* (
      live: LiveComputeSession,
      ready: Deferred.Deferred<ComputeSessionRecord, ComputeOperationError>,
      request: NonNullable<ComputeStartSessionInput["runOnce"]>,
    ): Effect.fn.Return<void, ComputeOperationError> {
      const record = yield* Deferred.await(ready);
      yield* submitExecution({
        projectId: live.projectId,
        sessionId: live.sessionId,
        expectedGeneration: record.generation,
        ...request,
      });
      // Completion is signalled only after the result/output receipts are durable.
      yield* Deferred.await(live.runOnceDone);
    },
    (effect, live, _ready, request) =>
      effect.pipe(
        Effect.tapError((error) =>
          live.mutation.withPermits(1)(
            Effect.gen(function* () {
              const record = yield* Ref.get(live.recordRef);
              if (request.publishResults === true && request.source._tag === "document") {
                const scriptPath = request.source.path;
                const finishedAt = record.closedAt ?? (yield* nowIso);
                yield* Effect.tryPromise({
                  try: () =>
                    recordFailedResultAttempt(
                      { computeDir: config.computeDir },
                      {
                        scriptPath,
                        projectId: live.projectId,
                        sessionId: live.sessionId,
                        executionId: request.executionId,
                      },
                      {
                        status:
                          record.status === "stopping" ||
                          record.status === "stopped" ||
                          error.reason === "session-terminal"
                            ? "cancelled"
                            : "failed",
                        finishedAt,
                        message: shortText(error.message),
                        hasExecution: false,
                      },
                    ),
                  catch: (cause) =>
                    computeError(
                      "start",
                      "persistence-failed",
                      "The failed result attempt could not be recorded.",
                      cause,
                    ),
                }).pipe(Effect.ignore({ log: true }));
              }
              if (
                TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status) ||
                record.status === "stopping"
              )
                return;
              const next = { ...record, lostReason: shortText(error.message) };
              yield* persistSession("stop", next);
              yield* Ref.set(live.recordRef, next);
              yield* publishSession(next);
            }),
          ),
        ),
        Effect.ensuring(
          Effect.gen(function* () {
            const generation = yield* live.mutation.withPermits(1)(beginStop(live));
            if (generation === null) yield* retireLiveSession(live);
            else yield* closeLiveSession(live, generation);
          }).pipe(Effect.orDie),
        ),
      ),
  );

  const runOnceSession = (
    live: LiveComputeSession,
    ready: Deferred.Deferred<ComputeSessionRecord, ComputeOperationError>,
    request: NonNullable<ComputeStartSessionInput["runOnce"]>,
  ): Effect.Effect<void, ComputeOperationError> => runOnceSessionEffect(live, ready, request);

  const listSessions = Effect.fn("ComputeSessionService.listSessions")(function* (
    input: ComputeListSessionsInput,
  ) {
    yield* ensureProjectRecovered("list", input.projectId);
    const stored = yield* store
      .loadSessions(input.projectId)
      .pipe(Effect.mapError(persistenceError("list", "Unable to read compute sessions.")));
    const merged = new Map(stored.map((record) => [record.sessionId, record] as const));
    for (const session of (yield* Ref.get(sessionsRef)).values()) {
      if (session.projectId !== input.projectId) continue;
      // A live record is fresher than the file by exactly the fields that are
      // deliberately not written on every line of output.
      merged.set(session.sessionId, yield* Ref.get(session.recordRef));
    }
    return [...merged.values()].toSorted((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
  });

  const getSession = Effect.fn("ComputeSessionService.getSession")(function* (
    input: ComputeGetSessionInput,
  ) {
    yield* ensureProjectRecovered("get", input.projectId);
    const live = (yield* Ref.get(sessionsRef)).get(sessionKey(input.projectId, input.sessionId));
    if (live !== undefined) {
      const record = yield* Ref.get(live.recordRef);
      // Close acknowledgement may recover via this read after a lost RPC.
      // A terminal answer must not precede physical owned-runtime cleanup.
      if (TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status)) yield* retireLiveSession(live);
      return yield* Ref.get(live.recordRef);
    }
    return yield* loadStoredSession("get", input.projectId, input.sessionId);
  });

  const listExecutions = Effect.fn("ComputeSessionService.listExecutions")(function* (
    input: ComputeListExecutionsInput,
  ) {
    yield* ensureProjectRecovered("list", input.projectId);
    const stored = yield* store
      .loadExecutions(input.projectId, input.sessionId)
      .pipe(Effect.mapError(persistenceError("list", "Unable to read the session history.")));
    const live = (yield* Ref.get(sessionsRef)).get(sessionKey(input.projectId, input.sessionId));
    if (live === undefined) return stored;
    const pending = yield* Ref.get(live.pendingRef);
    return stored.map((execution) => pending.get(execution.request.executionId) ?? execution);
  });

  const listOutputs = Effect.fn("ComputeSessionService.listOutputs")(function* (
    input: ComputeListOutputsInput,
  ) {
    yield* ensureProjectRecovered("outputs", input.projectId);
    return yield* store
      .loadOutputs(input.projectId, input.sessionId, input.executionId)
      .pipe(Effect.mapError(persistenceError("outputs", "Unable to read the transcript.")));
  });

  const historyExecutionRefs = (input: ComputeGetSessionInput) =>
    store
      .loadHistoryRefs(input.projectId, input.sessionId)
      .pipe(Effect.mapError(persistenceError("list", "Unable to read the session history.")));

  const historyExecutions = Effect.fn("ComputeSessionService.historyExecutions")(function* (
    input: ComputeGetSessionInput & { readonly executionIds: ReadonlyArray<ComputeExecutionId> },
  ) {
    const live = (yield* Ref.get(sessionsRef)).get(sessionKey(input.projectId, input.sessionId));
    const pending = live === undefined ? undefined : yield* Ref.get(live.pendingRef);
    const executions = yield* Effect.forEach(
      input.executionIds,
      (id) => {
        const active = pending?.get(id);
        return active === undefined
          ? store.loadExecution(input.projectId, input.sessionId, id, true)
          : Effect.succeed(active);
      },
      { concurrency: 8 },
    ).pipe(Effect.mapError(persistenceError("list", "Unable to read the session history.")));
    return executions.filter((execution) => execution !== null);
  });

  const listJournal = Effect.fn("ComputeSessionService.listJournal")(function* (
    input: ComputeGetSessionInput,
  ) {
    yield* ensureProjectRecovered("get", input.projectId);
    return yield* store
      .loadJournal(input.projectId, input.sessionId)
      .pipe(Effect.mapError(persistenceError("get", "Unable to read what the session did.")));
  });

  const resolveOutputImage = (ref: ComputeOutputResourceRef) =>
    store
      .resolveOutputImage(ref)
      .pipe(Effect.mapError(persistenceError("resolve", "Unable to resolve the compute output.")));

  const resolveOutputResource = (ref: ComputeOutputResourceRef) =>
    store
      .resolveOutputResource(ref)
      .pipe(Effect.mapError(persistenceError("resolve", "Unable to resolve the compute output.")));

  const subscribeSessions = Effect.fn("ComputeSessionService.subscribeSessions")(function* (
    input: ComputeSubscribeSessionsInput,
  ) {
    yield* ensureProjectRecovered("subscribe", input.projectId);
    const receipt = yield* ComputeWorkspaceAdmission;
    const changes = yield* notifications.subscribe(
      notificationOwner(input.projectId, receipt?.scope),
    );
    // Subscribe before the durable read. Each subscription starts at zero,
    // including one whose initial project has no sessions to snapshot.
    const sessions = yield* listSessions({ projectId: input.projectId });
    // A project UUID can span many roots. Do not re-resolve workspace authority
    // for other roots' snapshots. Delivery still rechecks every matching record.
    const snapshots = sessions
      .filter((session) => ownsRecord(receipt, session))
      .map((session) => ({
        _tag: "session-snapshot" as const,
        eventSequence: 0,
        session,
      }));
    return Stream.concat(Stream.fromIterable(snapshots), changes);
  });

  const idleTimeoutMs = options.idleTimeoutMs;

  /** Ready, nothing running or queued, and not a one-run lifetime that ends by itself. */
  const isIdle = Effect.fn("ComputeSessionService.isIdle")(function* (live: LiveComputeSession) {
    const record = yield* Ref.get(live.recordRef);
    const queue = yield* Ref.get(live.queueRef);
    const idle =
      record.lifetime !== "fresh" &&
      record.status === "ready" &&
      record.activity === "idle" &&
      live.holds === 0 &&
      queue.active === null &&
      queue.pending.length === 0;
    return idle ? record : null;
  });

  /**
   * Stops an idle session to make room and records why, so its owner learns what happened: a
   * person on the tab, an agent on its next call. A run that arrived after the check wins.
   */
  const closeIdleSession = Effect.fn("ComputeSessionService.closeIdleSession")(function* (
    live: LiveComputeSession,
    record: ComputeSessionRecord,
    reason: string,
  ) {
    return yield* stopSession({
      projectId: live.projectId,
      sessionId: live.sessionId,
      expectedGeneration: record.generation,
      onlyIfIdle: true,
      closeReason: reason,
    }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  const sweepIdleSessions = Effect.gen(function* () {
    if (idleTimeoutMs === null) return;
    const now = yield* Clock.currentTimeMillis;
    for (const live of (yield* Ref.get(sessionsRef)).values()) {
      const record = yield* Ref.get(live.recordRef);
      if (record.status !== "ready" || record.activity !== "idle") continue;
      const queue = yield* Ref.get(live.queueRef);
      if (queue.active !== null || queue.pending.length > 0) continue;
      const idleForMs = now - Date.parse(record.lastActivityAt);
      if (Number.isNaN(idleForMs) || idleForMs < idleTimeoutMs) continue;
      yield* Effect.logInfo("compute session stopped after being idle", {
        projectId: live.projectId,
        sessionId: live.sessionId,
        idleForMs,
      });
      yield* stopSession({
        projectId: live.projectId,
        sessionId: live.sessionId,
        expectedGeneration: record.generation,
      }).pipe(Effect.ignore);
    }
  });

  /** An agent's session or a script tab; a Console or a notebook holds work built by hand. */
  const givesWay = (owner: ComputeSessionRecord["owner"]) =>
    owner?._tag === "agent" ||
    (owner?._tag === "file" && !owner.path.toLowerCase().endsWith(".ipynb"));

  /**
   * Ends the agent session idle longest, or else the script tab idle longest; never a Console or a
   * notebook. A person may take any idle agent session; an agent leaves one used in the last few
   * minutes alone and learns when it can be taken.
   */
  const reclaimIdleSession = Effect.fn("ComputeSessionService.reclaimIdleSession")(function* (
    requester: ComputeRequester,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const agents: Array<{ live: LiveComputeSession; record: ComputeSessionRecord }> = [];
    const scripts: typeof agents = [];
    let roomInMs: number | null = null;
    for (const live of (yield* Ref.get(sessionsRef)).values()) {
      const record = yield* isIdle(live);
      if (record === null) continue;
      const owner = record.owner;
      if (owner?._tag === "agent") {
        const wait =
          requester === "person"
            ? 0
            : AGENT_SESSION_IN_USE_MS - (now - Date.parse(record.lastActivityAt));
        if (wait <= 0) agents.push({ live, record });
        else roomInMs = Math.min(roomInMs ?? wait, wait);
      } else if (givesWay(owner)) scripts.push({ live, record });
    }
    const longestIdleFirst = (left: (typeof agents)[number], right: (typeof agents)[number]) =>
      left.record.lastActivityAt.localeCompare(right.record.lastActivityAt);
    for (const { live, record } of [
      ...agents.sort(longestIdleFirst),
      ...scripts.sort(longestIdleFirst),
    ]) {
      const reason =
        record.owner?._tag === "agent"
          ? CLOSED_FOR_ROOM_REASON
          : "Closed to make room. Run the file again to bring its variables back.";
      live.ending.idleMs = now - Date.parse(record.lastActivityAt);
      if (!(yield* closeIdleSession(live, record, reason))) continue;
      yield* Effect.logInfo("compute session stopped to make room", {
        projectId: live.projectId,
        sessionId: live.sessionId,
        owner: record.owner?._tag ?? "console",
        requester,
      });
      return { ended: true as const };
    }
    return { ended: false as const, roomInMs };
  });
  /** The open sessions that are idle: those that give way in time, and those only a person closes. */
  const heldIdle = Effect.gen(function* () {
    let idle = 0;
    let kept = 0;
    for (const live of (yield* Ref.get(sessionsRef)).values()) {
      const record = yield* isIdle(live);
      if (record === null) continue;
      if (givesWay(record.owner)) idle += 1;
      else kept += 1;
    }
    return { idle, kept };
  });
  yield* hostCapacity.setReclaim(reclaimIdleSession, heldIdle);

  if (idleTimeoutMs !== null) {
    // A pass every quarter of the timeout keeps the check cheap and bounds how
    // late a session is reclaimed to a fraction of the window a user chose.
    const interval = Duration.millis(
      Math.max(IDLE_SWEEP_MINIMUM_MS, Math.floor(idleTimeoutMs / 4)),
    );
    const sweepLoop: Effect.Effect<never> = Effect.sleep(interval).pipe(
      Effect.andThen(
        sweepIdleSessions.pipe(
          Effect.catchCause((cause) => Effect.logError("compute idle sweep failed", { cause })),
        ),
      ),
      Effect.andThen(Effect.suspend(() => sweepLoop)),
    );
    yield* sweepLoop.pipe(Effect.forkIn(serviceScope));
  }

  // Settle every project's leftovers, or an unopened project says "ready" forever with no process.
  // Recovery is one project at a time under one lock, and a project's own reader may get there first.
  const startupRecovered = yield* Deferred.make<void>();
  yield* Effect.gen(function* () {
    yield* Effect.sleep(STARTUP_RECOVERY_DELAY);
    const projectIds = yield* store.loadProjectIds();
    for (const projectId of projectIds)
      yield* ensureProjectRecovered("list", projectId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("compute sessions of a project could not be recovered", {
            projectId,
            cause,
          }),
        ),
      );
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("compute startup recovery failed", { cause })),
    Effect.ensuring(Deferred.succeed(startupRecovered, undefined)),
    Effect.forkIn(serviceScope),
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      // Every runtime this process started is stopped before the process goes,
      // so a user does not come back to orphaned kernels holding their ports.
      const live = [...(yield* Ref.get(sessionsRef)).values()];
      for (const session of live) session.ending.appQuit = true;
      yield* Effect.forEach(
        live,
        (session) =>
          session.mutation
            .withPermits(1)(beginStop(session))
            .pipe(
              session.dispatchLock.withPermits(1),
              Effect.flatMap((generation) =>
                generation === null ? Effect.void : closeLiveSession(session, generation),
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("compute session did not stop cleanly", {
                  projectId: session.projectId,
                  sessionId: session.sessionId,
                  cause,
                }),
              ),
            ),
        { discard: true, concurrency: 4 },
      );
      yield* Scope.close(serviceScope, Exit.void);
    }),
  );

  const ownsRecord = (receipt: ComputeWorkspaceReceipt | null, record: ComputeSessionRecord) => {
    if (record.workspace === undefined) {
      // Legacy history remains readable at its original root, but cannot become
      // a live grant. Preserve existing transcript/resource addresses.
      return (
        receipt === null ||
        (TERMINAL_COMPUTE_SESSION_STATUSES.has(record.status) &&
          record.workingDirectory === receipt.scope.workspaceRoot)
      );
    }
    return (
      receipt !== null &&
      record.workspace.bindingId === receipt.scope.bindingId &&
      record.workspace.authorityGeneration === receipt.scope.authorityGeneration &&
      record.workspace.workspaceRoot === receipt.scope.workspaceRoot
    );
  };
  const guarded =
    <I extends ComputeGetSessionInput, A, E, R>(
      operation: ComputeOperation,
      action: (input: I) => Effect.Effect<A, E, R>,
    ) =>
    (input: I) =>
      Effect.gen(function* () {
        const receipt = yield* ComputeWorkspaceAdmission;
        if (receipt) yield* receipt.assertCurrent;
        const record = yield* getSession(input);
        if (record && !ownsRecord(receipt, record))
          return yield* computeError(
            operation,
            "workspace-changed",
            "This Compute session belongs to another workspace. Open a session in this workspace.",
          );
        return yield* action(input);
      });
  const settledRunRecorded = (
    sessionId: ComputeSessionId,
    executionId: ComputeExecutionId,
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      unrecordedRuns.delete(runKey(sessionId, executionId));
    });
  const activeWork = Effect.gen(function* () {
    let count = 0;
    for (const live of (yield* Ref.get(sessionsRef)).values()) {
      const queue = yield* Ref.get(live.queueRef);
      count += queue.pending.length + (queue.active === null ? 0 : 1);
    }
    return count;
  });
  const scopedList = Effect.fn("ComputeSessionService.scopedList")(function* (
    input: ComputeListSessionsInput & { readonly sessionId?: ComputeSessionId },
  ) {
    const receipt = yield* ComputeWorkspaceAdmission;
    if (receipt) yield* receipt.assertCurrent;
    if (input.sessionId !== undefined) {
      const record = yield* getSession({ projectId: input.projectId, sessionId: input.sessionId });
      return record !== null && ownsRecord(receipt, record) ? [record] : [];
    }
    return (yield* listSessions(input)).filter((record) => ownsRecord(receipt, record));
  });
  const scopedSubscribe = Effect.fn("ComputeSessionService.scopedSubscribe")(function* (
    input: ComputeSubscribeSessionsInput,
  ) {
    const receipt = yield* ComputeWorkspaceAdmission;
    if (receipt) yield* receipt.assertCurrent;
    const stream = yield* subscribeSessions(input);
    return stream.pipe(
      // End a stale subscription instead of silently retaining a dead feed.
      Stream.takeWhileEffect(() =>
        receipt
          ? receipt.assertCurrent.pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(true),
      ),
      Stream.filterEffect((event) =>
        Effect.gen(function* () {
          const record =
            "session" in event
              ? event.session
              : yield* getSession({ projectId: event.projectId, sessionId: event.sessionId });
          return record !== null && ownsRecord(receipt, record);
        }).pipe(Effect.orElseSucceed(() => false)),
      ),
    );
  });
  const scopedStart = Effect.fn("ComputeSessionService.scopedStart")(function* (
    input: ComputeStartSessionInput,
  ) {
    const receipt = yield* ComputeWorkspaceAdmission;
    if (receipt)
      yield* receipt.assertCurrent.pipe(
        Effect.mapError((error) => markComputeStep(error, "admission")),
        Effect.tapError((error) => observeRefusedStart(input, error)),
      );
    const existing = yield* getSession(input);
    if (existing && !ownsRecord(receipt, existing))
      return yield* computeError(
        "start",
        "workspace-changed",
        "This session identifier belongs to another workspace.",
      );
    return yield* startSession(input);
  });

  return ComputeSessionService.of({
    get runtimeDescriptors() {
      return bindings.map(descriptorFor);
    },
    runtimeInventory,
    inspectRuntimes,
    verifyRuntime,
    managedRuntimeStatus,
    manageRuntime,
    cancelManagedRuntime,
    addPythonLibrary,
    startSession: scopedStart,
    submitExecution: guarded("submit", submitExecution),
    submitExecutions: guarded("submit", submitExecutions),
    cancelExecution: guarded("cancel", cancelExecution),
    interruptSession: guarded("interrupt", interruptSession),
    inspectVariables: guarded("variables", inspectVariables),
    readTable: guarded("table", readTable),
    restartSession: guarded("restart", restartSession),
    stopSession: guarded("stop", stopSession),
    listSessions: scopedList,
    getSession: guarded("get", getSession),
    listExecutions: guarded("list", listExecutions),
    historyExecutionRefs: guarded("list", historyExecutionRefs),
    historyExecutions: guarded("list", historyExecutions),
    listOutputs: guarded("outputs", listOutputs),
    listJournal: guarded("list", listJournal),
    resolveOutputImage,
    resolveOutputResource,
    subscribeSessions: scopedSubscribe,
    settledRuns: Stream.fromPubSub(settledRuns),
    settledRunRecorded,
    activeWork,
    startupRecovered: Deferred.await(startupRecovered),
  });
});

/**
 * Acquire runtime discovery/process ports during layer construction so a missing runtime fails at
 * startup, not first panel use. Inject language runtimes rather than branching the coordinator.
 */
export const layerWithRuntimeBindings = <E, R>(
  bindings: Effect.Effect<ReadonlyArray<ComputeRuntimeBinding>, E, R>,
  options: ComputeSessionServiceOptions = DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS,
  projectOutputObserverLayer: Layer.Layer<ComputeProjectOutputObserver> = disabledProjectOutputObserverLayer,
) =>
  Layer.effect(ComputeSessionService, make).pipe(
    Layer.provide(ComputeHostCapacity.layer),
    Layer.provide(Layer.effect(ComputeRuntimeBindings, bindings)),
    Layer.provide(Layer.succeed(ComputeSessionServiceConfig, options)),
    Layer.provide(projectOutputObserverLayer),
  );
