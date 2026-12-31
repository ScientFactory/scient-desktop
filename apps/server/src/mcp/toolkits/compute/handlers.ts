// oxlint-disable effecttsgo/node-builtin-import -- execution ids are random UUIDs.
import * as NodeCrypto from "node:crypto";

import {
  AnalysisRunId,
  AnalysisSourceRevision,
  type AnalysisOperationError,
  type AnalysisRunSnapshot,
} from "@t3tools/contracts/scientAnalysis";
import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeSessionId,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  ComputeToolkitId,
  type ComputeExecutionRecord,
  type ComputeManagedRuntimeStatus,
  type ComputeOutput,
  type ComputeSessionRecord,
  type ComputeSessionStreamEvent,
  type ComputeRunHistoryInput,
  type ComputeSubmitProjectExecutionInput,
} from "@t3tools/contracts/scient-compute";
import { ComputeResultParameterValues } from "@t3tools/contracts/scientComputeResults";
import { computeRunRoutesForPath, isSqliteScript } from "@t3tools/contracts/scient/computeRunTable";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { missingPythonModule } from "@t3tools/shared/pythonPackages";

import {
  agentComputeLanguageId,
  agentScope,
  computeFailed,
  noteSession,
  refused,
  isLive,
  namedSession,
  ownedSession,
  sessionClosed,
  toolError,
  useOwnedSession,
  type AgentScope,
  type OwnedSession,
} from "./agentComputeScope.ts";
import {
  declaredInputs,
  missingFileMessage,
  outsideWorkspaceMessage,
  projectFilePath,
  similarProjectFiles,
} from "./agentProjectPath.ts";
import { inventorySummary } from "./inventorySummary.ts";
import { missingModuleInText, missingPackage } from "./missingPackage.ts";
import { pythonSetupAdvice, withPythonSetupAdvice } from "./pythonSetup.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import {
  materializeScientDataView,
  saveScientDataView,
  previewScientDataView,
  profileScientData,
} from "./dataHandlers.ts";
import { SAVED_SESSION_REPEATS_WRITES } from "../../../scient/compute/ComputeConsoleNotebook.ts";
import { chosenRuntime } from "../../../scient/compute/ComputeSessionService.ts";
import {
  atComputeStep,
  computeRunStatus,
  forgetComputeSession,
  noteComputeCall,
  noteFreshRun,
} from "../../../telemetry/ComputeCallFacts.ts";
import {
  failedStartOf,
  refusedRun,
  unstartedProgramOf,
} from "../../../telemetry/ComputeFailures.ts";
import { programRunAttribution } from "../../../telemetry/FailureAttribution.ts";
import {
  noteToolFailureClass,
  noteToolFailureOwner,
  withFailureClass,
} from "../../../telemetry/ScientMcpAnalytics.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import { computeTranscript, prepareTranscript } from "./computeTranscript.ts";
import { endedSessionMessage, OWN_SESSION } from "./sessionNotice.ts";
import { fileSessionLanguage, matchSavedScript } from "./savedScriptMatch.ts";
import { exportScientResults, verifyScientResults } from "./handoffHandlers.ts";
import {
  editScientNotebook,
  readScientNotebook,
  runScientNotebook,
  stopScientNotebook,
} from "./notebookHandlers.ts";
import {
  checkScientResults,
  compareScientResults,
  listScientResults,
  runScientResults,
  scientResultMarkdown,
  scriptForAgent,
} from "./resultHandlers.ts";
import {
  ScientComputeToolkit,
  type AgentFileParameters,
  type ComputeToolImage,
  type ComputeToolMissingPackage,
  type ComputeToolRun,
  type ComputeToolSession,
} from "./tools.ts";

const DEFAULT_RUN_WAIT_SECONDS = 120;
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "lost",
]);
const MAXIMUM_IMAGES = 6;
const MAXIMUM_IMAGE_BYTES = 4 * 1024 * 1024;
const RECENT_RUNS = 5;

/**
 * A run still going when the wait ended. scient_compute_output returns at once by default, so the
 * note names a call that waits rather than one an agent would repeat in a tight loop.
 */
const stillRunning = (sessionId: string, runId: string) =>
  `(still running; to wait for it, call scient_compute_output with session '${sessionId}', run '${runId}' and waitSeconds up to 1800)`;
/** The same for a file run outside any session, which scient_compute_run_file reads back. */
const fileStillRunning = (path: string, runId: string) =>
  `(still running; to wait for it, call scient_compute_run_file with path '${path}', run '${runId}' and waitSeconds up to 1800)`;

/** The saved script a one-run session ran from a clean start, or null for any other run. */
const cleanRunPath = (session: ComputeSessionRecord, execution: ComputeExecutionRecord | null) => {
  const source = execution?.request.source;
  return session.lifetime === "fresh" && source?._tag === "document" && source.origin === "file"
    ? source.path
    : null;
};

function ownerLabel(session: ComputeSessionRecord, threadId: string): string {
  const owner = session.owner;
  if (owner?._tag === "file") return `file ${owner.path}`;
  if (owner?._tag === "agent") {
    return owner.threadId === threadId ? "agent (this chat)" : "agent (another chat)";
  }
  return "user";
}

function sessionSummary(session: ComputeSessionRecord, threadId: string): ComputeToolSession {
  return {
    session: session.sessionId,
    language: session.languageId,
    owner: ownerLabel(session, threadId),
    status: session.status,
    busy: session.activeExecutionId !== null || session.pendingCount > 0,
  };
}

function sourceLabel(execution: ComputeExecutionRecord, threadId: string): string {
  const { actor, source } = execution.request;
  const who =
    actor === undefined ? "user" : actor.threadId === threadId ? "agent (this chat)" : "agent";
  if (source._tag === "console") return `${who}: code`;
  const lines =
    source.range === null ? "" : ` lines ${source.range.startLine + 1}–${source.range.endLine + 1}`;
  const unsaved = source.bufferState === "dirty" ? " (unsaved)" : "";
  return `${who}: ${source.origin}${lines} of ${source.path}${unsaved}`;
}

const decodeExecutionId = Schema.decodeUnknownOption(ComputeExecutionId);
const decodeAnalysisRunId = Schema.decodeUnknownOption(AnalysisRunId);

const findSession = (scope: AgentScope, sessionId: string) =>
  scope.gateway
    .getSession({ cwd: scope.cwd, sessionId: ComputeSessionId.make(sessionId) })
    .pipe(Effect.mapError(computeFailed));

type FoundRun =
  | {
      readonly _tag: "session";
      readonly session: ComputeSessionRecord;
      /** Null while a one-run session starts, or when it ended before the run began. */
      readonly execution: ComputeExecutionRecord | null;
    }
  | { readonly _tag: "file"; readonly run: AnalysisRunSnapshot };

/**
 * The run with this id, wherever in the project it ran. Null means no store has it. A store that
 * could not be read is a failure, unless the other one has the run.
 */
const findRun = Effect.fn("ScientComputeToolkit.findRun")(function* (
  scope: AgentScope,
  runId: string,
) {
  const executionId = decodeExecutionId(runId);
  const sessionRun = Option.isNone(executionId)
    ? Result.succeed(null)
    : yield* scope.gateway
        .findRun({ cwd: scope.cwd, executionId: executionId.value })
        .pipe(Effect.mapError(computeFailed), Effect.result);
  if (Result.isSuccess(sessionRun) && sessionRun.success !== null) {
    return { _tag: "session", ...sessionRun.success } satisfies FoundRun;
  }
  const id = decodeAnalysisRunId(runId);
  const fileRun = Option.isNone(id)
    ? null
    : yield* scope.gateway.getFileRun({ cwd: scope.cwd, runId: id.value }).pipe(
        Effect.catchIf(
          (error) => error.reason === "run-not-found",
          () => Effect.succeed(null),
        ),
        Effect.mapError(computeFailed),
      );
  if (fileRun !== null) return { _tag: "file", run: fileRun } satisfies FoundRun;
  if (Result.isFailure(sessionRun)) return yield* sessionRun.failure;
  return null;
});

