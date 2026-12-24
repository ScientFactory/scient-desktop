import { describe, expect, it } from "vite-plus/test";

import { openRouterSpendingLimit } from "./OpenRouterSpendingLimit.ts";

describe("openRouterSpendingLimit", () => {
  it.each([
    ["another provider", "anthropic", "403 Limit. $1.47 of $1.00 used; does not reset."],
    ["another refusal", "openrouter", "403 Request blocked: prompt injection patterns detected"],
    ["too few credits", "openrouter", "402 Insufficient credits. Add more to continue."],
  ])("leaves %s alone", (_case, provider, detail) => {
    expect(openRouterSpendingLimit(provider, detail)).toBeUndefined();
  });

  it("still names the limit when it cannot read the reset date", () => {
    const limit = openRouterSpendingLimit(
      "openrouter",
      "403 Workspace daily budget of $1,000.00 exceeded. $1,000.40 of $1,000.00 used; resets soon.",
    );
    expect(limit).toEqual({
      message: "OpenRouter spending limit reached ($1,000.40 of $1,000.00 used).",
    });
  });
});
