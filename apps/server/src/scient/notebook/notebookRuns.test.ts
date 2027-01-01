// oxlint-disable effecttsgo/node-builtin-import -- the runs under test publish to real folders.
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ComputeExecutionRecord } from "@t3tools/contracts/scient-compute";
import { ComputeResultsError } from "@t3tools/contracts/scientComputeResults";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { failedNotebookRun, freshRunCall } from "../../telemetry/NotebookRunAnalytics.ts";
import type { OperationObservation } from "../../telemetry/OperationAnalytics.ts";
import type { ComputeSettledRun } from "../compute/ComputeSessionService.ts";
import { computeResultsStagingFolder } from "../compute/LocalComputeStore.ts";
import { makeNotebookRunJobs } from "./NotebookRunJobs.ts";
import { makeNotebookRuns, mergedReads } from "./notebookRuns.ts";

const cell = (reads?: { files: ReadonlyArray<string>; inputWrites?: ReadonlyArray<string> }) =>
  ({
    result:
      reads === undefined
        ? {}
        : {
            reads: {
              files: reads.files.map((path) => ({ path, size: 1, mtimeNs: "1", ctimeNs: "1" })),
              truncated: false,
              ...(reads.inputWrites === undefined ? {} : { inputWrites: reads.inputWrites }),
            },
          },
  }) as unknown as ComputeExecutionRecord;

describe("a notebook run's inputs", () => {
  it("keeps a file read before a later cell rewrote it, and drops one an earlier cell wrote", async () => {
    const reads = await mergedReads([
      cell({ files: ["/p/lookup.csv"], inputWrites: ["/p/made.csv"] }),
      cell({ files: ["/p/made.csv"], inputWrites: ["/p/lookup.csv"] }),
    ]);
    expect(reads?.files.map((file) => file.path)).toEqual(["/p/lookup.csv"]);
    expect(reads?.truncated).toBe(false);
  });

  it("calls inputs incomplete when a cell has no read record", async () => {
    const reads = await mergedReads([cell({ files: ["/p/a.csv"] }), cell()]);
    expect(reads?.truncated).toBe(true);
  });
});