/** What the agent named instead of a session it can use, and the call that would work. */
const missingSessionMessage = Effect.fn("ScientComputeToolkit.missingSessionMessage")(function* (
  scope: AgentScope,
  sessionId: string,
  ended: ComputeSessionRecord | null,
) {
  if (ended !== null) return endedSessionMessage(ended);
  // The session was looked up by name, so a failed run lookup changes only this hint.
  const run = yield* findRun(scope, sessionId).pipe(Effect.orElseSucceed(() => null));
  if (run?._tag === "session") {
    return `'${sessionId}' is a run, not a session. Call scient_compute_output with session '${run.session.sessionId}' and run '${sessionId}'.`;
  }
  if (run?._tag === "file") {
    return `'${sessionId}' is a file run, not a session. Call scient_compute_run_file with path '${run.run.source.relativePath}' and run '${sessionId}'.`;
  }
  const live = yield* scope.gateway.listSessions({ cwd: scope.cwd }).pipe(
    Effect.map((sessions) => sessions.filter(isLive)),
    Effect.orElseSucceed((): ReadonlyArray<ComputeSessionRecord> => []),
  );
  const listed =
    live.length === 0
      ? "No session is live."
      : `Live sessions: ${live
          .slice(0, 8)
          .map(
            (session) =>
              `'${session.sessionId}' (${session.languageId}, ${ownerLabel(session, scope.threadId)})`,
          )
          .join(", ")}.`;
  return `There is no session '${sessionId}' in this chat's workspace (${scope.cwd}). ${listed} Omit session to use ${OWN_SESSION}.`;
});

/** Runtime operations need a live session; reading history works on stopped ones too. */
const requireSession = Effect.fn("ScientComputeToolkit.requireSession")(function* (
  scope: AgentScope,
  sessionId: string,
  need: "live" | "existing" = "live",
) {
  yield* atComputeStep("session");
  const session = yield* findSession(scope, sessionId);
  if (session !== null) yield* noteSession(session, { sessionUse: "named" });
  if (session !== null && (need === "existing" || isLive(session))) return session;
  return yield* toolError(
    "session-not-found",
    yield* missingSessionMessage(scope, sessionId, session),
  );
});

/**
 * Acts in the live session the agent named, or in its own for this chat and language, started on
 * first use.
 */
const inAgentSession = <A, E extends { readonly message: string }, R>(
  scope: AgentScope,
  named: ComputeSessionRecord | undefined,
  requestedLanguage: string | undefined,
  use: (held: OwnedSession) => Effect.Effect<A, E, R>,
  roomWaitMs: number | null = null,
) =>
  named === undefined
    ? useOwnedSession(
        scope,
        requestedLanguage,
        { _tag: "agent", threadId: scope.threadId },
        use,
        roomWaitMs,
      )
    : Effect.suspend(() => use(namedSession(scope, named))).pipe(
        // The agent chose this session, so its end is reported instead of starting another.
        Effect.catchIf(sessionClosed, (error) =>
          requireSession(scope, named.sessionId).pipe(Effect.andThen(Effect.fail(error))),
        ),
        Effect.mapError(computeFailed),
      );

/** Puts a lost-namespace notice on the result's session, where the agent reads its state. */
const withNotice = <A extends { readonly session: ComputeToolSession }>(
  result: A,
  { notice, delivered }: OwnedSession,
): Effect.Effect<A> =>
  notice === null
    ? Effect.succeed(result)
    : delivered.pipe(Effect.as({ ...result, session: { ...result.session, notice } }));

const isFinished = (execution: ComputeExecutionRecord) =>
  execution.result !== null && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(execution.result.status);

const subscribeSessions = (scope: AgentScope) =>
  scope.gateway.subscribeSessions({ cwd: scope.cwd }).pipe(Effect.mapError(computeFailed));

/** A fresh session can end before producing any execution receipt. */
const awaitFinished = (
  events: Stream.Stream<ComputeSessionStreamEvent>,
  sessionId: ComputeSessionId,
  executionId: ComputeExecutionId,
  waitSeconds: number,
  fresh = false,
) =>
  events.pipe(
    Stream.filter(
      (event) =>
        (event._tag === "execution-updated" &&
          event.sessionId === sessionId &&
          event.execution.request.executionId === executionId &&
          isFinished(event.execution)) ||
        (fresh &&
          (event._tag === "session-updated" || event._tag === "session-snapshot") &&
          event.session.sessionId === sessionId &&
          TERMINAL_COMPUTE_SESSION_STATUSES.has(event.session.status)),
    ),
    Stream.runHead,
    Effect.timeoutOption(Duration.seconds(waitSeconds)),
    Effect.map(Option.flatten),
    Effect.map(
      Option.flatMap((event) =>
        event._tag === "execution-updated" ? Option.some(event.execution) : Option.none(),
      ),
    ),
  );

const readExecution = (
  scope: AgentScope,
  session: ComputeSessionRecord,
  executionId: ComputeExecutionId,
) =>
  scope.gateway
    .getExecution({ cwd: scope.cwd, sessionId: session.sessionId, executionId })
    .pipe(Effect.mapError(computeFailed));

/** A run id no session and no file run has, and what the agent can read instead. */
const unknownRun = Effect.fn("ScientComputeToolkit.unknownRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  runId: string,
) {
  const recent = (yield* scope.gateway
    .listExecutions({ cwd: scope.cwd, sessionId: session.sessionId, limit: 5 })
    .pipe(Effect.mapError(computeFailed)))
    .map((entry) => `'${entry.request.executionId}'`)
    .join(", ");
  return yield* toolError(
    "session-not-found",
    `There is no run '${runId}' in session '${session.sessionId}' or elsewhere in this chat's workspace.${recent === "" ? "" : ` Latest runs in this session: ${recent}.`} Omit run to read the latest.`,
  );
});

/**
 * Waits for a session run, then reads the session and the run again. `execution` stays null while
 * a one-run session starts, or when it ended before its run began.
 */
const waitedRun = Effect.fn("ScientComputeToolkit.waitedRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  executionId: ComputeExecutionId,
  waitSeconds: number,
) {
  let execution = yield* readExecution(scope, session, executionId);
  if ((execution === null ? isLive(session) : !isFinished(execution)) && waitSeconds > 0) {
    execution = yield* Effect.scoped(
      Effect.gen(function* () {
        const events = yield* subscribeSessions(scope);
        // Only session snapshots are replayed. A completion before subscription is on disk.
        const latest = yield* readExecution(scope, session, executionId);
        if (latest !== null && isFinished(latest)) return latest;
        yield* awaitFinished(
          events,
          session.sessionId,
          executionId,
          waitSeconds,
          session.lifetime === "fresh",
        );
        return yield* readExecution(scope, session, executionId);
      }),
    );
  }
  return { session: yield* refreshed(scope, session), execution };
});

/** The module a Python run stopped on, with the Python that lacked it and the call that adds it. */
function missingInSession(
  session: ComputeSessionRecord,
  outputs: ReadonlyArray<ComputeOutput>,
): ComputeToolMissingPackage | null {
  if (session.languageId !== "python") return null;
  let module: string | null = null;
  for (const output of outputs) {
    if (output._tag === "diagnostic" && output.diagnostic.errorName === "ModuleNotFoundError")
      module = missingPythonModule(output.diagnostic.message);
  }
  if (module === null) return null;
  return missingPackage({
    module,
    python:
      session.runtime === null
        ? "unknown"
        : `${session.runtime.executable} (Python ${session.runtime.languageVersion})`,
    session: session.sessionId,
  });
}

