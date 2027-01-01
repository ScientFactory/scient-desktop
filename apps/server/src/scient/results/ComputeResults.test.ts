// oxlint-disable effecttsgo/node-builtin-import -- the run's staging folder is a real one.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ComputeExecutionId, ComputeSessionId } from "@scientfactory/compute";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { freshRunCall } from "../../telemetry/NotebookRunAnalytics.ts";
import { ComputeSessionService, type ComputeSettledRun } from "../compute/ComputeSessionService.ts";
import { computeResultsStagingFolder } from "../compute/LocalComputeStore.ts";
import { ComputeResults, layer } from "./ComputeResults.ts";

const PROJECT = "project";
const sessionId = ComputeSessionId.make("session");
const executionId = ComputeExecutionId.make("execution");

const settledRun = (result: Record<string, unknown>) =>
  ({
    projectId: PROJECT,
    session: {},
    execution: {
      request: {
        sessionId,
        executionId,
        source: { _tag: "document", origin: "file", path: "analysis.py" },
      },
      result: {
        startedAt: null,
        finishedAt: "2026-12-18T10:00:02.000Z",
        diagnostics: [],
        ...result,
      },
    },
  }) as unknown as ComputeSettledRun;

const STARTED = { startedAt: "2026-12-18T10:00:01.000Z" };
const conflict = { errorName: "Scient:SourceConflict", message: "private" };

// regression: a rerun read the history again to learn this, which could outlast its caller's wait.
it.live.each([
  {
    name: "code that failed",
    result: { ...STARTED, status: "failed", diagnostics: [{ errorName: "ValueError" }] },
    staged: false,
    says: { runStatus: "failed" },
  },
  {
    name: "a run refused because its file changed",
    result: { ...STARTED, status: "failed", diagnostics: [conflict] },
    staged: true,
    says: {
      runStatus: "failed",
      failure: {
        failureClass: "compute_source_changed",
        failureOwner: "input",
        facts: { failureStep: "submit", failureCategory: "source-conflict" },
      },
    },
  },
  {
    name: "code that succeeded and wrote no results",
    result: { ...STARTED, status: "succeeded" },
    staged: true,
    says: {
      runStatus: "succeeded",
      failure: {
        failureClass: "compute_results_failed",
        failureOwner: "code",
        facts: { failureCategory: "no-results" },
      },
    },
  },
])("a failed publication already says how the script's run ended: $name", (test) => {
  const settled = settledRun(test.result);
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "scient-results-" });
  const compute = Layer.effect(
    ComputeSessionService,
    Effect.gen(function* () {
      const { computeDir } = yield* ServerConfig.ServerConfig;
      const folder = computeResultsStagingFolder(computeDir, PROJECT, sessionId, executionId)!;
      if (test.staged) yield* Effect.promise(() => NodeFSP.mkdir(folder, { recursive: true }));
      return { settledRuns: Stream.make(settled) } as never;
    }),
  );
  return Effect.gen(function* () {
    const results = yield* ComputeResults;
    if (test.staged) {
      // What an agent's own run of the file reads: the attempt on disk, which keeps only its
      // message. The first read that finds it can come before the publication is announced.
      const stored = yield* results
        .runPublication({ projectId: PROJECT, root: process.cwd() } as never, {
          sessionId,
          executionId,
          scriptPath: "analysis.py",
        })
        .pipe(Effect.repeat({ until: (read) => read._tag === "failed" }));
      expect(freshRunCall(stored)).toEqual(test.says);
    }
    const outcome = yield* results.publication(PROJECT, sessionId, executionId);
    expect(outcome._tag).toBe("failed");
    expect(freshRunCall(outcome)).toEqual(test.says);
  }).pipe(
    Effect.provide(
      layer.pipe(Layer.provide(compute), Layer.provide(config), Layer.provide(NodeServices.layer)),
    ),
  );
});
