import { describe, expect, it } from "@effect/vitest";

import { analyticsFailureClass, analyticsFailureCode } from "./failureCodes.ts";

describe("analyticsFailureCode", () => {
  it.each([
    ["scient", "auth-failed"],
    ["claudeAgent", "api_error_529"],
    ["codex", "subscription_sharing_usage_limit_exceeded"],
    ["antigravity", "prompt_inactivity"],
    ["droid", "model_usage_exhausted"],
  ])("keeps %s's known code %s", (provider, code) => {
    expect(analyticsFailureCode(provider, code)).toBe(code);
  });

  it.each([
    // Identifier-shaped values a provider could send as free strings.
    ["codex", "acme_private_project_x"],
    ["scient", 503],
    ["claudeAgent", "api_error_99"],
    // A tool server's name is not a category.
    ["antigravity", "ct-crash"],
    ["scient", null],
  ])("drops %s's code %s", (provider, code: unknown) => {
    expect(analyticsFailureCode(provider, code)).toBeUndefined();
  });
});

describe("analyticsFailureClass", () => {
  it("reports a Scient Agent usage-limit code as a usage limit, and nothing else changes", () => {
    expect(analyticsFailureClass("scient", "provider_error", "usage-limit")).toBe("usage_limit");
    expect(analyticsFailureClass("omp", "provider_error", "usage-limit")).toBe("usage_limit");
    expect(analyticsFailureClass("scient", "provider_error", "auth-failed")).toBe("provider_error");
    expect(analyticsFailureClass("scient", "provider_error", undefined)).toBe("provider_error");
    expect(analyticsFailureClass("scient", "aborted", "usage-limit")).toBe("aborted");
    // Claude's failed compaction under a rate limit keeps its pair: queued work waits on it.
    expect(analyticsFailureClass("claudeAgent", "usage_limit", "compaction_failed")).toBe(
      "usage_limit",
    );
    expect(analyticsFailureClass("codex", "provider_error", "usage-limit")).toBe("provider_error");
  });
});
