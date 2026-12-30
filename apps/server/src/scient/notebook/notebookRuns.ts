// oxlint-disable effecttsgo/node-builtin-import -- result staging and run identifiers are server-owned.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeSessionId,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeExecutionRecord,
  type ComputeNotebookOutputsResult,
} from "@t3tools/contracts/scient-compute";
import {
  ComputeResultsError,
  type ComputeResultParameter,
  type ComputeResultsRerunResult,
} from "@t3tools/contracts/scientComputeResults";
import type {
  NotebookFreshRunInput,
  NotebookFreshRun,
  NotebookFreshRunStatusInput,
  NotebookFreshRunStopInput,
  NotebookFreshRunSubscribeInput,
} from "@t3tools/contracts/scientNotebook";
import { notebookCellRun } from "@t3tools/shared/notebookStaleness";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { makeComputeNotebookOutputs } from "../compute/ComputeNotebookOutputs.ts";
import type { ComputeRpcGateway } from "../compute/ComputeRpcGateway.ts";
import { computeResultsStagingFolder } from "../compute/LocalComputeStore.ts";
import {
  makeResultsReader,
  mergeResultEnvironment,
  prepareResultRun,
  publishScriptRun,
  summarizeRevision,
  type SettledScriptRun,
} from "../results/resultRevisions.ts";
import {
  beginResultAttempt,
  clearResultFailuresThrough,
  forgetResultAttempt,
  recordFailedResultAttempt,
} from "../results/resultAttempts.ts";
import type { ComputeSettledRun } from "../compute/ComputeSessionService.ts";
import type { NotebookRunJobs, ReportNotebookJob } from "./NotebookRunJobs.ts";
import type { NotebookStore } from "./NotebookStore.ts";
import type { WorkspacePaths } from "../../workspace/WorkspacePaths.ts";
import { executedNotebookCells, notebookExecutionDigest } from "./notebookRevisionSource.ts";
import { planNotebookRun } from "./notebookRunPlan.ts";
import { failedStartOf } from "../../telemetry/ComputeFailures.ts";
import { computeRunAttribution, failedExecutionFacts } from "../../telemetry/FailureAttribution.ts";
import {
  failedNotebookRun,
  failedNotebookRunFrom,
  unstartedFreshRun,
  markNotebookRunFailure,
  observeNotebookRun,
  refuseNotebookRun,
  type NotebookRunDimensions,
} from "../../telemetry/NotebookRunAnalytics.ts";
import type { OperationObservation } from "../../telemetry/OperationAnalytics.ts";

const isComputeResultsError = Schema.is(ComputeResultsError);

/** A run whose cells finished, marked for telemetry when its results or notebook did not save. */
const finishedRun = <Outcome extends object>(
  outcome: Outcome,
  saved: { readonly results: boolean; readonly notebook: boolean },
): Outcome =>
  saved.results && saved.notebook
    ? outcome
    : markNotebookRunFailure(outcome, saved.results ? "notebook-not-saved" : "publication-failed");

