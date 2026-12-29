import * as NodeServices from "@effect/platform-node/NodeServices";
import { ComputeExecutionId, ComputeSessionId } from "@scientfactory/compute";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { freshRunCall } from "../../telemetry/NotebookRunAnalytics.ts";
import { ComputeSessionService, type ComputeSettledRun } from "../compute/ComputeSessionService.ts";
import { ComputeResults, layer } from "./ComputeResults.ts";

const PROJECT = "project";
const sessionId = ComputeSessionId.make("session");
const executionId = ComputeExecutionId.make("execution");

// regression: a rerun read the history again to learn this, which could outlast its caller's wait.
it.live("a failed publication already says how the script's run ended", () => {
  const settled = {
    projectId: PROJECT,
    session: {},
    execution: {
      request: {
        sessionId,
        executionId,
        source: { _tag: "document", origin: "file", path: "analysis.py" },
      },
      result: { status: "failed" },
    },
  } as unknown as ComputeSettledRun;
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "scient-results-" });
  const compute = Layer.succeed(ComputeSessionService, {
    settledRuns: Stream.make(settled),
  } as never);
  return Effect.gen(function* () {
    const results = yield* ComputeResults;
    const outcome = yield* results.publication(PROJECT, sessionId, executionId);
    expect(outcome._tag).toBe("failed");
    expect(freshRunCall(outcome)).toEqual({ runStatus: "failed" });
  }).pipe(
    Effect.provide(
      layer.pipe(Layer.provide(compute), Layer.provide(config), Layer.provide(NodeServices.layer)),
    ),
  );
});