/**
 * Notes how a run stands, and why it never ran when its session did not start or refused it, so
 * that differs from code that failed.
 */
const noteRun = Effect.fn("ScientComputeToolkit.noteRun")(function* (
  session: ComputeSessionRecord,
  execution: ComputeExecutionRecord,
) {
  yield* atComputeStep("output");
  const { result } = execution;
  const runStatus = computeRunStatus(result?.status);
  const unstarted =
    result !== null && result.startedAt === null && runStatus !== "failed"
      ? failedStartOf(session.sessionId)
      : undefined;
  yield* noteSession(session, { runStatus, ...unstarted?.facts });
  if (unstarted !== undefined)
    yield* noteToolFailureClass(unstarted.failureClass, unstarted.failureOwner);
  if (result === null || runStatus !== "failed") return;
  // A run Scient refused also ends in "failed", though none of its code ran.
  const refusal = refusedRun(result);
  if (refusal === undefined) return;
  yield* noteComputeCall({ ...refusal.facts });
  yield* noteToolFailureClass(refusal.failureClass, refusal.failureOwner);
});

/** What a finished run without output says: why it never ran, when its session did not start. */
const neverRan = (
  session: ComputeSessionRecord,
  result: NonNullable<ComputeExecutionRecord["result"]>,
) => {
  const known = result.startedAt === null ? failedStartOf(session.sessionId) : undefined;
  return known === undefined
    ? "(no output)"
    : withPythonSetupAdvice(
        `This code did not run: ${session.lostReason ?? "its runtime did not start."}`,
        known,
      );
};

/** Reads a run back as text plus figure images the model can look at. */
const describeRun = Effect.fn("ScientComputeToolkit.describeRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  execution: ComputeExecutionRecord,
  includeImages: boolean,
) {
  const executionId = execution.request.executionId;
  yield* noteRun(session, execution);
  const { outputs, corruptLineCount } = yield* scope.gateway
    .listOutputs({ cwd: scope.cwd, sessionId: session.sessionId, executionId })
    .pipe(Effect.mapError(computeFailed));
  // Read figures before writing the text, so its numbers match the images actually attached.
  const prepared = prepareTranscript(outputs);
  const { figures } = prepared;
  const attached = figures.map(() => false);
  const images: ComputeToolImage[] = [];
  if (includeImages) {
    for (const [index, figure] of figures.entries()) {
      if (images.length >= MAXIMUM_IMAGES) break;
      const output = yield* scope.gateway
        .readOutput(
          {
            projectId: session.projectId,
            sessionId: session.sessionId,
            executionId,
            contentHash: figure.contentHash,
          },
          figure.kind,
        )
        .pipe(Effect.orElseSucceed(() => null));
      if (output === null || output.bytes.byteLength > MAXIMUM_IMAGE_BYTES) continue;
      attached[index] = true;
      images.push({
        mediaType: figure.mediaType as ComputeToolImage["mediaType"],
        data: Buffer.from(output.bytes).toString("base64"),
      });
    }
  }
  const transcript = computeTranscript(prepared, { attached, corruptLineCount });
  const result = execution.result;
  const finished = result !== null && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(result.status);
  const run: ComputeToolRun = {
    run: executionId,
    status: result?.status ?? "queued",
    source: sourceLabel(execution, scope.threadId),
    submittedAt: execution.request.submittedAt,
    finishedAt: result?.finishedAt ?? null,
    output: finished
      ? transcript.text.length > 0
        ? transcript.text
        : neverRan(session, result)
      : `${transcript.text.length > 0 ? `${transcript.text}\n` : ""}${stillRunning(session.sessionId, executionId)}`,
    figures: transcript.figures.length,
    ...(execution.request.parameters === undefined
      ? {}
      : { parameters: execution.request.parameters }),
    ...(execution.request.inputs === undefined ? {} : { inputs: execution.request.inputs }),
  };
  const missing = missingInSession(session, outputs);
  return {
    session: sessionSummary(session, scope.threadId),
    run,
    ...(missing === null ? {} : { missing }),
    ...(result?.writtenFiles === undefined ? {} : { wrote: result.writtenFiles }),
    ...(result?.changedFiles === undefined ? {} : { changed: result.changedFiles }),
    ...(images.length > 0 ? { images } : {}),
  };
});

/** A one-run session's run before it has output: still starting, or over before it began. */
const describeUnstartedRun = Effect.fn("ScientComputeToolkit.describeUnstartedRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  runId: ComputeExecutionId,
  source = `${ownerLabel(session, scope.threadId)}: saved script`,
  setup: Pick<ComputeToolRun, "parameters" | "inputs"> = {},
) {
  if (!isLive(session)) {
    const known = failedStartOf(session.sessionId);
    return yield* withFailureClass(
      toolError(
        "compute-failed",
        withPythonSetupAdvice(
          session.lostReason ?? "The runtime stopped before the script ran.",
          known,
        ),
      ),
      known?.failureClass ?? "compute_session_ended",
      known?.failureOwner ?? (session.status === "stopped" ? "cancelled" : "unknown"),
      known?.facts,
    );
  }
  const run: ComputeToolRun = {
    run: runId,
    status: "queued",
    source,
    submittedAt: session.createdAt,
    finishedAt: null,
    output: `(runtime is starting) ${stillRunning(session.sessionId, runId)}`,
    figures: 0,
    ...setup,
  };
  return { session: sessionSummary(session, scope.threadId), run };
});

const refreshed = (scope: AgentScope, session: ComputeSessionRecord) =>
  scope.gateway.getSession({ cwd: scope.cwd, sessionId: session.sessionId }).pipe(
    Effect.map((current) => current ?? session),
    Effect.orElseSucceed(() => session),
  );

/** Its submission error stays as the service gave it, so a closed session can be told apart. */
const submitAgentExecution = Effect.fn("ScientComputeToolkit.submitAgentExecution")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  input: Pick<ComputeSubmitProjectExecutionInput, "code" | "source"> & {
    readonly waitSeconds?: number | undefined;
  },
) {
  const executionId = ComputeExecutionId.make(NodeCrypto.randomUUID());
  yield* atComputeStep("submit");
  const submitted = yield* Effect.scoped(
    Effect.gen(function* () {
      // Subscribe before submitting so a fast run cannot finish unobserved.
      const finished = yield* awaitFinished(
        yield* subscribeSessions(scope),
        session.sessionId,
        executionId,
        input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS,
      ).pipe(Effect.forkScoped);
      const execution = yield* scope.gateway.submitExecution({
        cwd: scope.cwd,
        sessionId: session.sessionId,
        executionId,
        expectedGeneration: session.generation,
        code: input.code,
        source: input.source,
        actor: { _tag: "agent", threadId: scope.threadId },
      });
      yield* atComputeStep("execution");
      if (isFinished(execution)) return execution;
      const done = yield* Fiber.join(finished);
      return Option.getOrElse(done, () => execution);
    }),
  );
  return isFinished(submitted)
    ? submitted
    : ((yield* readExecution(scope, session, executionId)) ?? submitted);
});

