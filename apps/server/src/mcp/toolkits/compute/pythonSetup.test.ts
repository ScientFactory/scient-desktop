import { describe, expect, it } from "@effect/vitest";

import {
  computeToolFailure,
  markComputeFailure,
  type ComputeFailureMark,
} from "../../../telemetry/ComputeFailures.ts";
import { failedNotebookRun, unstartedFreshRun } from "../../../telemetry/NotebookRunAnalytics.ts";
import { computeFailed } from "./agentComputeScope.ts";
import { adviseFreshRun, pythonSetupAdvice } from "./pythonSetup.ts";

const NOT_FOUND: ComputeFailureMark = {
  languageId: "python",
  step: "discovery",
  problem: "none-found",
  runtimeChoice: "automatic",
  runtimesFound: 0,
};

/** What the gateway hands a tool: its own error around the service's marked one. */
const failedStart = (mark: ComputeFailureMark, reason = "runtime-missing") => ({
  _tag: "ComputeGatewayError",
  reason,
  message: "No python runtime was found for this project.",
  cause: markComputeFailure({ _tag: "ComputeOperationError", operation: "start", reason }, mark),
});

const adviceFor = (mark: ComputeFailureMark, reason?: string) =>
  pythonSetupAdvice(computeToolFailure(failedStart(mark, reason)));

describe("pythonSetupAdvice", () => {
  it("names the setup call and the rerun in the error an agent's run fails with", () => {
    const { message } = computeFailed(failedStart(NOT_FOUND));
    expect(message).toMatch(/^No python runtime was found for this project\. Scient can add/u);
    expect(message).toContain("call scient_compute_setup without a package");
    expect(message).toContain("Then run the same code again.");
  });

  it("covers a computer with only the Store shortcuts or a Python that cannot run", () => {
    expect(adviceFor({ ...NOT_FOUND, problem: "store-alias" })).not.toBeNull();
    expect(
      adviceFor(
        {
          ...NOT_FOUND,
          step: "verification",
          problem: "unsupported-version",
          runtime: { source: "path", languageVersion: "3.7.0" },
        },
        "runtime-unusable",
      ),
    ).not.toBeNull();
  });

  it.each<[string, ComputeFailureMark]>([
    ["another language", { ...NOT_FOUND, languageId: "r" }],
    [
      "a Python the user chose",
      { ...NOT_FOUND, problem: "selected-missing", runtimeChoice: "explicit" },
    ],
    [
      "the project's own environment",
      {
        ...NOT_FOUND,
        step: "verification",
        problem: "environment-broken",
        runtimeChoice: "project",
        runtime: { source: "project", languageVersion: "3.12.0" },
      },
    ],
    [
      "Scient's own Python, which needs a repair",
      {
        ...NOT_FOUND,
        step: "verification",
        problem: "managed-unavailable",
        runtime: { source: "managed", languageVersion: "3.12.0" },
        managedFound: true,
      },
    ],
    [
      "another Python that failed first while Scient's own needs a repair",
      {
        ...NOT_FOUND,
        step: "verification",
        problem: "unsupported-version",
        runtime: { source: "path", languageVersion: "3.7.0" },
        managedFound: true,
      },
    ],
    ["a Python that was found and did not start", { ...NOT_FOUND, step: "connection" }],
  ])("stays silent for %s", (_, mark) => {
    expect(adviceFor(mark)).toBeNull();
  });

  it("reaches a fresh notebook or script run, and leaves one that failed in its code alone", () => {
    const start = computeToolFailure(failedStart(NOT_FOUND))!;
    expect(adviseFreshRun(unstartedFreshRun(start, "The notebook stopped.")).message).toMatch(
      /^The notebook stopped\. .*scient_compute_setup/u,
    );
    const failed = failedNotebookRun(
      { failureOwner: "code", failureCategory: "code-error" },
      "A notebook cell failed.",
    );
    expect(adviseFreshRun(failed)).toBe(failed);
  });
});
