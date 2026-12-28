import { describe, expect, it } from "vite-plus/test";

import { selectRetainedTurnFoldAssistantIds } from "./turnFoldReplies.ts";

function retainsAnswer(length: number, ...tools: string[]) {
  return selectRetainedTurnFoldAssistantIds([
    { kind: "assistant", id: "answer", text: "x".repeat(length) },
    ...tools.map((toolName) => ({ kind: "work" as const, toolName })),
    { kind: "assistant", id: "final", text: "Done." },
  ]).has("answer");
}

describe("turn folding before a short sign-off", () => {
  it("keeps a short answer across Scient and T3 housekeeping only", () => {
    expect(retainsAnswer(250, "scient_background_wait", "scient_thread_organize")).toBe(true);
    expect(retainsAnswer(250, "t3_background_wait", "t3_thread_organize")).toBe(true);
    expect(retainsAnswer(250, "scient_thread_inspect")).toBe(false);
  });

  it("keeps a long answer across two qualified Scient housekeeping calls", () => {
    expect(
      retainsAnswer(
        500,
        "mcp__scient__scient_background_wait",
        "mcp__scient__scient_thread_organize",
      ),
    ).toBe(true);
  });
});