export const runScientCompute = Effect.fn("ScientComputeToolkit.run")(function* (input: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly session?: string | undefined;
  readonly waitSeconds?: number | undefined;
  readonly includeImages?: boolean | undefined;
}) {
  const scope = yield* agentScope();
  yield* noteComputeCall({ entry: "console" });
  const requestedSession =
    input.session === undefined ? undefined : yield* requireSession(scope, input.session);
  yield* atComputeStep("request");
  const language =
    requestedSession?.languageId ??
    (input.language === undefined ? undefined : agentComputeLanguageId(input.language));
  // A session the call names decides the language, so an argument it ignores is never read.
  yield* noteComputeCall({ language: language ?? agentComputeLanguageId() });
  const file = yield* matchSavedScript(scope, input.code, language);
  if (file !== undefined) yield* noteComputeCall({ entry: "file" });
  const waitSeconds = input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS;
  const { held, execution } = yield* inAgentSession(
    scope,
    requestedSession,
    file?.language ?? input.language,
    (held) =>
      submitAgentExecution(scope, held.session, {
        code: input.code,
        source: file?.source ?? { _tag: "console" },
        // One wait covers the slot and the run, so a call never takes twice what was asked.
        waitSeconds: Math.max(0, waitSeconds - (held.waitedMs ?? 0) / 1000),
      }).pipe(Effect.map((execution) => ({ held, execution }))),
    waitSeconds * 1000,
  );
  return yield* withNotice(
    yield* describeRun(
      scope,
      yield* refreshed(scope, held.session),
      execution,
      input.includeImages ?? true,
    ),
    held,
  );
});

const MAXIMUM_FILE_RUN_OUTPUT = 64 * 1024;

const isFinishedRun = (run: AnalysisRunSnapshot) => TERMINAL_RUN_STATUSES.has(run.receipt.status);

/** Notes how a program run stands and whose failure it was, as its own `compute-run` says it. */
const noteFileRun = Effect.fn("ScientComputeToolkit.noteFileRun")(function* (
  run: AnalysisRunSnapshot,
) {
  const { runId, status, exitCode } = run.receipt;
  const unstarted = unstartedProgramOf(runId);
  const failure =
    status === "failed" || status === "lost"
      ? programRunAttribution(status, exitCode, unstarted)
      : undefined;
  yield* noteComputeCall({
    entry: "run-file",
    language: run.runtime.kind,
    runStatus: computeRunStatus(status),
    ...(failure === undefined ? {} : { failureCategory: failure.failureCategory }),
  });
  if (failure === undefined) return;
  if (unstarted === undefined) return yield* noteToolFailureOwner(failure.failureOwner);
  yield* noteComputeCall({ failureStep: "start" });
  yield* noteToolFailureClass(`compute_${unstarted}`, failure.failureOwner);
});

const describeFileRun = (run: AnalysisRunSnapshot) => {
  const output = run.receipt.output.map((chunk) => chunk.text).join("");
  const module =
    run.runtime.kind === "python" && run.receipt.status === "failed"
      ? missingModuleInText(output)
      : null;
  return {
    ...(module === null
      ? {}
      : {
          // A file run has no session to name: the agent's own session uses the same Python.
          missing: missingPackage({
            module,
            python: [run.runtime.executablePath ?? run.runtime.label, run.runtime.version]
              .filter((part) => part !== null)
              .join(" "),
            session: null,
          }),
        }),
    runtime: `${run.runtime.label}${run.runtime.version ? ` ${run.runtime.version}` : ""}`,
    run: {
      run: run.receipt.runId,
      status: run.receipt.status,
      source: `agent: ${run.source.relativePath}`,
      submittedAt: run.receipt.startedAt,
      finishedAt: run.receipt.finishedAt ?? null,
      output: [
        run.receipt.failureMessage,
        output.slice(-MAXIMUM_FILE_RUN_OUTPUT),
        isFinishedRun(run) ? null : fileStillRunning(run.source.relativePath, run.receipt.runId),
      ]
        .filter((part) => part !== null && part !== undefined && part.length > 0)
        .join("\n"),
      figures: run.artifacts.length,
      ...(run.parameters === undefined ? {} : { parameters: run.parameters }),
      ...(run.inputs === undefined ? {} : { inputs: run.inputs }),
    },
    // A separate program reports nothing it wrote; files are only seen changing while it ran.
    wrote: [],
    changed: [...(run.writtenFiles ?? []), ...run.artifacts.map((artifact) => artifact.label)],
  };
};

const OUTSIDE_WORKSPACE_ERRORS: ReadonlySet<unknown> = new Set([
  "WorkspacePathOutsideRootError",
  "WorkspaceFilePathEscapeError",
]);
const isOutsideWorkspace = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "_tag" in cause &&
  OUTSIDE_WORKSPACE_ERRORS.has(cause._tag);

function unreadableFileMessage(scope: AgentScope, path: string, reason: string): string {
  switch (reason) {
    case "WorkspacePathOutsideRootError":
    case "WorkspaceFilePathEscapeError":
      return outsideWorkspaceMessage(scope, path);
    case "WorkspacePathNotFileError":
      return `'${path}' is a folder. Name a script inside it.`;
    case "WorkspaceBinaryFileError":
      return `'${path}' is not a text file. scient_compute_run_file runs saved scripts.`;
    default:
      return `Cannot read '${path}' in this chat's workspace (${scope.cwd}).`;
  }
}

/**
 * The revision a clean run of a saved file made, found by the run itself, so a sweep's runs each
 * report their own numbers. Empty for a run nobody asked to publish; a failed or unfinished run
 * reports nothing either, since its own output says why. `asked` runs always get an answer.
 */
const cleanRunPublication = Effect.fn("ScientComputeToolkit.cleanRunPublication")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  execution: ComputeExecutionRecord | null,
  asked = false,
) {
  const scriptPath = cleanRunPath(session, execution);
  if (scriptPath === null || execution?.result?.status !== "succeeded") return {};
  const { sessionId, executionId } = execution.request;
  const unread = asked
    ? {
        unpublished: `Whether this run's results were published could not be read yet. Check with scient_compute_output, session '${sessionId}' and run '${executionId}'.`,
      }
    : {};
  const outcome = yield* scope.gateway
    .resultPublication({ cwd: scope.cwd, sessionId, executionId, scriptPath })
    .pipe(Effect.orElseSucceed(() => ({ _tag: "unavailable" as const })));
  if (outcome._tag === "failed") {
    yield* noteFreshRun(outcome);
    return { unpublished: outcome.message };
  }
  if (outcome._tag === "unavailable" || outcome.revision === undefined) return unread;
  const { revision } = outcome;
  const { scripts } = yield* scope.gateway
    .listResults({ cwd: scope.cwd, revision })
    .pipe(Effect.orElseSucceed(() => ({ scripts: [] })));
  const script = scripts.find(({ latest }) => latest.revision === revision);
  if (script === undefined) return unread;
  const { latest, values, figures, tables } = scriptForAgent(script);
  return { published: { revision: latest, values, figures, tables } };
});

/** A session run read back once it finishes or the wait ends, shaped like a file run's result. */
const readSessionRun = Effect.fn("ScientComputeToolkit.readSessionRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  executionId: ComputeExecutionId,
  waitSeconds: number,
  includeImages: boolean,
) {
  const { session: current, execution } = yield* waitedRun(
    scope,
    session,
    executionId,
    waitSeconds,
  );
  return {
    ...(execution === null
      ? yield* describeUnstartedRun(scope, current, executionId)
      : yield* describeRun(scope, current, execution, includeImages)),
    runtime: current.runtime?.displayName ?? current.label,
    wrote: execution?.result?.writtenFiles ?? [],
    ...(yield* cleanRunPublication(scope, current, execution)),
  };
});

const normalizeFileParameters = Schema.decodeUnknownEffect(ComputeResultParameterValues);

