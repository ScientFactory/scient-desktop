// oxlint-disable effecttsgo/node-builtin-import -- a real project folder for the workspace receipt.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { normalizeInheritedEvent } from "@scientfactory/analytics";
import { initializeScientProject } from "@scientfactory/project-init";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ComputeExecutionRecord,
  ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  computeToolFailure,
  markComputeFailure,
  rememberFailedStart,
  rememberUnstartedProgram,
} from "../../../telemetry/ComputeFailures.ts";
import {
  failedNotebookRun,
  failedNotebookRunFrom,
  markFreshRunEnded,
  scriptResultsFailure,
  unstartedFreshRun,
} from "../../../telemetry/NotebookRunAnalytics.ts";
import {
  noteToolFailure,
  scientToolOutcome,
  ToolFailureNote,
  type ToolFailureFacts,
} from "../../../telemetry/ScientMcpAnalytics.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import {
  listScientComputeInventory,
  readScientComputeOutput,
  runScientCompute,
  runScientComputeFile,
} from "./handlers.ts";
import { runScientResults } from "./resultHandlers.ts";

const THREAD = "thread-call-facts";
const PRIVATE = "C:\\Users\\private\\patients.csv";

const runtime = {
  executable: `${PRIVATE}\\python.exe`,
  source: "path",
  languageVersion: "3.12.4",
  origin: "Homebrew",
};
const session = (extra: Record<string, unknown> = {}) =>
  ({
    sessionId: "session",
    languageId: "python",
    label: "Python",
    status: "ready",
    generation: 1,
    lostReason: null,
    createdAt: "2026-12-18T10:00:00.000Z",
    owner: { _tag: "agent", threadId: THREAD },
    ...extra,
  }) as unknown as ComputeSessionRecord;

const execution = (executionId: string, result: Record<string, unknown> | null) =>
  ({
    request: {
      executionId,
      sessionId: "session",
      code: "1/0",
      source: { _tag: "console" },
      actor: { _tag: "agent", threadId: THREAD },
      submittedAt: "2026-12-18T10:00:01.000Z",
    },
    result,
  }) as unknown as ComputeExecutionRecord;

const failure = (reason: string, cause?: unknown) => ({
  _tag: "ComputeGatewayError",
  message: `private ${PRIVATE}`,
  reason,
  ...(cause === undefined ? {} : { cause }),
});

const gateway = (overrides: Record<string, unknown> = {}) => ({
  readFile: () => Effect.succeed({ relativePath: "missing.py", contents: "", exists: false }),
  searchEntries: () => Effect.succeed({ entries: [], truncated: false }),
  listSessions: () => Effect.succeed([]),
  listExecutions: () => Effect.succeed([]),
  ownedSessions: () => Effect.succeed([session()]),
  subscribeSessions: () => Effect.succeed(Stream.empty),
  getSession: () => Effect.succeed(session()),
  listOutputs: () => Effect.succeed({ outputs: [], corruptLineCount: 0 }),
  submitExecution: ({ executionId }: { readonly executionId: string }) =>
    Effect.succeed(
      execution(executionId, {
        status: "failed",
        startedAt: "2026-12-18T10:00:01.000Z",
        finishedAt: "2026-12-18T10:00:02.000Z",
        writtenFiles: [],
        diagnostics: [],
      }),
    ),
  ...overrides,
});

/** What one call reports: the tool's outcome, as the contract lets it leave the computer. */
const reported = <A, E>(
  call: Effect.Effect<A, E, ComputeMcpGateway | AgentInvocationContext | WorkspaceBindingResolver>,
  fake: object,
) =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "compute-call-facts-")),
    );
    yield* Effect.promise(() => initializeScientProject({ root }));
    const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(root);
    const facts: ToolFailureFacts = {};
    const result = yield* call.pipe(
      Effect.tapError(noteToolFailure),
      Effect.provideService(ToolFailureNote, facts),
      Effect.provideService(ComputeMcpGateway, fake as never),
      Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
      Effect.provideService(AgentInvocationContext, {
        environmentId: workspace.binding.environmentId,
        threadId: ThreadId.make(THREAD),
        providerSessionId: "provider-session",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        capabilities: new Set(["compute"] as const),
        issuedAt: 1,
        workspace,
      }),
      Effect.result,
    );
    const outcome = scientToolOutcome(
      result._tag === "Success" ? { isError: false, content: [] } : { isError: true, content: [] },
      facts,
    );
    const sent = normalizeInheritedEvent(
      "mcp.tool.invoked",
      { tool: "scient_compute_run", ...outcome },
      { appVersion: "0.6.46", buildChannel: "stable" },
    )?.properties;
    expect(JSON.stringify(sent)).not.toMatch(/private|patients|thread-call|python\.exe/iu);
    return sent;
  });