export async function mergedReads(
  executions: ReadonlyArray<ComputeExecutionRecord>,
): Promise<SettledScriptRun["reads"]> {
  type Reads = NonNullable<SettledScriptRun["reads"]>;
  const files = new Map<string, Reads["files"][number]>();
  // A file an earlier cell wrote is the run's own; one read before any cell wrote it is an input.
  const writtenEarlier = new Set<string>();
  const directories = new Map<string, NonNullable<Reads["directories"]>[number]>();
  let directoriesObserved = false;
  let readsOutsideProject: number | undefined;
  let outsideDataPaths: Set<string> | undefined;
  let tracked = false;
  let untracked = false;
  let truncated = false;
  for (const execution of executions) {
    const reads = execution.result?.reads;
    if (reads === undefined) {
      untracked = true;
      continue;
    }
    tracked = true;
    truncated ||= reads.truncated;
    for (const file of reads.files) {
      if (files.has(file.path) || writtenEarlier.has(file.path)) continue;
      if (
        writtenEarlier.size > 0 &&
        writtenEarlier.has(await NodeFSP.realpath(file.path).catch(() => file.path))
      )
        continue;
      if (files.size >= 2_000) {
        truncated = true;
        break;
      }
      files.set(file.path, file);
    }
    for (const path of reads.inputWrites ?? []) writtenEarlier.add(path);
    if (reads.directories !== undefined) {
      directoriesObserved = true;
      for (const directory of reads.directories) {
        if (directories.has(directory.path)) continue;
        if (directories.size >= 128) {
          truncated = true;
          break;
        }
        directories.set(directory.path, directory);
      }
    }
    if (reads.outsideDataPaths !== undefined) {
      outsideDataPaths ??= new Set();
      for (const path of reads.outsideDataPaths) {
        if (outsideDataPaths.has(path) || outsideDataPaths.size < 64) outsideDataPaths.add(path);
        else truncated = true;
      }
    }
    if (reads.readsOutsideProject !== undefined) {
      readsOutsideProject = (readsOutsideProject ?? 0) + reads.readsOutsideProject;
    }
  }
  // A cell without a read record leaves the run's inputs incomplete.
  truncated ||= tracked && untracked;
  return tracked
    ? {
        files: [...files.values()],
        ...(directoriesObserved ? { directories: [...directories.values()] } : {}),
        ...(outsideDataPaths !== undefined
          ? {
              outsideDataPaths: [...outsideDataPaths].toSorted(),
              readsOutsideProject: outsideDataPaths.size,
            }
          : readsOutsideProject === undefined
            ? {}
            : { readsOutsideProject }),
        truncated,
      }
    : undefined;
}

