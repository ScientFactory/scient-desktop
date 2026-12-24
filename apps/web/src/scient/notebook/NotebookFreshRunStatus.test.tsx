import { describe, expect, it } from "vite-plus/test";
import { ComputeSessionId } from "@t3tools/contracts/scient-compute";

import { notebookFreshRunProblems } from "./NotebookFreshRunStatus";

const runId = ComputeSessionId.make("fresh");

describe("fresh run problems", () => {
  it("reports a notebook that could not be saved, keyed to its run", () => {
    const problems = notebookFreshRunProblems(
      {
        runId,
        outcome: {
          _tag: "completed",
          notebookSaved: false,
          notebookMessage: "The notebook changed during the run.",
        },
      },
      false,
      null,
    );
    expect(problems?.message).toBe("The notebook changed during the run.");
    expect(problems?.key).toContain("fresh");
  });
});
