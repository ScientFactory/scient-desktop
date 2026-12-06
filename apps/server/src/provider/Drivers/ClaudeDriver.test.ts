import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";

import { assistedClaudeConnectionMethods } from "./ClaudeDriver.ts";

describe("ClaudeDriver assisted account boundary", () => {
  it("offers subscription login first with Console as the fallback", () => {
    expect(assistedClaudeConnectionMethods({})).toEqual(["claude_subscription", "claude_console"]);
    expect(assistedClaudeConnectionMethods({ CLAUDE_CODE_USE_BEDROCK: "false" })).toEqual([
      "claude_subscription",
      "claude_console",
    ]);
  });

  it("does not offer account actions that cannot configure an external backend", () => {
    expect(assistedClaudeConnectionMethods({ ANTHROPIC_API_KEY: "configured" })).toEqual([]);
    expect(assistedClaudeConnectionMethods({ ANTHROPIC_BASE_URL: "https://example.com" })).toEqual(
      [],
    );
    expect(assistedClaudeConnectionMethods({ CLAUDE_CODE_USE_BEDROCK: "1" })).toEqual([]);
    expect(assistedClaudeConnectionMethods({ CLAUDE_CODE_USE_VERTEX: "true" })).toEqual([]);
    expect(assistedClaudeConnectionMethods({ CLAUDE_CODE_USE_FOUNDRY: "yes" })).toEqual([]);
  });
});