function parameterJsonText(value: Schema.Json): string {
  // Existing callers can still send a value already encoded as JSON text.
  if (typeof value === "string") {
    try {
      JSON.parse(value);
      return value;
    } catch {
      // Plain strings are also accepted.
    }
  }
  return JSON.stringify(value);
}

/**
 * Waits for room between clean runs, which end by themselves. Two agents or a sweep then take
 * turns instead of failing, and no session is closed for them.
 */
const CLEAN_RUN_ROOM_CHECK = Duration.seconds(1);

/** No room for a clean run: what the agent can do without losing anyone's variables. */
const noRoomForCleanRun = Effect.fn("ScientComputeToolkit.noRoomForCleanRun")(function* (
  scope: AgentScope,
  languageId: string,
  relativePath: string,
  message: string,
  canReuseSession: boolean,
) {
  const own = yield* scope.gateway
    .ownedSessions({ cwd: scope.cwd, owner: { _tag: "agent", threadId: scope.threadId } })
    .pipe(
      Effect.map((sessions) =>
        sessions.findLast(
          (session) =>
            session.status === "ready" &&
            session.languageId === languageId &&
            session.lifetime !== "fresh",
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
  return withFailureClass(
    toolError(
      "compute-failed",
      `'${relativePath}' could not start in a fresh session. ${message} Wait for a run to finish and try again.${
        own === undefined || !canReuseSession
          ? ""
          : ` To run it with this chat's variables instead, pass session '${own.sessionId}'.`
      }`,
    ),
    "compute_capacity_reached",
    "scient",
    { failureStep: "admission", failureCategory: "capacity-reached" },
  );
});

export const runScientComputeFile = Effect.fn("ScientComputeToolkit.runFile")(function* (input: {
  readonly path: string;
  readonly publish?: boolean | undefined;
  readonly parameters?: AgentFileParameters | undefined;
  readonly inputs?: ReadonlyArray<string> | undefined;
  readonly session?: string | undefined;
  readonly includeImages?: boolean | undefined;
  readonly run?: string | undefined;
  readonly waitSeconds?: number | undefined;
}) {
  const scope = yield* agentScope();
  yield* atComputeStep("request");
  const { gateway } = scope;
  const parameters =
    input.parameters === undefined
      ? undefined
      : yield* normalizeFileParameters(
          Object.fromEntries(
            Object.entries(input.parameters).map(([name, value]) => [
              name,
              parameterJsonText(value),
            ]),
          ),
        ).pipe(
          Effect.mapError(() =>
            refused("compute_parameters_invalid", "The run parameters are too large."),
          ),
        );
  const hasSetup = parameters !== undefined || input.inputs !== undefined;
  if (hasSetup && (input.session !== undefined || input.run !== undefined)) {
    return yield* refused(
      "compute_options_conflict",
      "Parameters and declared inputs start a new one-shot run, so they cannot go with session or run. Call again with path, parameters and inputs only.",
    );
  }
  if (input.run !== undefined && input.session !== undefined) {
    return yield* refused(
      "compute_options_conflict",
      `Pass run without session: scient_compute_run_file finds run '${input.run}' by its id. Or call scient_compute_output with session '${input.session}' and run '${input.run}'.`,
    );
  }
  const publish = input.publish === true;
  if (publish && (input.session !== undefined || input.run !== undefined)) {
    return yield* refused(
      "compute_options_conflict",
      input.run === undefined
        ? "Only a run from a clean start can publish, because anyone can repeat it. Omit session to publish."
        : "publish starts a new run, so it cannot go with run. A run that published says so when you read it.",
    );
  }
  const waited = (
    relativePath: string,
    runId: AnalysisRunId,
    start: Effect.Effect<AnalysisRunSnapshot, AnalysisOperationError>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        // Subscribe before starting so a fast run cannot finish unobserved.
        const events = yield* gateway.subscribeFileRuns({
          cwd: scope.cwd,
          relativePath,
        });
        const started = yield* start;
        if (isFinishedRun(started)) return started;
        yield* events.pipe(
          Stream.filter(
            (event) =>
              event._tag !== "run-output" &&
              event.run.receipt.runId === runId &&
              TERMINAL_RUN_STATUSES.has(event.run.receipt.status),
          ),
          Stream.runHead,
          Effect.timeoutOption(Duration.seconds(input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS)),
        );
        return yield* gateway.getFileRun({ cwd: scope.cwd, runId });
      }),
    );
  if (input.run !== undefined) {
    // A run id names one run in the project, so it is found wherever it ran; path is not needed.
    yield* atComputeStep("session");
    const found = yield* findRun(scope, input.run);
    if (found?._tag === "file") {
      yield* atComputeStep("execution");
      const { runId } = found.run.receipt;
      const run = yield* waited(
        found.run.source.relativePath,
        runId,
        gateway.getFileRun({ cwd: scope.cwd, runId }),
      ).pipe(Effect.mapError(computeFailed));
      yield* noteFileRun(run);
      return describeFileRun(run);
    }
    if (found?._tag === "session") {
      return yield* readSessionRun(
        scope,
        found.session,
        ComputeExecutionId.make(input.run),
        input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS,
        input.includeImages ?? true,
      );
    }
    return yield* toolError(
      "session-not-found",
      `There is no run '${input.run}' in this chat's workspace (${scope.cwd}). Omit run to start '${input.path}' again, or list earlier runs with scient_compute_sessions and history.`,
    );
  }
  const requestedPath = yield* projectFilePath(scope, input.path);
  const inputs =
    input.inputs === undefined ? undefined : yield* declaredInputs(scope, input.inputs);
  const setup = {
    ...(parameters === undefined ? {} : { parameters }),
    ...(inputs === undefined ? {} : { inputs }),
  };
  const file = yield* gateway
    .readFile({ cwd: scope.cwd, relativePath: requestedPath, allowMissing: true })
    .pipe(
      Effect.mapError((error) =>
        refused("compute_file_unreadable", unreadableFileMessage(scope, input.path, error._tag)),
      ),
    );
  if (file.outsideWorkspace) {
    return yield* refused(
      "compute_path_outside_workspace",
      outsideWorkspaceMessage(scope, input.path),
    );
  }
  if (file.exists === false) {
    const similar = yield* similarProjectFiles(scope, requestedPath);
    return yield* refused("compute_file_missing", missingFileMessage(scope, input.path, similar));
  }
  const relativePath = file.relativePath;
  const language = fileSessionLanguage(relativePath);
  yield* noteComputeCall({ entry: "file", ...(language === undefined ? {} : { language }) });
  const requestedSession =
    input.session === undefined ? undefined : yield* requireSession(scope, input.session);
  yield* atComputeStep("request");
  if (requestedSession !== undefined && requestedSession.languageId !== language) {
    return yield* refused(
      "compute_language_mismatch",
      `Session '${requestedSession.sessionId}' runs ${requestedSession.languageId}, but '${relativePath}' ${language === undefined ? "does not run in a session" : `is ${language}`}. Omit session to run the file from a clean start.`,
    );
  }
  const sqlite = language === "sql" && isSqliteScript(file.contents);
  const matlab = language === "matlab";
  const routes = computeRunRoutesForPath(relativePath).filter(
    (route) => route.languageId !== "sqlite" || sqlite,
  );
  const candidates =
    routes.length > 0 &&
    requestedSession === undefined &&
    (language === undefined || sqlite || matlab)
      ? (yield* gateway
          .inspectFileRuntimes({ cwd: scope.cwd })
          .pipe(Effect.mapError(computeFailed))).runtimes
      : [];
  const runtime = routes.flatMap((route) =>
    candidates.filter(
      (candidate) => candidate.kind === route.languageId && candidate.availability === "available",
    ),
  )[0];
  const preferAlternative =
    sqlite ||
    (matlab &&
      !candidates.some(
        (candidate) => candidate.kind === "matlab" && candidate.availability === "available",
      ));
  const useSession =
    language !== undefined &&
    (requestedSession !== undefined || runtime === undefined || !preferAlternative);
  if (useSession) {
    if (file.truncated || file.contents.length > 1024 * 1024 || file.contents.trim().length === 0) {
      return yield* refused("compute_script_size", "Choose a nonempty saved script up to 1 MiB.");
    }
    const source = {
      _tag: "document",
      origin: "file",
      path: relativePath,
      revision: file.revision,
      bufferState: "saved",
      range: null,
    } as const;
    // A saved script runs from a clean start unless the caller names a session to run it in, so
    // what passes here also passes for whoever reruns the file. Omitted parameters and inputs are
    // the script's own, never those of an earlier published run, so equal calls run equal code.
    if (requestedSession === undefined) {
      const sessionId = ComputeSessionId.make(NodeCrypto.randomUUID());
      const executionId = ComputeExecutionId.make(NodeCrypto.randomUUID());
      const waitSeconds = input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS;
      yield* atComputeStep("start");
      yield* noteComputeCall({ sessionKind: "run-once", sessionUse: "fresh" });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const finished = yield* awaitFinished(
            yield* subscribeSessions(scope),
            sessionId,
            executionId,
            waitSeconds,
            true,
          ).pipe(Effect.forkScoped);
          const start = (waitsForRoom: boolean) =>
            gateway.startSession({
              cwd: scope.cwd,
              sessionId,
              languageId: ComputeLanguageId.make(language),
              executable: null,
              owner: { _tag: "agent", threadId: scope.threadId },
              requester: "agent",
              ...(waitsForRoom ? { waitsForRoom } : {}),
              ...(publish ? {} : { publishResults: false as const }),
              runOnce: {
                executionId,
                code: file.contents,
                source,
                actor: { _tag: "agent", threadId: scope.threadId },
                ...(publish ? { parameters: {}, inputs: [] } : {}),
                ...setup,
              },
            });
          const noRoom = (error: { readonly reason: string }) =>
            error.reason === "capacity-reached";
          const session = yield* start(true).pipe(
            Effect.retry({
              while: noRoom,
              schedule: Schedule.spaced(CLEAN_RUN_ROOM_CHECK).pipe(
                Schedule.upTo({ duration: Duration.seconds(waitSeconds) }),
              ),
            }),
            // The last attempt no longer waits, so its refusal is the run's outcome.
            Effect.catchIf(noRoom, () => start(false)),
            Effect.catch((error) =>
              noRoom(error)
                ? Effect.flatMap(
                    noRoomForCleanRun(
                      scope,
                      language,
                      relativePath,
                      error.message,
                      !hasSetup && !publish,
                    ),
                    Effect.fail,
                  )
                : Effect.fail(computeFailed(error)),
            ),
          );
          yield* atComputeStep("execution");
          const done = yield* Fiber.join(finished);
          const current = yield* refreshed(scope, session);
          yield* noteSession(current);
          const execution = Option.isSome(done)
            ? done.value
            : yield* gateway.listExecutions({ cwd: scope.cwd, sessionId, limit: 1 }).pipe(
                Effect.map((records) => records[0]),
                Effect.mapError(computeFailed),
              );
          const runtime = current.runtime?.displayName ?? current.label;
          if (execution !== undefined) {
            return {
              ...(yield* describeRun(scope, current, execution, input.includeImages ?? true)),
              runtime,
              wrote: execution.result?.writtenFiles ?? [],
              ...(yield* cleanRunPublication(scope, current, execution, publish)),
            };
          }
          return {
            ...(yield* describeUnstartedRun(
              scope,
              current,
              executionId,
              `agent: ${relativePath}`,
              setup,
            )),
            runtime,
            wrote: [],
          };
        }),
      );
    }
    const { held, execution } = yield* inAgentSession(scope, requestedSession, language, (held) =>
      submitAgentExecution(scope, held.session, {
        code: file.contents,
        source,
        waitSeconds: input.waitSeconds,
      }).pipe(Effect.map((execution) => ({ held, execution }))),
    );
    const current = yield* refreshed(scope, held.session);
    return yield* withNotice(
      {
        ...(yield* describeRun(scope, current, execution, input.includeImages ?? true)),
        runtime: current.runtime?.displayName ?? current.label,
        wrote: execution.result?.writtenFiles ?? [],
      },
      held,
    );
  }
  if (runtime === undefined) {
    return yield* withFailureClass(
      toolError(
        "compute-failed",
        `Nothing on this computer runs '${relativePath}'. scient_compute_inventory lists what is installed.`,
      ),
      "compute_runtime_missing",
      "environment",
      { failureStep: "discovery", runtimeProblem: "none-found" },
    );
  }
  if (publish) {
    return yield* refused(
      "compute_publish_unsupported",
      `Runs of '${relativePath}' use ${runtime.label}, which cannot publish linked results. Linked results come from Python, R, Julia and DuckDB SQL. Omit publish to run it.`,
    );
  }
  const runId = AnalysisRunId.make(NodeCrypto.randomUUID());
  yield* atComputeStep("execution");
  yield* noteComputeCall({ entry: "run-file", language: runtime.kind });
  const run = yield* waited(
    relativePath,
    runId,
    gateway.startFileRun({
      runId,
      cwd: scope.cwd,
      relativePath,
      sourceRevision: AnalysisSourceRevision.make(file.revision),
      runtimeId: runtime.id,
      agentThreadId: scope.threadId,
      ...setup,
    }),
  ).pipe(Effect.mapError(computeFailed));
  yield* noteFileRun(run);
  return describeFileRun(run);
});

