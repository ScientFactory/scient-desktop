import { describe, expect, it } from "@effect/vitest";

import { analysisRunIdToAutoExpand } from "./analysisRunUiState";

describe("analysis run UI state", () => {
  it("opens new or active work without reopening old terminal output", () => {
    const terminal = { receipt: { runId: "old", status: "succeeded" as const } };
    const active = { receipt: { runId: "active", status: "running" as const } };
    const next = { receipt: { runId: "next", status: "succeeded" as const } };

    expect(analysisRunIdToAutoExpand([terminal], null)).toBeNull();
    expect(analysisRunIdToAutoExpand([active, terminal], null)).toBe("active");
    expect(analysisRunIdToAutoExpand([next, terminal], new Set(["old"]))).toBe("next");
    expect(analysisRunIdToAutoExpand([terminal], new Set(["old"]))).toBeNull();
  });
});