describe("what an agent's Compute call reports", () => {
  it.effect("tells code that failed apart from a tool that failed", () =>
    Effect.gen(function* () {
      const code = yield* reported(runScientCompute({ code: "1/0" }), gateway());
      expect(code).toMatchObject({
        outcome: "ok",
        runStatus: "failed",
        language: "python",
        entry: "console",
        sessionKind: "agent",
        sessionUse: "reused",
      });
      expect(code).not.toHaveProperty("failureClass");
      expect(code).not.toHaveProperty("failureStep");

      const tool = yield* reported(
        runScientCompute({ code: "1/0" }),
        gateway({ submitExecution: () => Effect.fail(failure("queue-full")) }),
      );
      expect(tool).toMatchObject({
        outcome: "error",
        failureStep: "submit",
        failureClass: "compute_queue_full",
      });
      expect(tool).not.toHaveProperty("runStatus");
    }),
  );

  it.effect("says why no runtime could start, and which step refused it", () =>
    Effect.gen(function* () {
      const missing = yield* reported(
        runScientCompute({ code: "1" }),
        gateway({
          ownedSessions: () => Effect.succeed([]),
          startSession: () =>
            Effect.fail(
              failure(
                "runtime-missing",
                markComputeFailure(failure("runtime-missing"), {
                  step: "discovery",
                  problem: "store-alias",
                  runtimeChoice: "automatic",
                  runtimesFound: 0,
                }),
              ),
            ),
        }),
      );
      expect(missing).toMatchObject({
        outcome: "error",
        failureClass: "compute_runtime_missing",
        failureOwner: "environment",
        failureCategory: "runtime-missing",
        failureStep: "discovery",
        runtimeProblem: "store-alias",
        runtimeChoice: "automatic",
        runtimesFound: 0,
        language: "python",
        sessionUse: "started",
      });
      const refused = yield* reported(
        runScientCompute({ code: "1" }),
        gateway({
          ownedSessions: () => Effect.succeed([]),
          startSession: () =>
            Effect.fail(
              markComputeFailure(failure("runtime-unusable"), {
                step: "verification",
                problem: "probe-exit",
                runtimeChoice: "explicit",
                runtimesFound: 1,
                runtime,
              }),
            ),
        }),
      );
      expect(refused).toMatchObject({
        failureStep: "verification",
        runtimeProblem: "probe-exit",
        runtimeChoice: "explicit",
        runtimeSource: "path",
        runtimeOrigin: "homebrew",
        runtimeVersion: "3.12",
      });
    }),
  );

  it.effect("carries a failed start's reason on the run it cancelled", () =>
    Effect.gen(function* () {
      const id = "session-that-never-started";
      rememberFailedStart(
        id,
        markComputeFailure(failure("transport-failed"), {
          step: "launch",
          problem: "start-timeout",
        }),
      );
      const ended = session({ sessionId: id, status: "failed" });
      const sent = yield* reported(
        runScientCompute({ code: "1" }),
        gateway({
          ownedSessions: () => Effect.succeed([{ ...ended, status: "starting" }]),
          getSession: () => Effect.succeed(ended),
          submitExecution: ({ executionId }: { readonly executionId: string }) =>
            Effect.succeed(
              execution(executionId, {
                status: "cancelled",
                startedAt: null,
                finishedAt: "2026-12-18T10:00:02.000Z",
                writtenFiles: [],
              }),
            ),
        }),
      );
      expect(sent).toMatchObject({
        outcome: "ok",
        runStatus: "cancelled",
        failureClass: "compute_transport_failed",
        failureStep: "launch",
        runtimeProblem: "start-timeout",
      });
    }),
  );

  it.effect("says when Scient asked again because the session closed under the call", () =>
    Effect.gen(function* () {
      let submits = 0;
      const base = gateway();
      const sent = yield* reported(
        runScientCompute({ code: "1" }),
        gateway({
          submitExecution: (input: { readonly executionId: string }) => {
            submits += 1;
            return submits === 1
              ? Effect.fail(failure("session-not-running"))
              : base.submitExecution(input);
          },
        }),
      );
      expect(submits).toBe(2);
      expect(sent).toMatchObject({ outcome: "ok", sessionRetried: true });
    }),
  );

  // regression: a program Scient never started, or a run it refused, read as code that failed.
  it.effect("tells a run that never executed from code that failed", () =>
    Effect.gen(function* () {
      const program = (runId: string, exitCode: number | null) =>
        reported(
          runScientComputeFile({ path: "study.do", run: runId }),
          gateway({
            findRun: () => Effect.succeed(null),
            subscribeFileRuns: () => Effect.succeed(Stream.empty),
            getFileRun: () =>
              Effect.succeed({
                source: { relativePath: "study.do" },
                runtime: { kind: "stata", label: "Stata", version: null, executablePath: null },
                artifacts: [],
                receipt: {
                  runId,
                  status: "failed",
                  exitCode,
                  failureMessage: `private ${PRIVATE}`,
                  output: [],
                  startedAt: "2026-12-18T10:00:01.000Z",
                  finishedAt: "2026-12-18T10:00:02.000Z",
                },
              }),
          }),
        );
      const ids = Array.from({ length: 4 }, () => NodeCrypto.randomUUID());
      rememberUnstartedProgram(ids[0]!, "runtime-missing");
      expect(yield* program(ids[0]!, null)).toMatchObject({
        outcome: "ok",
        entry: "run-file",
        language: "stata",
        runStatus: "failed",
        failureStep: "start",
        failureClass: "compute_runtime_missing",
        failureOwner: "environment",
        failureCategory: "runtime-missing",
      });
      rememberUnstartedProgram(ids[1]!, "source-changed");
      expect(yield* program(ids[1]!, null)).toMatchObject({
        runStatus: "failed",
        failureStep: "start",
        failureClass: "compute_source_changed",
        failureOwner: "input",
        failureCategory: "source-changed",
      });
      const code = yield* program(ids[2]!, 9);
      expect(code).toMatchObject({
        runStatus: "failed",
        failureOwner: "code",
        failureCategory: "nonzero-exit",
      });
      // Nothing remembered says why, so nothing is claimed.
      const unknown = yield* program(ids[3]!, null);
      expect(unknown).toMatchObject({ runStatus: "failed", failureOwner: "unknown" });

      const session = (result: Record<string, unknown>) =>
        reported(
          runScientCompute({ code: "1" }),
          gateway({
            submitExecution: ({ executionId }: { readonly executionId: string }) =>
              Effect.succeed(
                execution(executionId, { status: "failed", writtenFiles: [], ...result }),
              ),
          }),
        );
      expect(
        yield* session({
          startedAt: "2026-12-18T10:00:01.000Z",
          diagnostics: [{ errorName: "Scient:SourceConflict", message: PRIVATE }],
        }),
      ).toMatchObject({
        outcome: "ok",
        runStatus: "failed",
        failureStep: "submit",
        failureClass: "compute_source_changed",
        failureOwner: "input",
        failureCategory: "source-conflict",
      });
      const raised = yield* session({
        startedAt: "2026-12-18T10:00:01.000Z",
        diagnostics: [{ errorName: "ZeroDivisionError", message: PRIVATE }],
      });
      expect(raised).toMatchObject({ outcome: "ok", runStatus: "failed" });
      for (const sent of [code, unknown, raised])
        for (const field of ["failureStep", "failureClass"]) expect(sent).not.toHaveProperty(field);
    }),
  );

  // regression: the retry's failure was reported with the runtime of the session that closed.
  it.effect("drops the closed session's runtime when its replacement cannot start", () =>
    Effect.gen(function* () {
      let looked = 0;
      const sent = yield* reported(
        runScientCompute({ code: "1", waitSeconds: 0 }),
        gateway({
          ownedSessions: () => Effect.succeed((looked += 1) === 1 ? [session({ runtime })] : []),
          submitExecution: () => Effect.fail(failure("session-not-running")),
          startSession: () =>
            Effect.fail(markComputeFailure(failure("capacity-reached"), { step: "admission" })),
        }),
      );
      expect(sent).toMatchObject({
        sessionRetried: true,
        sessionUse: "started",
        failureStep: "admission",
        failureClass: "compute_capacity_reached",
      });
      expect(sent).not.toHaveProperty("runtimeSource");
      expect(sent).not.toHaveProperty("runtimeVersion");
    }),
  );

  // regression: noting the language decoded an argument the named session ignores.
  it.effect("runs in a named session whatever its ignored language says", () =>
    Effect.gen(function* () {
      expect(
        yield* reported(
          runScientCompute({ code: "1", session: "session", language: " " }),
          gateway({ listSessions: () => Effect.succeed([session()]) }),
        ),
      ).toMatchObject({ outcome: "ok", language: "python", sessionUse: "named" });
    }),
  );

  // regression: the run's report kept the runtime of the other session the call had named.
  it.effect("reports the session that holds the run, not the one named with it", () =>
    Effect.gen(function* () {
      const other = session({ sessionId: "other", languageId: "r" });
      const sent = yield* reported(
        readScientComputeOutput({ session: "session", run: "elsewhere" }),
        gateway({
          listSessions: () => Effect.succeed([session({ runtime })]),
          getExecution: () => Effect.succeed(null),
          findRun: () =>
            Effect.succeed({ session: other, execution: execution("elsewhere", null) }),
        }),
      );
      expect(sent).toMatchObject({ language: "r" });
      for (const field of ["runtimeSource", "runtimeVersion", "sessionUse"])
        expect(sent).not.toHaveProperty(field);
    }),
  );

  it.effect("places a failed read of a run, and an inventory that could not be read", () =>
    Effect.gen(function* () {
      expect(
        yield* reported(
          readScientComputeOutput({ session: "session" }),
          gateway({ listExecutions: () => Effect.fail(failure("persistence-failed")) }),
        ),
      ).toMatchObject({ outcome: "error", failureStep: "session" });
      expect(
        yield* reported(
          listScientComputeInventory(),
          gateway({ runtimeInventory: () => Effect.fail(failure("operation-failed")) }),
        ),
      ).toMatchObject({ outcome: "error", failureStep: "operation" });
    }),
  );

  it.effect("tells a fresh run's failed code from one that never started or was stopped", () =>
    Effect.gen(function* () {
      const rerun = (outcome: object) =>
        reported(
          runScientResults({ path: "analysis.ipynb" }),
          gateway({ rerunResults: () => Effect.succeed(outcome) }),
        );
      const start = markComputeFailure(failure("runtime-missing"), {
        step: "discovery",
        problem: "none-found",
      });
      const unstarted = {
        runStatus: "cancelled",
        failureClass: "compute_runtime_missing",
        failureOwner: "environment",
        failureStep: "discovery",
        runtimeProblem: "none-found",
      };
      expect(yield* rerun(unstartedFreshRun(computeToolFailure(start)!, "private"))).toMatchObject(
        unstarted,
      );
      expect(
        yield* rerun(failedNotebookRunFrom({ message: "private", cause: start })),
      ).toMatchObject(unstarted);
      const code = yield* rerun(
        failedNotebookRun({ failureOwner: "code", failureCategory: "code-error" }, "private"),
      );
      expect(code).toMatchObject({ outcome: "ok", runStatus: "failed" });
      expect(code).not.toHaveProperty("failureClass");
      const stopped = yield* rerun(failedNotebookRun("stopped", "private"));
      expect(stopped).toMatchObject({ runStatus: "cancelled" });
      expect(stopped).not.toHaveProperty("failureClass");
      expect(yield* rerun(failedNotebookRun("publication-failed", "private"))).toMatchObject({
        runStatus: "succeeded",
        failureClass: "compute_notebook_failed",
        failureOwner: "scient",
        failureCategory: "publication-failed",
      });
    }),
  );

  // regression: a script that ran and published nothing read as a call with nothing wrong.
  it.effect("says why a script that succeeded has no published results", () =>
    Effect.gen(function* () {
      const result = {
        status: "succeeded",
        startedAt: "2026-12-18T10:00:01.000Z",
        finishedAt: "2026-12-18T10:00:02.000Z",
        writtenFiles: [],
        diagnostics: [],
      };
      const run = execution("run", result);
      const script = {
        ...run,
        request: {
          ...run.request,
          source: { _tag: "document", origin: "file", path: "a.py", range: null },
        },
      };
      const outcome = { _tag: "failed", message: `private ${PRIVATE}` };
      const sent = yield* reported(
        readScientComputeOutput({ session: "session", run: "run" }),
        gateway({
          getSession: () => Effect.succeed(session({ lifetime: "fresh" })),
          listExecutions: () => Effect.succeed([script]),
          getExecution: () => Effect.succeed(script),
          resultPublication: () =>
            Effect.succeed(
              markFreshRunEnded(
                outcome,
                "succeeded",
                scriptResultsFailure(run.result!, "no-results"),
              ),
            ),
        }),
      );
      expect(sent).toMatchObject({
        outcome: "ok",
        runStatus: "succeeded",
        failureClass: "compute_results_failed",
        failureOwner: "code",
        failureCategory: "no-results",
      });
      // Its code ran, so no step says otherwise.
      expect(sent?.failureStep).toBeUndefined();
    }),
  );

  it.effect("classes a refusal of its own as the caller's to correct, before any runtime", () =>
    Effect.gen(function* () {
      expect(
        yield* reported(runScientComputeFile({ path: "missing.py" }), gateway()),
      ).toMatchObject({
        outcome: "error",
        failureClass: "compute_file_missing",
        failureOwner: "input",
        failureStep: "request",
      });
      expect(
        yield* reported(
          runScientCompute({ code: "1" }),
          gateway({ submitExecution: () => Effect.fail({ message: `private ${PRIVATE}` }) }),
        ),
      ).toMatchObject({ failureClass: "compute_unclassified", failureStep: "submit" });
    }),
  );
});