const isNotebookPath = (path: string) => path.toLowerCase().endsWith(".ipynb");

const MAXIMUM_LISTED_OMISSIONS = 20;

/**
 * Saves what worked in the chat's own sessions of one language (all of them, oldest first, so work
 * from before a restart or a closed idle session is kept), or in a named session.
 */
export const saveScientComputeSession = Effect.fn("ScientComputeToolkit.save")(function* (input: {
  readonly path: string;
  readonly session?: string | undefined;
}) {
  const scope = yield* agentScope();
  yield* atComputeStep("request");
  const relativePath = yield* projectFilePath(scope, input.path);
  const fileLanguage = isNotebookPath(relativePath) ? null : fileSessionLanguage(relativePath);
  if (fileLanguage === undefined) {
    return yield* refused(
      "compute_file_unsupported",
      "Save as .ipynb or as a script in a Compute language: .py, .r, .jl, .sql or .m.",
    );
  }
  yield* atComputeStep("session");
  const sessions: ReadonlyArray<ComputeSessionRecord> =
    input.session !== undefined
      ? [yield* requireSession(scope, input.session, "existing")]
      : yield* scope.gateway
          .ownedSessions({ cwd: scope.cwd, owner: { _tag: "agent", threadId: scope.threadId } })
          .pipe(
            Effect.mapError(computeFailed),
            Effect.map((all) => {
              const mine = all
                // A clean run's code is already a project file.
                .filter((session) => session.lifetime !== "fresh")
                .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
              const language = fileLanguage ?? mine.at(-1)?.languageId;
              return mine.filter((session) => session.languageId === language);
            }),
          );
  const language = sessions[0]?.languageId;
  if (language === undefined) {
    return yield* toolError(
      "session-not-found",
      fileLanguage === null
        ? "This chat has no Compute session to save yet. Run code with scient_compute_run first."
        : `This chat has no ${fileLanguage} session to save yet. Run code with scient_compute_run first.`,
    );
  }
  if (fileLanguage !== null && language !== fileLanguage) {
    return yield* refused(
      "compute_language_mismatch",
      `Session '${sessions[0]?.sessionId}' runs ${language}. Save it as .ipynb or with that language's extension.`,
    );
  }
  yield* atComputeStep("output");
  const saved = yield* scope.gateway
    .saveSessionFile({ cwd: scope.cwd, sessions, relativePath })
    .pipe(
      Effect.mapError((error) =>
        isOutsideWorkspace(error.cause)
          ? refused("compute_path_outside_workspace", outsideWorkspaceMessage(scope, input.path))
          : computeFailed(error),
      ),
    );
  const { omitted } = saved;
  return {
    path: saved.relativePath,
    cells: saved.cells,
    leftOut: omitted
      .slice(-MAXIMUM_LISTED_OMISSIONS)
      .map(({ executionId, status }) => ({ run: executionId, status })),
    note: [
      ...(omitted.length === 0
        ? []
        : [
            `${omitted.length} ${omitted.length === 1 ? "run that did not succeed is" : "runs that did not succeed are"} not in the file, which notes where each was. Later code may depend on what ${omitted.length === 1 ? "it" : "they"} did before stopping.`,
          ]),
      SAVED_SESSION_REPEATS_WRITES,
    ].join(" "),
  };
});

