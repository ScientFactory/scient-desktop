import { describe, expect, it } from "@effect/vitest";
import { ompMessageUsage, ompStatsUsage } from "./OmpDesktopPresentation.ts";

describe("OMP desktop observations", () => {
  it("keeps cache tokens in context occupancy and rejects invalid counters", () => {
    expect(
      ompMessageUsage({ input: 10, cacheRead: 20, cacheWrite: 30, output: 5 }, 200),
    ).toMatchObject({ usedTokens: 65, inputTokens: 60, cachedInputTokens: 20, maxTokens: 200 });
    expect(ompMessageUsage({ input: -1, totalTokens: 20 })).toBeUndefined();
    expect(ompMessageUsage({ unrelated: 1 })).toBeUndefined();
    expect(ompStatsUsage({ cost: NaN })).toBeUndefined();
    expect(ompStatsUsage({}, { usedTokens: 20 })).toBeUndefined();
  });

  it("replaces authoritative cost without counting cache refresh usage twice", () => {
    expect(
      ompStatsUsage(
        {
          sessionId: "session",
          userMessages: 1,
          assistantMessages: 1,
          toolCalls: 0,
          toolResults: 0,
          totalMessages: 2,
          tokens: { input: 10, output: 5, cacheRead: 20, cacheWrite: 30, total: 65 },
          premiumRequests: 0,
          cost: 1.5,
        },
        { usedTokens: 60, maxTokens: 200, cost: { amount: 1, currency: "USD" } },
      ),
    ).toMatchObject({ usedTokens: 60, maxTokens: 200, cost: { amount: 1.5, currency: "USD" } });
  });
});