describe("what a fresh run says of its results", () => {
  const PROJECT = "project";
  const finishedAt = "2026-12-29T08:00:01.000Z";

  /** Real runs over a fake runtime whose cells all succeed, so only saving can go wrong. */
  const freshRun = (options: {
    readonly sweep?: boolean;
    readonly notebookSaves?: boolean;
    readonly resultsBlocked?: boolean;
  }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-notebook-run-" });
      const computeDir = NodePath.join(root, "compute");
      const settled = yield* PubSub.unbounded<ComputeSettledRun>({ replay: 8 });
      const executions: ComputeExecutionRecord[] = [];
      const session = (sessionId: string) =>
        ({ sessionId, generation: 1, status: "ready", label: "Python", runtime: null }) as never;
      const gateway = {
        projectWithAdmission: () => Effect.succeed({ projectId: PROJECT, root }),
        startSession: (input: {
          readonly sessionId: string;
          readonly notebookRun: { readonly executionId: string };
        }) =>
          Effect.gen(function* () {
            const folder = computeResultsStagingFolder(
              computeDir,
              PROJECT,
              input.sessionId,
              input.notebookRun.executionId,
            );
            // Without the folder a run saves results to, publishing throws after the cells ran.
            if (options.resultsBlocked !== true)
              yield* fs.makeDirectory(folder!, { recursive: true });
            return session(input.sessionId);
          }),
        getSession: ({ sessionId }: { sessionId: string }) => Effect.succeed(session(sessionId)),
        stopSession: () => Effect.void,
        settledRunRecorded: () => Effect.void,
        settledRuns: Stream.fromPubSub(settled),
        submitCells: (input: {
          readonly sessionId: string;
          readonly cells: ReadonlyArray<{ readonly executionId: string; readonly code: string }>;
        }) =>
          Effect.forEach(input.cells, ({ executionId, code }) => {
            const execution = {
              request: {
                sessionId: input.sessionId,
                executionId,
                code,
                source: { _tag: "console" },
                submittedAt: finishedAt,
              },
              result: {
                status: "succeeded",
                startedAt: finishedAt,
                finishedAt,
                diagnostics: [],
                executionCount: 1,
                truncated: false,
              },
            } as unknown as ComputeExecutionRecord;
            executions.push(execution);
            return PubSub.publish(settled, { projectId: PROJECT, execution } as never);
          }),
        getExecution: ({ executionId }: { executionId: string }) =>
          Effect.succeed(executions.find((entry) => entry.request.executionId === executionId)),
        listAllExecutions: ({ sessionId }: { sessionId: string }) =>
          Effect.succeed(executions.filter((entry) => entry.request.sessionId === sessionId)),
      };
      const observed: OperationObservation[] = [];
      const runs = makeNotebookRuns({
        computeDir,
        jobs: yield* makeNotebookRunJobs,
        workspacePaths: {
          resolveRelativePathWithinRoot: ({ relativePath }: { relativePath: string }) =>
            Effect.succeed({ relativePath }),
        } as never,
        gateway: gateway as never,
        notebooks: {
          reserveFreshRun: () => Effect.void,
          freshSnapshot: () =>
            Effect.succeed({
              revision: "snapshot",
              executionBasis: "basis",
              language: "python",
              cells: [
                { id: "parameters", source: "limit = 1", cellType: "code", parameterCell: true },
                { id: "cell", source: "print(limit)", cellType: "code" },
              ],
            }),
          saveFreshRun: () =>
            options.notebookSaves === false
              ? Effect.fail(new ComputeResultsError({ message: "The code changed." }))
              : Effect.void,
        } as never,
        notebookOutputs: () =>
          Effect.succeed({ outputs: [], executionCount: 1, truncated: false }) as never,
        observe: (input) => Effect.sync(() => void observed.push(input)),
      });
      const outcome = yield* runs.run({
        cwd: root,
        scriptPath: "analysis.ipynb",
        ...(options.sweep === true ? { sweep: [{ limit: "1" }, { limit: "2" }] } : {}),
      } as never);
      return { outcome, call: freshRunCall(outcome), event: observed.at(-1) };
    });

  const notSaved = (failureCategory: string, failureOwner: string) => ({
    runStatus: "succeeded",
    failure: {
      failureClass: "compute_notebook_failed",
      failureOwner,
      facts: { failureCategory },
    },
  });

  // regression: these outcomes were marked for the operation only, so the agent's call lost them.
  it.live("tells the call and the operation alike when cells ran but something did not save", () =>
    Effect.gen(function* () {
      const saved = yield* freshRun({});
      expect(saved.outcome).toEqual({ _tag: "completed", notebookSaved: true });
      expect(saved.call).toEqual({ runStatus: "succeeded" });
      expect(saved.event?.status).toBe("completed");

      const notebook = yield* freshRun({ notebookSaves: false });
      expect(notebook.outcome).toMatchObject({ _tag: "completed", notebookSaved: false });
      expect(notebook.call).toEqual(notSaved("notebook-not-saved", "unknown"));

      const results = yield* freshRun({ resultsBlocked: true });
      expect(results.outcome).toMatchObject({ _tag: "completed", notebookSaved: true });
      expect(results.call).toEqual(notSaved("publication-failed", "scient"));

      const emptySweep = yield* freshRun({ sweep: true });
      expect(emptySweep.outcome._tag).toBe("failed");
      expect(emptySweep.call).toEqual(notSaved("no-results", "code"));

      const blockedSweep = yield* freshRun({ sweep: true, resultsBlocked: true });
      expect(blockedSweep.outcome._tag).toBe("failed");
      expect(blockedSweep.call).toEqual(notSaved("publication-failed", "scient"));

      for (const { call, event } of [notebook, results, emptySweep, blockedSweep]) {
        expect(event?.status).toBe("failed");
        expect(event?.attribution).toEqual({
          failureOwner: call.failure?.failureOwner,
          failureCategory: call.failure?.facts?.failureCategory,
        });
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it("does not say code ran when a run was refused before it started", () => {
  expect(freshRunCall(failedNotebookRun("publication-failed", "private", { ran: false }))).toEqual({
    failure: {
      failureClass: "compute_notebook_failed",
      failureOwner: "scient",
      facts: { failureCategory: "publication-failed" },
    },
  });
});