export const readScientComputeOutput = Effect.fn("ScientComputeToolkit.output")(function* (input: {
  readonly session: string;
  readonly run?: string | undefined;
  readonly waitSeconds?: number | undefined;
  readonly includeImages?: boolean | undefined;
}) {
  const scope = yield* agentScope();
  yield* atComputeStep("session");
  const named = yield* findSession(scope, input.session);
  if (named !== null) yield* noteSession(named, { sessionUse: "named" });
  const waitSeconds = input.waitSeconds ?? 0;
  const includeImages = input.includeImages ?? true;
  if (input.run === undefined) {
    if (named === null) {
      return yield* toolError(
        "session-not-found",
        yield* missingSessionMessage(scope, input.session, null),
      );
    }
    const [latest] = yield* scope.gateway
      .listExecutions({ cwd: scope.cwd, sessionId: named.sessionId, limit: 1 })
      .pipe(Effect.mapError(computeFailed));
    const executionId = latest?.request.executionId ?? named.runOnceExecutionId;
    if (executionId === undefined) {
      return yield* toolError("session-not-found", `Session '${named.sessionId}' has no runs yet.`);
    }
    return yield* describeSessionRun(scope, named, executionId, waitSeconds, includeImages);
  }
  const runId = decodeExecutionId(input.run);
  // The session named usually holds the run, which spares a search of the project.
  if (named !== null && Option.isSome(runId)) {
    const held =
      named.runOnceExecutionId === runId.value ||
      (yield* readExecution(scope, named, runId.value)) !== null;
    if (held)
      return yield* describeSessionRun(scope, named, runId.value, waitSeconds, includeImages);
  }
  // A run id is unique in the project and reading it changes nothing, so the right session is used.
  const found = yield* findRun(scope, input.run);
  if (found?._tag === "session" && Option.isSome(runId)) {
    yield* forgetComputeSession();
    return yield* describeSessionRun(scope, found.session, runId.value, waitSeconds, includeImages);
  }
  if (found?._tag === "file") {
    return yield* toolError(
      "session-not-found",
      `'${input.run}' is a file run, not a session run. Call scient_compute_run_file with path '${found.run.source.relativePath}' and run '${input.run}'.`,
    );
  }
  if (named !== null) return yield* unknownRun(scope, named, input.run);
  return yield* toolError(
    "session-not-found",
    yield* missingSessionMessage(scope, input.session, null),
  );
});

/** Waits for one run of a session, then reads it back. */
const describeSessionRun = Effect.fn("ScientComputeToolkit.describeSessionRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  runId: ComputeExecutionId,
  waitSeconds: number,
  includeImages: boolean,
) {
  yield* atComputeStep("execution");
  yield* noteSession(session);
  const { session: current, execution } = yield* waitedRun(scope, session, runId, waitSeconds);
  return {
    ...(execution === null
      ? yield* describeUnstartedRun(scope, current, runId)
      : yield* describeRun(scope, current, execution, includeImages)),
    ...(yield* cleanRunPublication(scope, current, execution)),
  };
});

export const listScientComputeSessions = Effect.fn("ScientComputeToolkit.sessions")(function* (
  input: {
    readonly history?:
      | Pick<ComputeRunHistoryInput, "filter" | "before" | "notebookBatchId">
      | undefined;
  } = {},
) {
  const scope = yield* agentScope();
  if (input.history !== undefined) {
    const { runs, fileRuns, next } = yield* scope.gateway
      .runHistory({ cwd: scope.cwd, limit: 30, ...input.history })
      .pipe(Effect.mapError(computeFailed));
    return {
      sessions: [],
      runs: [
        ...runs.map(({ session, execution, notebookBatch }) => ({
          run: execution.request.executionId,
          session: session.sessionId,
          ...(execution.request.source._tag === "document"
            ? { file: execution.request.source.path }
            : {}),
          language: session.languageId,
          status: notebookBatch?.status ?? execution.result?.status ?? "queued",
          ...(notebookBatch === undefined
            ? {}
            : { notebookBatch: { id: notebookBatch.id, count: notebookBatch.count } }),
          submittedAt: execution.request.submittedAt,
          ...(execution.request.actor === undefined
            ? {}
            : { agentThread: execution.request.actor.threadId }),
        })),
        ...fileRuns.map((run) => ({
          run: run.receipt.runId,
          file: run.source.relativePath,
          language: run.runtime.kind,
          status: run.receipt.status,
          submittedAt: run.receipt.startedAt,
          ...(run.agentThreadId === undefined ? {} : { agentThread: run.agentThreadId }),
        })),
      ].toSorted(
        (left, right) =>
          right.submittedAt.localeCompare(left.submittedAt) ||
          (right.run > left.run ? 1 : right.run < left.run ? -1 : 0),
      ),
      next,
    };
  }
  const sessions = yield* scope.gateway
    .listSessions({ cwd: scope.cwd })
    .pipe(Effect.mapError(computeFailed));
  const live = sessions.filter(isLive);
  return {
    sessions: yield* Effect.forEach(live, (session) =>
      scope.gateway
        .listExecutions({ cwd: scope.cwd, sessionId: session.sessionId, limit: 200 })
        .pipe(
          Effect.orElseSucceed((): ReadonlyArray<ComputeExecutionRecord> => []),
          Effect.map((executions) => ({
            ...sessionSummary(session, scope.threadId),
            recentRuns: executions.slice(-RECENT_RUNS).map((execution) => ({
              run: execution.request.executionId,
              status: execution.result?.status ?? "queued",
              source: sourceLabel(execution, scope.threadId),
              submittedAt: execution.request.submittedAt,
            })),
          })),
        ),
    ),
  };
});

const listScientComputeVariables = Effect.fn("ScientComputeToolkit.variables")(function* (input: {
  readonly session: string;
}) {
  const scope = yield* agentScope();
  const session = yield* requireSession(scope, input.session);
  yield* atComputeStep("operation");
  const snapshot = yield* scope.gateway
    .inspectVariables({
      cwd: scope.cwd,
      sessionId: session.sessionId,
      expectedGeneration: session.generation,
    })
    .pipe(Effect.mapError(computeFailed));
  return {
    session: sessionSummary(session, scope.threadId),
    variables: snapshot.variables.map((variable) => ({
      name: variable.name,
      type: variable.typeName,
      shape: variable.shape,
      preview: variable.preview,
    })),
    truncated: snapshot.truncated,
  };
});

