import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { OrchestrationV2SubagentPresentation } from "./orchestrationV2.ts";

describe("native subagent presentation wire contract", () => {
  it("rejects unbounded phases, invalid counters and executable display URLs", () => {
    const valid = Schema.is(OrchestrationV2SubagentPresentation);
    expect(
      valid({
        kind: "workflow",
        phases: Array.from({ length: 65 }, (_, index) => ({ index, title: "phase" })),
      }),
    ).toBe(false);
    expect(valid({ kind: "subagent", usage: { totalTokens: -1 } })).toBe(false);
    expect(valid({ kind: "workflow", runHandles: { sessionUrl: "javascript:run()" } })).toBe(false);
  });
});
