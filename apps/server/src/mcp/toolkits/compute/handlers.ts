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
  type ComputeRunHistoryInput,
  type ComputeSubmitProjectExecutionInput,
} from "@t3tools/contracts/scient-compute";
import { ComputeResultParameterValues } from "@t3tools/contracts/scientComputeResults";
import { computeRunRoutesForPath, isSqliteScript } from "@t3tools/contracts/scient/computeRunTable";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { missingPythonModule } from "@t3tools/shared/pythonPackages";

import {
  agentComputeLanguageId,
  agentScope,
  computeFailed,
  isLive,
  ownedSession,
  ownedSessionWithNotice,
  toolError,
  type AgentScope,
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
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import {
  materializeScientDataView,
  saveScientDataView,
  previewScientDataView,
  profileScientData,
} from "./dataHandlers.ts";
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
/** The same for a file run, which scient_compute_run_file reads back with what it published. */
const fileStillRunning = (path: string, runId: string) =>
  `(still running; to wait for it, call scient_compute_run_file with path '${path}', run '${runId}' and waitSeconds up to 1800)`;

/** The saved script a one-run session ran from a clean start, or null for any other run. */
const cleanRunPath = (session: ComputeSessionRecord, execution: ComputeExecutionRecord) => {
  const { source } = execution.request;
  return session.lifetime === "fresh" && source._tag === "document" && source.origin === "file"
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

/** The session run with this id anywhere in the project, whichever session holds it. */
const findSessionRun = Effect.fn("ScientComputeToolkit.findSessionRun")(function* (
  scope: AgentScope,
  runId: string,
) {
  const executionId = decodeExecutionId(runId);
  if (Option.isNone(executionId)) return null;
  const { runs } = yield* scope.gateway
    .runHistory({ cwd: scope.cwd, limit: 1, executionId: executionId.value })
    .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
  return runs[0] ?? null;
});

/** A run `scient_compute_run_file` started outside any session, if this id names one. */
const findFileRun = Effect.fn("ScientComputeToolkit.findFileRun")(function* (
  scope: AgentScope,
  runId: string,
) {
  const id = decodeAnalysisRunId(runId);
  if (Option.isNone(id)) return null;
  return yield* scope.gateway
    .getFileRun({ cwd: scope.cwd, runId: id.value })
    .pipe(Effect.orElseSucceed(() => null));
});

/** What the agent named instead of a session it can use, and the call that would work. */
const missingSessionMessage = Effect.fn("ScientComputeToolkit.missingSessionMessage")(function* (
  scope: AgentScope,
  sessionId: string,
  ended: ComputeSessionRecord | null,
) {
  if (ended !== null) return endedSessionMessage(ended);
  const run = yield* findSessionRun(scope, sessionId);
  if (run !== null) {
    return `'${sessionId}' is a run, not a session. Call scient_compute_output with session '${run.session.sessionId}' and run '${sessionId}'.`;
  }
  const fileRun = yield* findFileRun(scope, sessionId);
  if (fileRun !== null) {
    return `'${sessionId}' is a file run, not a session. Call scient_compute_run_file with path '${fileRun.source.relativePath}' and run '${sessionId}'.`;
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
  const session = yield* findSession(scope, sessionId);
  if (session !== null && (need === "existing" || isLive(session))) return session;
  return yield* toolError(
    "session-not-found",
    yield* missingSessionMessage(scope, sessionId, session),
  );
});

/**
 * The agent's own session for this chat and language, started on first use, with a notice when
 * the namespace it last ran code in is gone.
 */
const agentSession = Effect.fn("ScientComputeToolkit.agentSession")(function* (
  scope: AgentScope,
  requestedLanguage: string | undefined,
) {
  return yield* ownedSessionWithNotice(scope, requestedLanguage, {
    _tag: "agent",
    threadId: scope.threadId,
  });
}, Effect.mapError(computeFailed));

/** Puts a replaced-session notice on the result's session, where the agent reads its state. */
const withNotice = <A extends { readonly session: ComputeToolSession }>(
  result: A,
  notice: string | null,
): A => (notice === null ? result : { ...result, session: { ...result.session, notice } });

const isFinished = (execution: ComputeExecutionRecord) =>
  execution.result !== null && TERMINAL_COMPUTE_EXECUTION_STATUSES.has(execution.result.status);

/** Waits on the session stream; `null` means the run is still going when the wait ends. */
const awaitFinished = (
  scope: AgentScope,
  sessionId: ComputeSessionId,
  executionId: ComputeExecutionId,
  waitSeconds: number,
  fresh = false,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* scope.gateway.subscribeSessions({ cwd: scope.cwd });
      return yield* events.pipe(
        Stream.filter(
          (event) =>
            (event._tag === "execution-updated" &&
              event.sessionId === sessionId &&
              event.execution.request.executionId === executionId &&
              isFinished(event.execution)) ||
            (fresh &&
              event._tag === "session-updated" &&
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
    }),
  ).pipe(Effect.mapError(computeFailed));

const latestExecution = Effect.fn("ScientComputeToolkit.latestExecution")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  executionId: string | undefined,
) {
  const executions = yield* scope.gateway
    .listExecutions({ cwd: scope.cwd, sessionId: session.sessionId, limit: 200 })
    .pipe(Effect.mapError(computeFailed));
  const execution =
    executionId === undefined
      ? executions.at(-1)
      : executions.find((entry) => entry.request.executionId === executionId);
  if (execution !== undefined) return execution;
  if (executionId === undefined) {
    return yield* toolError("session-not-found", `Session '${session.sessionId}' has no runs yet.`);
  }
  const fileRun = yield* findFileRun(scope, executionId);
  const recent = executions
    .slice(-5)
    .map((entry) => `'${entry.request.executionId}'`)
    .join(", ");
  return yield* toolError(
    "session-not-found",
    fileRun !== null
      ? `'${executionId}' is a file run, not a session run. Call scient_compute_run_file with path '${fileRun.source.relativePath}' and run '${executionId}'.`
      : `There is no run '${executionId}' in session '${session.sessionId}' or elsewhere in this chat's workspace.${recent === "" ? "" : ` Latest runs in this session: ${recent}.`} Omit run to read the latest.`,
  );
});

/** The session the agent named, or the one that actually holds the run it asked for. */
const sessionHoldingRun = Effect.fn("ScientComputeToolkit.sessionHoldingRun")(function* (
  scope: AgentScope,
  named: ComputeSessionRecord | null,
  runId: string,
) {
  const executionId = decodeExecutionId(runId);
  if (named !== null && Option.isSome(executionId)) {
    const held = yield* scope.gateway
      .getExecution({ cwd: scope.cwd, sessionId: named.sessionId, executionId: executionId.value })
      .pipe(Effect.orElseSucceed(() => null));
    if (held !== null) return named;
  }
  // A run id is unique in the project and reading it changes nothing, so the right session is used.
  return (yield* findSessionRun(scope, runId))?.session ?? named;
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

/** Reads a run back as text plus figure images the model can look at. */
const describeRun = Effect.fn("ScientComputeToolkit.describeRun")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  execution: ComputeExecutionRecord,
  includeImages: boolean,
) {
  const executionId = execution.request.executionId;
  const cleanPath = cleanRunPath(session, execution);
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
        : "(no output)"
      : `${transcript.text.length > 0 ? `${transcript.text}\n` : ""}${
          cleanPath === null
            ? stillRunning(session.sessionId, executionId)
            : fileStillRunning(cleanPath, executionId)
        }`,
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

const refreshed = (scope: AgentScope, session: ComputeSessionRecord) =>
  scope.gateway.getSession({ cwd: scope.cwd, sessionId: session.sessionId }).pipe(
    Effect.map((current) => current ?? session),
    Effect.orElseSucceed(() => session),
  );

const submitAgentExecution = Effect.fn("ScientComputeToolkit.submitAgentExecution")(function* (
  scope: AgentScope,
  session: ComputeSessionRecord,
  input: Pick<ComputeSubmitProjectExecutionInput, "code" | "source"> & {
    readonly waitSeconds?: number | undefined;
  },
) {
  const executionId = ComputeExecutionId.make(NodeCrypto.randomUUID());
  const submitted = yield* Effect.scoped(
    Effect.gen(function* () {
      // Subscribe before submitting so a fast run cannot finish unobserved.
      const finished = yield* awaitFinished(
        scope,
        session.sessionId,
        executionId,
        input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS,
      ).pipe(Effect.forkScoped);
      const execution = yield* scope.gateway
        .submitExecution({
          cwd: scope.cwd,
          sessionId: session.sessionId,
          executionId,
          expectedGeneration: session.generation,
          code: input.code,
          source: input.source,
          actor: { _tag: "agent", threadId: scope.threadId },
        })
        .pipe(Effect.mapError(computeFailed));
      if (isFinished(execution)) return execution;
      const done = yield* Fiber.join(finished);
      return Option.getOrElse(done, () => execution);
    }),
  );
  return isFinished(submitted) ? submitted : yield* latestExecution(scope, session, executionId);
});

export const runScientCompute = Effect.fn("ScientComputeToolkit.run")(function* (input: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly session?: string | undefined;
  readonly waitSeconds?: number | undefined;
  readonly includeImages?: boolean | undefined;
}) {
  const scope = yield* agentScope();
  const requestedSession =
    input.session === undefined ? undefined : yield* requireSession(scope, input.session);
  const language =
    requestedSession?.languageId ??
    (input.language === undefined ? undefined : agentComputeLanguageId(input.language));
  const file = yield* matchSavedScript(scope, input.code, language);
  const { session, notice } =
    requestedSession === undefined
      ? yield* agentSession(scope, file?.language ?? input.language)
      : { session: requestedSession, notice: null };
  const execution = yield* submitAgentExecution(scope, session, {
    code: input.code,
    source: file?.source ?? { _tag: "console" },
    waitSeconds: input.waitSeconds,
  });
  return withNotice(
    yield* describeRun(
      scope,
      yield* refreshed(scope, session),
      execution,
      input.includeImages ?? true,
    ),
    notice,
  );
});

const MAXIMUM_FILE_RUN_OUTPUT = 64 * 1024;

const isFinishedRun = (run: AnalysisRunSnapshot) => TERMINAL_RUN_STATUSES.has(run.receipt.status);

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
        isFinishedRun(run)
          ? null
          : fileStillRunning(run.source.relativePath, run.receipt.runId),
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
 * What a clean run of a whole saved file published, as Run fresh reports it. A run still going or
 * one that failed reports nothing: its own output says why.
 */
const cleanRunPublication = Effect.fn("ScientComputeToolkit.cleanRunPublication")(function* (
  scope: AgentScope,
  scriptPath: string,
  execution: ComputeExecutionRecord,
) {
  if (execution.result?.status !== "succeeded") return {};
  const outcome = yield* scope.gateway
    .resultPublication({
      cwd: scope.cwd,
      sessionId: execution.request.sessionId,
      executionId: execution.request.executionId,
      scriptPath,
    })
    .pipe(Effect.orElseSucceed(() => ({ _tag: "unavailable" as const })));
  if (outcome._tag === "failed") return { unpublished: outcome.message };
  if (outcome._tag !== "published") return {};
  const { scripts } = yield* scope.gateway
    .listResults({ cwd: scope.cwd })
    .pipe(Effect.orElseSucceed(() => ({ scripts: [] })));
  const script = scripts.find(({ latest }) => latest.scriptPath === scriptPath);
  if (script === undefined) return {};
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
  let execution = yield* latestExecution(scope, session, executionId);
  if (!isFinished(execution) && waitSeconds > 0) {
    yield* awaitFinished(
      scope,
      session.sessionId,
      executionId,
      waitSeconds,
      session.lifetime === "fresh",
    );
    execution = yield* latestExecution(scope, session, executionId);
  }
  const current = yield* refreshed(scope, session);
  const cleanPath = cleanRunPath(current, execution);
  return {
    ...(yield* describeRun(scope, current, execution, includeImages)),
    runtime: current.runtime?.displayName ?? current.label,
    wrote: execution.result?.writtenFiles ?? [],
    ...(cleanPath === null ? {} : yield* cleanRunPublication(scope, cleanPath, execution)),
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

export const runScientComputeFile = Effect.fn("ScientComputeToolkit.runFile")(function* (input: {
  readonly path: string;
  readonly parameters?: AgentFileParameters | undefined;
  readonly inputs?: ReadonlyArray<string> | undefined;
  readonly session?: string | undefined;
  readonly includeImages?: boolean | undefined;
  readonly run?: string | undefined;
  readonly waitSeconds?: number | undefined;
}) {
  const scope = yield* agentScope();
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
          Effect.mapError(() => toolError("compute-failed", "The run parameters are too large.")),
        );
  const hasSetup = parameters !== undefined || input.inputs !== undefined;
  if (hasSetup && (input.session !== undefined || input.run !== undefined)) {
    return yield* toolError(
      "compute-failed",
      "Parameters and declared inputs start a new one-shot run, so they cannot go with session or run. Call again with path, parameters and inputs only.",
    );
  }
  if (input.run !== undefined && input.session !== undefined) {
    return yield* toolError(
      "compute-failed",
      `Pass run without session: scient_compute_run_file finds run '${input.run}' by its id. Or call scient_compute_output with session '${input.session}' and run '${input.run}'.`,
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
    const fileRun = yield* findFileRun(scope, input.run);
    if (fileRun !== null) {
      const runId = fileRun.receipt.runId;
      const run = yield* waited(
        fileRun.source.relativePath,
        runId,
        gateway.getFileRun({ cwd: scope.cwd, runId }),
      ).pipe(Effect.mapError(computeFailed));
      return describeFileRun(run);
    }
    const sessionRun = yield* findSessionRun(scope, input.run);
    if (sessionRun !== null) {
      return yield* readSessionRun(
        scope,
        sessionRun.session,
        sessionRun.execution.request.executionId,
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
        toolError("compute-failed", unreadableFileMessage(scope, input.path, error._tag)),
      ),
    );
  if (file.outsideWorkspace) {
    return yield* toolError("compute-failed", outsideWorkspaceMessage(scope, input.path));
  }
  if (file.exists === false) {
    const similar = yield* similarProjectFiles(scope, requestedPath);
    return yield* toolError("compute-failed", missingFileMessage(scope, input.path, similar));
  }
  const relativePath = file.relativePath;
  const language = fileSessionLanguage(relativePath);
  const requestedSession =
    input.session === undefined ? undefined : yield* requireSession(scope, input.session);
  if (requestedSession !== undefined && requestedSession.languageId !== language) {
    return yield* toolError(
      "compute-failed",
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
      return yield* toolError("compute-failed", "Choose a nonempty saved script up to 1 MiB.");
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
    // what passes here also passes for whoever reruns the file. Like Run fresh, a clean run of
    // the whole file publishes what it writes to SCIENT_RESULTS_DIR, and omitted parameters or
    // inputs reuse the last published setup.
    if (requestedSession === undefined) {
      const sessionId = ComputeSessionId.make(NodeCrypto.randomUUID());
      const executionId = ComputeExecutionId.make(NodeCrypto.randomUUID());
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const finished = yield* awaitFinished(
            scope,
            sessionId,
            executionId,
            input.waitSeconds ?? DEFAULT_RUN_WAIT_SECONDS,
            true,
          ).pipe(Effect.forkScoped);
          const session = yield* gateway
            .startSession({
              cwd: scope.cwd,
              sessionId,
              languageId: ComputeLanguageId.make(language),
              executable: null,
              owner: { _tag: "agent", threadId: scope.threadId },
              runOnce: {
                executionId,
                code: file.contents,
                source,
                actor: { _tag: "agent", threadId: scope.threadId },
                ...setup,
              },
            })
            .pipe(Effect.mapError(computeFailed));
          const done = yield* Fiber.join(finished);
          const current = yield* refreshed(scope, session);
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
              ...(yield* cleanRunPublication(scope, relativePath, execution)),
            };
          }
          if (TERMINAL_COMPUTE_SESSION_STATUSES.has(current.status)) {
            return yield* toolError(
              "compute-failed",
              current.lostReason ?? "The runtime stopped before the script ran.",
            );
          }
          return {
            runtime,
            session: sessionSummary(current, scope.threadId),
            run: {
              run: executionId,
              status: "queued",
              source: `agent: ${relativePath}`,
              submittedAt: current.createdAt,
              finishedAt: null,
              // Only the session names this run until its runtime is ready.
              output: `(runtime is starting) ${stillRunning(sessionId, executionId)}`,
              figures: 0,
              ...setup,
            },
            wrote: [],
          };
        }),
      );
    }
    const execution = yield* submitAgentExecution(scope, requestedSession, {
      code: file.contents,
      source,
      waitSeconds: input.waitSeconds,
    });
    const current = yield* refreshed(scope, requestedSession);
    return {
      ...(yield* describeRun(scope, current, execution, input.includeImages ?? true)),
      runtime: current.runtime?.displayName ?? current.label,
      wrote: execution.result?.writtenFiles ?? [],
    };
  }
  if (runtime === undefined) {
    return yield* toolError(
      "compute-failed",
      `Nothing on this computer runs '${relativePath}'. scient_compute_inventory lists what is installed.`,
    );
  }
  const runId = AnalysisRunId.make(NodeCrypto.randomUUID());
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
  return describeFileRun(run);
});

const isNotebookPath = (path: string) => path.toLowerCase().endsWith(".ipynb");

/**
 * Saves what worked in the chat's own sessions of one language (all of them, oldest first, so work
 * from before a restart or a closed idle session is kept), or in a named session.
 */
export const saveScientComputeSession = Effect.fn("ScientComputeToolkit.save")(function* (input: {
  readonly path: string;
  readonly session?: string | undefined;
}) {
  const scope = yield* agentScope();
  const relativePath = yield* projectFilePath(scope, input.path);
  const fileLanguage = isNotebookPath(relativePath) ? null : fileSessionLanguage(relativePath);
  if (fileLanguage === undefined) {
    return yield* toolError(
      "compute-failed",
      "Save as .ipynb or as a script in a Compute language: .py, .r, .jl, .sql or .m.",
    );
  }
  const sessions: ReadonlyArray<ComputeSessionRecord> =
    input.session !== undefined
      ? [yield* requireSession(scope, input.session, "existing")]
      : yield* scope.gateway.listSessions({ cwd: scope.cwd }).pipe(
          Effect.mapError(computeFailed),
          Effect.map((all) => {
            const mine = all
              .filter(
                (session) =>
                  session.owner?._tag === "agent" &&
                  session.owner.threadId === scope.threadId &&
                  session.lifetime !== "fresh",
              )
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
    return yield* toolError(
      "compute-failed",
      `Session '${sessions[0]?.sessionId}' runs ${language}. Save it as .ipynb or with that language's extension.`,
    );
  }
  const saved = yield* scope.gateway
    .saveSessionFile({ cwd: scope.cwd, sessions, relativePath })
    .pipe(
      Effect.mapError((error) =>
        isOutsideWorkspace(error.cause)
          ? toolError("compute-failed", outsideWorkspaceMessage(scope, input.path))
          : computeFailed(error),
      ),
    );
  return { path: saved.relativePath, cells: saved.cells };
});

export const readScientComputeOutput = Effect.fn("ScientComputeToolkit.output")(function* (input: {
  readonly session: string;
  readonly run?: string | undefined;
  readonly waitSeconds?: number | undefined;
  readonly includeImages?: boolean | undefined;
}) {
  const scope = yield* agentScope();
  const named = yield* findSession(scope, input.session);
  const session =
    input.run === undefined ? named : yield* sessionHoldingRun(scope, named, input.run);
  if (session === null) {
    return yield* toolError(
      "session-not-found",
      yield* missingSessionMessage(scope, input.session, null),
    );
  }
  const wait = input.waitSeconds ?? 0;
  const waitForStartup =
    input.run !== undefined &&
    session.lifetime === "fresh" &&
    session.status === "starting" &&
    wait > 0;
  if (waitForStartup) {
    yield* awaitFinished(scope, session.sessionId, ComputeExecutionId.make(input.run), wait, true);
  }
  let execution = yield* latestExecution(scope, session, input.run);
  if (!waitForStartup && !isFinished(execution) && wait > 0) {
    yield* awaitFinished(scope, session.sessionId, execution.request.executionId, wait);
    execution = yield* latestExecution(scope, session, execution.request.executionId);
  }
  return yield* describeRun(
    scope,
    yield* refreshed(scope, session),
    execution,
    input.includeImages ?? true,
  );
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
      ? // Installing cannot show a notice, so ownedSession leaves it for the next run to deliver.
        yield* ownedSession(scope, "python", { _tag: "agent", threadId: scope.threadId })
      : yield* requireSession(scope, sessionId, "existing");
  if (session.languageId !== PYTHON)
    return yield* toolError(
      "compute-failed",
      `Session '${session.sessionId}' runs ${session.languageId}, not Python.`,
    );
  for (
    let poll = 0;
    session.runtime === null && session.status === "starting" && poll < waitSeconds;
    poll += 1
  ) {
    yield* Effect.sleep(Duration.seconds(1));
    session = yield* requireSession(scope, session.sessionId, "existing");
  }
  if (session.runtime === null && session.status !== "starting")
    return yield* toolError(
      "compute-failed",
      `Session '${session.sessionId}' could not start a Python${
        session.lostReason === null ? "" : `: ${session.lostReason}`
      }. Call scient_compute_inventory to see the Pythons Scient can use.`,
    );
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
    const gateway = yield* ComputeMcpGateway;
    const cwd = yield* consumeAgentWorkspace().pipe(
      Effect.map((workspace) => workspace.binding.canonicalRoot),
      Effect.orElseSucceed(() => null),
    );
    const inventory = yield* gateway.runtimeInventory();
    const inspection = yield* gateway.inspectRuntimes({ cwd, refresh: false });
    return inventorySummary(inventory, inspection);
  },
  Effect.mapError(() =>
    toolError("compute-failed", "The Scient Compute runtime inventory could not be read."),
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