const controlScientCompute = Effect.fn("ScientComputeToolkit.control")(function* (input: {
  readonly session: string;
  readonly action: "interrupt" | "restart" | "stop";
}) {
  const scope = yield* agentScope();
  const session = yield* requireSession(scope, input.session);
  yield* atComputeStep("operation");
  const command = {
    cwd: scope.cwd,
    sessionId: session.sessionId,
    expectedGeneration: session.generation,
  };
  const updated = yield* (
    input.action === "interrupt"
      ? scope.gateway.interruptSession(command)
      : input.action === "restart"
        ? scope.gateway.restartSession(command)
        : scope.gateway.stopSession(command)
  ).pipe(Effect.mapError(computeFailed));
  return { session: sessionSummary(updated, scope.threadId) };
});

const PYTHON = ComputeLanguageId.make("python");
const SETUP_POLL_SECONDS = 2;

const setupSummary = (status: ComputeManagedRuntimeStatus) => ({
  installed: status.installed,
  busy: status.operation !== null,
  runtime: status.runtimeVersion,
  toolkits: [...(status.toolkitIds ?? [])],
  failure: status.failureMessage,
});

/**
 * The session whose Python gets a package: the one named, even if it has ended (a fresh file run,
 * an idle session Scient stopped), else the agent's own Python session. A session just started
 * chooses its Python before it is ready, so this waits for that choice, never for the kernel.
 */
const packageSession = Effect.fn("ScientComputeToolkit.packageSession")(function* (
  scope: AgentScope,
  sessionId: string | undefined,
  waitSeconds: number,
) {
  let session =
    sessionId === undefined
      ? // This result has nowhere to show a notice, so the session's next run still carries it.
        (yield* ownedSession(scope, "python", { _tag: "agent", threadId: scope.threadId })).session
      : yield* requireSession(scope, sessionId, "existing");
  if (session.languageId !== PYTHON)
    return yield* refused(
      "compute_language_mismatch",
      `Session '${session.sessionId}' runs ${session.languageId}, not Python.`,
    );
  for (
    let poll = 0;
    chosenRuntime(session) === null && session.status === "starting" && poll < waitSeconds;
    poll += 1
  ) {
    yield* Effect.sleep(Duration.seconds(1));
    session = yield* requireSession(scope, session.sessionId, "existing");
  }
  if (chosenRuntime(session) === null && session.status !== "starting") {
    const known = failedStartOf(session.sessionId);
    const advice =
      pythonSetupAdvice(known) ??
      "Call scient_compute_inventory to see the Pythons Scient can use.";
    return yield* withFailureClass(
      toolError(
        "compute-failed",
        `Session '${session.sessionId}' could not start a Python${
          session.lostReason === null ? "." : `: ${session.lostReason}`
        } ${advice}`,
      ),
      known?.failureClass ?? "compute_session_ended",
      known?.failureOwner ?? "unknown",
      known?.facts,
    );
  }
  return session;
});

/** Adds a package for the Python a session runs, which its next run finds. */
export const addPythonPackage = Effect.fn("ScientComputeToolkit.addPythonPackage")(function* (
  scope: AgentScope,
  input: {
    readonly distribution: string;
    readonly session: string | undefined;
    readonly into: "environment" | "scient" | undefined;
    readonly waitSeconds: number;
  },
) {
  const session = yield* packageSession(scope, input.session, input.waitSeconds);
  yield* noteSession(session);
  yield* atComputeStep("operation");
  const added = yield* scope.gateway
    .addPythonLibrary({
      cwd: scope.cwd,
      sessionId: session.sessionId,
      distribution: input.distribution,
      into: input.into ?? "auto",
    })
    .pipe(Effect.mapError(computeFailed));
  return { ...added, session: session.sessionId };
});

const setupScientCompute = Effect.fn("ScientComputeToolkit.setup")(function* (input: {
  readonly package?: string | undefined;
  readonly session?: string | undefined;
  readonly into?: "environment" | "scient" | undefined;
  readonly toolkits?: ReadonlyArray<string> | undefined;
  readonly waitSeconds?: number | undefined;
}) {
  const scope = yield* agentScope();
  // Adding a package does not involve Scient-managed Python, so its status is left out: a managed
  // install that failed long ago, or a computer without managed Python, says nothing about it.
  if (input.package !== undefined)
    return {
      added: yield* addPythonPackage(scope, {
        distribution: input.package,
        session: input.session,
        into: input.into,
        waitSeconds: input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS,
      }),
    };
  const requested = (input.toolkits ?? []).map((id) => ComputeToolkitId.make(id));
  let status = yield* scope.gateway.managedRuntimeStatus({ languageId: PYTHON });
  if (status.operation === null && !status.installed) {
    status = yield* scope.gateway.manageRuntime({
      languageId: PYTHON,
      action: "install",
      toolkitIds: requested,
    });
  } else if (status.operation === null) {
    for (const toolkitId of requested) {
      if (status.toolkitIds?.includes(toolkitId)) continue;
      status = yield* scope.gateway.manageRuntime({
        languageId: PYTHON,
        action: "update",
        toolkitChange: { toolkitId, action: "install" },
      });
    }
  }
  const polls = Math.ceil((input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS) / SETUP_POLL_SECONDS);
  for (let poll = 0; status.operation !== null && poll < polls; poll += 1) {
    yield* Effect.sleep(Duration.seconds(SETUP_POLL_SECONDS));
    status = yield* scope.gateway.managedRuntimeStatus({ languageId: PYTHON });
  }
  return setupSummary(status);
}, Effect.mapError(computeFailed));

export const listScientComputeInventory = Effect.fn("ScientComputeToolkit.inventory")(
  function* () {
    yield* atComputeStep("operation");
    const gateway = yield* ComputeMcpGateway;
    const cwd = yield* consumeAgentWorkspace().pipe(
      Effect.map((workspace) => workspace.binding.canonicalRoot),
      Effect.orElseSucceed(() => null),
    );
    const inventory = yield* gateway.runtimeInventory();
    const inspection = yield* gateway.inspectRuntimes({ cwd, refresh: false });
    return inventorySummary(inventory, inspection);
  },
  Effect.mapError((error) =>
    computeFailed({
      message: "The Scient Compute runtime inventory could not be read.",
      cause: error,
    }),
  ),
);

const handlers = {
  scient_notebook_read: readScientNotebook,
  scient_notebook_edit: editScientNotebook,
  scient_notebook_run: runScientNotebook,
  scient_notebook_stop: stopScientNotebook,
  scient_compute_run: runScientCompute,
  scient_compute_run_file: runScientComputeFile,
  scient_compute_save: saveScientComputeSession,
  scient_compute_output: readScientComputeOutput,
  scient_compute_sessions: listScientComputeSessions,
  scient_compute_variables: listScientComputeVariables,
  scient_compute_control: controlScientCompute,
  scient_compute_setup: setupScientCompute,
  scient_compute_inventory: () => listScientComputeInventory(),
  scient_results_run: runScientResults,
  scient_data_profile: profileScientData,
  scient_data_preview_view: previewScientDataView,
  scient_data_save_view: saveScientDataView,
  scient_data_materialize_view: materializeScientDataView,
  scient_results_list: listScientResults,
  scient_results_compare: compareScientResults,
  scient_results_markdown: scientResultMarkdown,
  scient_results_check: checkScientResults,
  scient_results_export: exportScientResults,
  scient_results_verify: verifyScientResults,
} satisfies Parameters<typeof ScientComputeToolkit.toLayer>[0];

export const ScientComputeToolkitHandlersLive = ScientComputeToolkit.toLayer(handlers);