export function makeNotebookRuns(deps: {
  readonly computeDir: string;
  readonly jobs: NotebookRunJobs["Service"];
  readonly workspacePaths: WorkspacePaths["Service"];
  readonly gateway: Pick<
    ComputeRpcGateway,
    | "projectWithAdmission"
    | "watchProject"
    | "startSession"
    | "stopSession"
    | "getSession"
    | "submitCells"
    | "listAllExecutions"
    | "getExecution"
    | "settledRuns"
    | "settledRunRecorded"
  >;
  readonly notebooks: Pick<
    NotebookStore["Service"],
    "reserveFreshRun" | "freshSnapshot" | "saveFreshRun"
  >;
  readonly notebookOutputs: ReturnType<typeof makeComputeNotebookOutputs>;
  /** Reports each fresh run's outcome; absent in hosts without analytics. */
  readonly observe?: (input: OperationObservation) => Effect.Effect<void>;
}) {
  const { gateway, notebooks } = deps;
  const observe = deps.observe ?? (() => Effect.void);
  const layout = { computeDir: deps.computeDir };

  type Request = NotebookFreshRunInput & { readonly threadId?: string };
  type Project = Effect.Success<ReturnType<typeof gateway.projectWithAdmission>>;
  type Snapshot = Effect.Success<ReturnType<typeof notebooks.freshSnapshot>>;
  type Attempt = {
    readonly sessionId: ComputeSessionId;
    readonly executionId: ComputeExecutionId;
    parameters?: ReadonlyArray<ComputeResultParameter>;
    failedCell?: ComputeExecutionRecord;
    cancelledCell?: ComputeExecutionRecord;
  };
  const projectForRun = (cwd: string) =>
    gateway
      .projectWithAdmission({ cwd })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ComputeResultsError({ message: "The project could not be opened.", cause }),
        ),
      );
  const jobKey = (project: Project, path: string) => {
    const scope = project.admission?.scope;
    return JSON.stringify([
      project.projectId,
      project.root,
      scope?.bindingId,
      scope?.authorityGeneration,
      path,
    ]);
  };
  const notebookPath = (project: Project, path: string) =>
    deps.workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: project.root, relativePath: path })
      .pipe(
        Effect.map(({ relativePath }) => relativePath),
        Effect.mapError(
          (cause) =>
            new ComputeResultsError({
              message: "Choose a notebook inside this project.",
              cause,
            }),
        ),
      );

  const execute = Effect.fn("NotebookRuns.execute")(function* (
    request: Request,
    project: Project,
    receipt: Snapshot,
    report: ReportNotebookJob,
    attempt?: Attempt,
  ) {
    const address = { cwd: project.root, path: request.scriptPath };
    const alternative = attempt === undefined;
    const setup = yield* Effect.tryPromise({
      try: () =>
        prepareResultRun(layout, {
          ...project,
          scriptPath: request.scriptPath,
          parameters: request.parameters,
          inputs: request.inputs,
        }),
      catch: (cause) =>
        markNotebookRunFailure(
          new ComputeResultsError({
            message:
              cause instanceof Error ? cause.message : "The notebook inputs could not be read.",
            cause,
          }),
          "setup-failed",
        ),
    });
    const overrides = Object.fromEntries(setup.parameters.map(({ name, value }) => [name, value]));
    const injectionId =
      receipt.cells.find((cell) => cell.injectedParameters)?.id ??
      NodeCrypto.randomUUID().slice(0, 12);
    const plan = yield* Effect.try({
      try: () => planNotebookRun(receipt, overrides, injectionId),
      catch: (cause) =>
        markNotebookRunFailure(
          new ComputeResultsError({
            message:
              cause instanceof Error ? cause.message : "The notebook parameters could not be read.",
            cause,
          }),
          "setup-failed",
        ),
    });
    const { parameterEnvironment, notebookSource } = plan;
    if (attempt !== undefined) attempt.parameters = plan.parameters;
    if (Buffer.byteLength(parameterEnvironment) > 30_000) {
      return failedNotebookRun(
        "parameters-too-large",
        "The parameters are too large to pass to the runtime.",
      );
    }
    const cells = plan.cells
      .filter((cell) => cell.source.trim() !== "")
      .map((cell, index) => ({
        cellId: cell.id,
        executionId:
          index === 0 && attempt !== undefined
            ? attempt.executionId
            : ComputeExecutionId.make(NodeCrypto.randomUUID()),
        code: cell.source,
      }));
    const firstCell = cells[0];
    const lastCell = cells.at(-1);
    if (firstCell === undefined || lastCell === undefined) {
      return failedNotebookRun("empty-notebook", "This notebook has no code to run.");
    }
    const plannedParameters = Object.fromEntries(
      plan.parameters.map(({ name, value }) => [name, value]),
    );
    report({
      parameters: plannedParameters,
      progress: { phase: "starting", cell: 0, total: cells.length },
    });
    const sessionId = attempt?.sessionId ?? ComputeSessionId.make(NodeCrypto.randomUUID());
    const executionId = firstCell.executionId;
    const sessionAddress = { cwd: project.root, sessionId };
    const stagingFolder = computeResultsStagingFolder(
      layout.computeDir,
      project.projectId,
      sessionId,
      executionId,
    );
    if (stagingFolder === null)
      return failedNotebookRun("publication-failed", "This run could not name a results folder.", {
        ran: false,
      });

    const operation = Effect.gen(function* () {
      yield* project.admission?.assertCurrent ?? Effect.void;
      const session = yield* gateway.startSession({
        ...sessionAddress,
        languageId: ComputeLanguageId.make(receipt.language),
        executable: null,
        owner: { _tag: "file", path: request.scriptPath },
        requester: request.threadId === undefined ? "person" : "agent",
        notebookRun: { executionId, parameters: parameterEnvironment },
      });
      const cellIds = new Map(cells.map(({ executionId, cellId }) => [executionId, cellId]));
      let completed = 0;
      let packages: ComputeSettledRun["packageEvidence"];
      const captured = yield* gateway.settledRuns.pipe(
        Stream.filter((run) => run.execution.request.sessionId === sessionId),
        Stream.take(cells.length),
        Stream.mapEffect(({ execution, packageEvidence }) => {
          packages = packageEvidence ?? packages;
          const { executionId } = execution.request;
          completed += 1;
          report({
            progress: {
              phase: "running",
              cell: Math.min(completed + 1, cells.length),
              total: cells.length,
            },
          });
          const copied = deps.notebookOutputs({ ...sessionAddress, executionId }).pipe(
            Effect.filterOrFail(
              (copy) => copy.incomplete !== true,
              () => new ComputeResultsError({ message: "A cell's output could not be read." }),
            ),
          );
          const output: Effect.Effect<
            ComputeNotebookOutputsResult,
            Effect.Error<typeof copied>
          > = alternative
            ? Effect.succeed<ComputeNotebookOutputsResult>({
                outputs: [],
                executionCount: null,
                truncated: false,
              })
            : copied;
          return output.pipe(
            // Saving the notebook without this cell's output would misstate the run.
            Effect.tapError((cause) =>
              Effect.logWarning("Notebook display output could not be copied", {
                executionId,
                cause,
              }),
            ),
            Effect.map((output) => ({
              _tag: "run-result" as const,
              cellId: cellIds.get(executionId)!,
              run: notebookCellRun(execution),
              outputs: output.outputs,
              executionCount: output.executionCount ?? execution.result?.executionCount ?? null,
              truncated: output.truncated || execution.result?.truncated === true,
            })),
            Effect.ensuring(gateway.settledRunRecorded(sessionId, executionId)),
          );
        }),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      report({ progress: { phase: "running", cell: 1, total: cells.length } });
      yield* gateway.submitCells({
        ...sessionAddress,
        expectedGeneration: session.generation,
        path: request.scriptPath,
        notebookRun: executionId,
        cells,
        ...(request.threadId === undefined
          ? {}
          : { actor: { _tag: "agent", threadId: request.threadId } }),
      });
      // Polls only the last cell; the whole history is read once, after the run ends.
      yield* Effect.gen(function* () {
        const last = yield* gateway.getExecution({
          ...sessionAddress,
          executionId: lastCell.executionId,
        });
        const current = yield* gateway.getSession(sessionAddress);
        return { last, current };
      }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("200 millis"),
          until: ({ last, current }) =>
            (last !== null &&
              last.result !== null &&
              TERMINAL_COMPUTE_EXECUTION_STATUSES.has(last.result.status)) ||
            current === null ||
            TERMINAL_COMPUTE_SESSION_STATUSES.has(current.status),
        }),
      );
      const executions = yield* gateway.listAllExecutions(sessionAddress);
      const byId = new Map(executions.map((entry) => [entry.request.executionId, entry]));
      const ran = cells.flatMap((cell) => {
        const record = byId.get(cell.executionId);
        return record === undefined ? [] : [record];
      });
      if (
        ran.length !== cells.length ||
        ran.some((entry) => entry.result?.status !== "succeeded")
      ) {
        const failure = ran.find((entry) => entry.result?.status === "failed");
        if (attempt !== undefined) {
          if (failure !== undefined) attempt.failedCell = failure;
          else {
            const cancelled = ran.find(
              (entry) => entry.result?.status === "cancelled" && entry.result.startedAt !== null,
            );
            if (cancelled !== undefined) attempt.cancelledCell = cancelled;
          }
        }
        // The session is admitted before its runtime starts, so a failed start only cancels the cells.
        const unstarted = failure === undefined ? failedStartOf(sessionId) : undefined;
        if (unstarted !== undefined)
          return unstartedFreshRun(unstarted, "The notebook stopped before all cells finished.");
        const interrupted =
          ran.some((entry) => entry.result?.status === "cancelled") &&
          !ran.some((entry) => entry.result?.status === "lost");
        return failure?.result == null
          ? failedNotebookRun(
              interrupted ? "stopped" : "cells-incomplete",
              "The notebook stopped before all cells finished.",
            )
          : failedNotebookRun(
              computeRunAttribution(
                failedExecutionFacts(failure.result),
                session.runtime?.source === "managed",
              ),
              "A notebook cell failed. Open Compute history for its error.",
            );
      }

      // Copy each cell's transcript while later cells run. Once copied, storage can reclaim it.
      const results = yield* Fiber.join(captured).pipe(Effect.orElseSucceed(() => null));
      if (results === null) {
        return failedNotebookRun(
          "output-copy-failed",
          "A cell's output could not be copied. The notebook was left as it was.",
        );
      }
      if (!report({ progress: { phase: "saving", cell: cells.length, total: cells.length } })) {
        return failedNotebookRun("stopped", "The notebook run was stopped.");
      }
      const finish = ran.at(-1)?.result?.finishedAt ?? ran[0]!.request.submittedAt;
      const environment = mergeResultEnvironment(setup.environment, packages);
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* project.admission?.assertCurrent ?? Effect.void;
          const currentProject = yield* gateway.projectWithAdmission({ cwd: request.cwd });
          if (jobKey(currentProject, request.scriptPath) !== jobKey(project, request.scriptPath)) {
            return failedNotebookRun(
              "project-changed",
              "The project changed during the notebook run.",
            );
          }
          const revision = yield* Effect.tryPromise({
            try: async () =>
              publishScriptRun(layout, {
                ...project,
                stagingFolder,
                scriptPath: request.scriptPath,
                kind: "notebook",
                ...(alternative ? { publication: "alternative" as const } : {}),
                ...setup,
                ...(environment === undefined ? {} : { environment }),
                parameters: plan.parameters,
                succeeded: true,
                language: session.label,
                code: notebookSource,
                sessionId,
                executionId,
                startedAt: ran[0]?.result?.startedAt ?? null,
                finishedAt: finish,
                threadId: request.threadId,
                runtime: {
                  executable: session.runtime?.executable ?? null,
                  version:
                    session.identity?.languageVersion ?? session.runtime?.languageVersion ?? null,
                  fingerprint: ran[0]?.request.environmentFingerprint?.hash ?? null,
                },
                reads: await mergedReads(ran),
              }),
            catch: (cause) =>
              new ComputeResultsError({
                message: "The notebook ran, but its results could not be published.",
                cause,
              }),
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Notebook results could not be published", {
                cause: error.cause,
              }).pipe(Effect.as(failedNotebookRun("publication-failed", error.message))),
            ),
          );
          const wroteNothing = "empty" in revision && revision.empty === "nothing-written";
          if (alternative && revision._tag === "failed")
            return markNotebookRunFailure(
              revision,
              wroteNothing ? "no-results" : "publication-failed",
            );
          const notebookMessage = alternative
            ? undefined
            : yield* notebooks
                .saveFreshRun({
                  ...address,
                  snapshot: receipt.executionBasis,
                  injection: plan.injection,
                  parameterCellId: plan.parameterCellId,
                  parameters: plannedParameters,
                  overrides: plan.overrides,
                  codeSha256: notebookExecutionDigest(executedNotebookCells(notebookSource)),
                  executionId,
                  results,
                })
                .pipe(
                  Effect.match({ onSuccess: () => undefined, onFailure: (cause) => cause.message }),
                );
          if (revision._tag === "failed") {
            return finishedRun(
              {
                _tag: "completed" as const,
                notebookSaved: notebookMessage === undefined,
                ...(notebookMessage === undefined ? {} : { notebookMessage }),
                ...(wroteNothing ? {} : { message: revision.message }),
              },
              { results: wroteNothing, notebook: notebookMessage === undefined },
            );
          }
          if (!alternative) {
            const { counts } = yield* Effect.promise(() =>
              makeResultsReader(layout, project.projectId, project.root).published(
                revision.revision,
              ),
            );
            report({ publishedResults: counts });
          }
          const summary = summarizeRevision(
            revision.revision,
            [...revision.revision.inputs.files, ...(revision.revision.inputs.globs ?? [])].flatMap(
              (file) =>
                file.changedDuringRun
                  ? [{ kind: "input-changed-during-run" as const, path: file.path }]
                  : [],
            ),
          );
          return finishedRun(
            {
              _tag: "published" as const,
              summary,
              ...(alternative ? {} : { notebookSaved: notebookMessage === undefined }),
              ...(notebookMessage === undefined ? {} : { notebookMessage }),
            },
            { results: true, notebook: notebookMessage === undefined },
          );
        }),
      );
    }).pipe(
      Effect.ensuring(
        gateway.getSession(sessionAddress).pipe(
          Effect.flatMap((current) =>
            current === null || TERMINAL_COMPUTE_SESSION_STATUSES.has(current.status)
              ? Effect.void
              : gateway.stopSession({
                  ...sessionAddress,
                  expectedGeneration: current.generation,
                }),
          ),

          Effect.ignore,
          Effect.andThen(
            Effect.forEach(
              cells,
              (cell) => gateway.settledRunRecorded(sessionId, cell.executionId),
              {
                discard: true,
              },
            ),
          ),
          Effect.andThen(
            Effect.promise(() =>
              NodeFSP.rm(stagingFolder, { recursive: true, force: true }).catch(() => undefined),
            ),
          ),
        ),
      ),
    );
    return yield* operation;
  });

  const runFresh = Effect.fn("NotebookRuns.runFresh")(function* (
    request: Request,
    project: Project,
    report: ReportNotebookJob,
  ) {
    const attempt: Attempt = {
      sessionId: ComputeSessionId.make(NodeCrypto.randomUUID()),
      executionId: ComputeExecutionId.make(NodeCrypto.randomUUID()),
    };
    const run = {
      projectId: project.projectId,
      scriptPath: request.scriptPath,
      sessionId: attempt.sessionId,
      executionId: attempt.executionId,
    };
    const address = { cwd: project.root, path: request.scriptPath };
    yield* project.admission?.assertCurrent ?? Effect.void;
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => beginResultAttempt(layout, run),
        catch: (cause) =>
          new ComputeResultsError({
            message: "The notebook run could not be recorded.",
            cause,
          }),
      }),
      () =>
        Effect.gen(function* () {
          yield* notebooks.reserveFreshRun(address);
          const receipt = yield* notebooks.freshSnapshot(address);
          return yield* execute(request, project, receipt, report, attempt);
        }),
      (_, exit) =>
        Effect.gen(function* () {
          const finishedAt = DateTime.formatIso(yield* DateTime.now);
          const outcome = Exit.isSuccess(exit) ? exit.value : undefined;
          if (outcome !== undefined && outcome._tag !== "failed") {
            yield* Effect.tryPromise({
              try: async () => {
                if (outcome._tag === "completed" && outcome.notebookSaved) {
                  await clearResultFailuresThrough(layout, run, finishedAt);
                }
                await forgetResultAttempt(layout, run);
              },
              catch: (cause) =>
                new ComputeResultsError({
                  message: "The completed notebook attempt could not be cleared.",
                  cause,
                }),
            }).pipe(Effect.ignore({ log: true }));
            return;
          }
          const interrupted =
            attempt.cancelledCell !== undefined ||
            (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
          const history =
            interrupted && attempt.failedCell === undefined && attempt.cancelledCell === undefined
              ? yield* gateway
                  .listAllExecutions({ cwd: project.root, sessionId: run.sessionId })
                  .pipe(Effect.orElseSucceed(() => []))
              : [];
          const execution =
            attempt.failedCell ??
            attempt.cancelledCell ??
            history.find(
              (entry) => entry.result?.status === "cancelled" && entry.result.startedAt !== null,
            );
          const source = execution?.request.source;
          const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
          const message = interrupted
            ? "The notebook run was stopped."
            : execution?.result?.failureReason ||
              outcome?.message ||
              (error instanceof Error ? error.message : "The notebook could not run.");
          yield* Effect.tryPromise({
            try: () =>
              recordFailedResultAttempt(layout, run, {
                status: interrupted ? "cancelled" : "failed",
                finishedAt: execution?.result?.finishedAt ?? finishedAt,
                message,
                hasExecution: execution !== undefined,
                ...(source?._tag === "document" && source.cell !== undefined
                  ? { cellId: source.cell }
                  : {}),
                ...(execution === undefined
                  ? {}
                  : { cellExecutionId: execution.request.executionId }),
                ...(attempt.parameters === undefined ? {} : { parameters: attempt.parameters }),
              }),
            catch: (cause) =>
              new ComputeResultsError({
                message: "The notebook attempt could not be recorded.",
                cause,
              }),
          }).pipe(Effect.ignore({ log: true }));
        }),
    );
  });

  const start = Effect.fn("NotebookRuns.start")(function* (input: Request) {
    const project = yield* projectForRun(input.cwd);
    const scriptPath = yield* notebookPath(project, input.scriptPath);
    const request = { ...input, scriptPath };
    // An agent's call names its thread; a person's Run does not.
    const dimensions: NotebookRunDimensions = {
      trigger: request.threadId === undefined ? "user" : "agent",
      mode: request.sweep === undefined ? "fresh" : "sweep",
      parameterised:
        request.sweep !== undefined ||
        (request.parameters !== undefined && Object.keys(request.parameters).length > 0),
      ...(request.sweep === undefined ? {} : { sweepSize: request.sweep.length }),
    };
    if (!scriptPath.toLowerCase().endsWith(".ipynb")) {
      yield* refuseNotebookRun(observe, dimensions, "not-a-notebook");
      return yield* new ComputeResultsError({ message: "Choose a saved .ipynb notebook." });
    }
    if (request.sweep !== undefined && request.parameters !== undefined) {
      yield* refuseNotebookRun(observe, dimensions, "setup-failed");
      return yield* new ComputeResultsError({
        message: "Choose one parameter setting or a sweep.",
      });
    }
    let sweepFailed: number | undefined;
    const job = Effect.fn("NotebookRuns.job")(
      function* (report: ReportNotebookJob) {
        if (request.sweep === undefined) return yield* runFresh(request, project, report);
        yield* project.admission?.assertCurrent ?? Effect.void;
        const address = { cwd: project.root, path: request.scriptPath };
        yield* notebooks.reserveFreshRun(address);
        const receipt = yield* notebooks.freshSnapshot(address);
        let last: ComputeResultsRerunResult = failedNotebookRun("stopped", "No settings were run.");
        let saved = 0;
        const failures: NonNullable<NotebookFreshRun["sweepSummary"]>["failures"][number][] = [];
        for (const [index, parameters] of request.sweep.entries()) {
          if (
            !report({
              parameters,
              progress: { phase: "starting", cell: 0, total: 0 },
            })
          )
            break;
          const result = yield* execute({ ...request, parameters }, project, receipt, report).pipe(
            Effect.catch((cause) => Effect.succeed(failedNotebookRunFrom(cause))),
          );
          if (result._tag === "published") {
            last = result;
            saved += 1;
          } else {
            failures.push({
              index,
              parameters,
              message: result.message ?? "The notebook did not publish results.",
            });
            if (saved === 0) last = result;
          }
          sweepFailed = failures.length;
          report({ sweepSummary: { total: request.sweep.length, saved, failures: [...failures] } });
        }
        return last;
      },
      Effect.scoped,
      Effect.mapError((cause) =>
        isComputeResultsError(cause)
          ? cause
          : new ComputeResultsError({ message: cause.message, cause }),
      ),
    );
    const parameters = request.parameters ?? request.sweep?.[0];
    return yield* deps.jobs
      .start(
        jobKey(project, request.scriptPath),
        (report) => observeNotebookRun(observe, dimensions, job(report), () => sweepFailed),
        {
          ...(parameters === undefined ? {} : { parameters }),
          progress: { phase: "starting", cell: 0, total: 0 },
        },
      )
      .pipe(Effect.tapError(() => refuseNotebookRun(observe, dimensions, "notebook-busy")));
  });
  const status = Effect.fn("NotebookRuns.status")(function* (request: NotebookFreshRunStatusInput) {
    const project = yield* projectForRun(request.cwd);
    const scriptPath = yield* notebookPath(project, request.scriptPath);
    return yield* deps.jobs.status(jobKey(project, scriptPath), request.runId);
  });
  const watch = Effect.fn("NotebookRuns.watch")(function* (
    request: NotebookFreshRunSubscribeInput,
  ) {
    return yield* gateway
      .watchProject(request, (project) =>
        Stream.unwrap(
          notebookPath(project, request.scriptPath).pipe(
            Effect.map((path) => deps.jobs.watch(jobKey(project, path))),
          ),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new ComputeResultsError({ message: "The project could not be opened.", cause }),
        ),
      );
  });
  const stop = Effect.fn("NotebookRuns.stop")(function* (request: NotebookFreshRunStopInput) {
    const project = yield* projectForRun(request.cwd);
    const scriptPath = yield* notebookPath(project, request.scriptPath);
    yield* (
      project.admission?.assertCurrent.pipe(
        Effect.mapError(
          (cause) =>
            new ComputeResultsError({
              message: "The project changed before the notebook run could be stopped.",
              cause,
            }),
        ),
      ) ?? Effect.void
    );
    return yield* deps.jobs.stop(jobKey(project, scriptPath), request.runId);
  });
  const wait = Effect.fn("NotebookRuns.wait")(function* (
    request: NotebookFreshRunStatusInput & { readonly runId: ComputeSessionId },
  ) {
    const project = yield* projectForRun(request.cwd);
    const scriptPath = yield* notebookPath(project, request.scriptPath);
    return yield* deps.jobs.wait(jobKey(project, scriptPath), request.runId);
  });
  const run = Effect.fn("NotebookRuns.run")(function* (request: Request) {
    const { runId, outcome } = yield* start(request);
    return outcome ?? (yield* wait({ ...request, runId }));
  });

  return { start, status, watch, stop, wait, run };
}
