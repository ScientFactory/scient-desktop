import { describe, expect, it } from "@effect/vitest";

import { InvalidExecutionTransitionError, transitionExecutionStatus } from "./stateMachine.ts";

describe("execution state machine", () => {
  it("keeps terminal states terminal", () => {
    expect(() => transitionExecutionStatus("succeeded", "running")).toThrow(
      InvalidExecutionTransitionError,
    );
    expect(() => transitionExecutionStatus("cancelled", "failed")).toThrow(
      InvalidExecutionTransitionError,
    );
  });
});
