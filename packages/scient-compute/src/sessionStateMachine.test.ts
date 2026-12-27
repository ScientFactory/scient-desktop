import { describe, expect, it } from "@effect/vitest";

import { ComputeSessionGeneration } from "./contract.ts";
import { checkComputeSessionGeneration } from "./sessionStateMachine.ts";

describe("compute session generations", () => {
  it("separates a client that fell behind from one that cannot be explained", () => {
    const current = ComputeSessionGeneration.make(3);

    expect(checkComputeSessionGeneration(current, ComputeSessionGeneration.make(3))).toEqual({
      _tag: "current",
    });
    expect(checkComputeSessionGeneration(current, ComputeSessionGeneration.make(2))).toEqual({
      _tag: "stale",
      currentGeneration: 3,
    });
    expect(checkComputeSessionGeneration(current, ComputeSessionGeneration.make(4))).toEqual({
      _tag: "ahead",
      currentGeneration: 3,
    });
  });
});
