import { UsageAccountingSourceId } from "@t3tools/contracts/usageAccountingSourceId";
import {
  UsageDay,
  type UsageAccountingSourceSummary,
  type UsageSummary,
} from "@t3tools/contracts/usage";
import { describe, expect, it, vi } from "vite-plus/test";
import { aggregateAccounting } from "./usageAccountingPresentation";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const metrics = {
  requests: 2,
  totalTokens: 100,
  promptTokens: 80,
  completionTokens: 20,
  reasoningTokens: 5,
  cachedTokens: 30,
  totalCostUsd: 0.1,
  creditsCostUsd: 0.1,
  byokCostUsd: 0,
  upstreamCostUsd: 0.08,
  cacheCostUsd: 0.01,
  dataCostUsd: 0,
  webCostUsd: 0.01,
};

function source(id: string): UsageAccountingSourceSummary {
  return {
    sourceId: UsageAccountingSourceId.make(id),
    kind: "openrouter",
    label: id,
    status: "ok",
    lastSyncedAt: "2026-09-20T12:00:00Z",
    message: null,
    truncated: false,
    totalCreditsUsd: 10,
    totalUsageUsd: 2,
    keys: [
      {
        id: "hash-a",
        name: "Scient",
        disabled: false,
        limitUsd: null,
        limitRemainingUsd: null,
        usageUsd: 0,
        usageDailyUsd: 0,
        usageWeeklyUsd: 0,
        usageMonthlyUsd: 0,
        byokUsageUsd: 0,
        expiresAt: null,
      },
    ],
    rows: [{ day: UsageDay.make("2026-09-20"), keyId: "hash-a", model: "z-ai/glm", metrics }],
  };
}

function summary(accountingSource: UsageAccountingSourceSummary): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-09-20T12:00:00Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-09-20"),
    untilDay: UsageDay.make("2026-09-20"),
    buckets: [],
    sources: [],
    pricing: { status: "unavailable", source: "test", fetchedAt: null, knownModels: 0 },
    accounting: { sources: [accountingSource], pi: [] },
    scanDurationMs: 0,
  };
}

describe("usage accounting aggregation", () => {
  it("deduplicates one OpenRouter account configured on two environments", () => {
    const result = aggregateAccounting([summary(source("first")), summary(source("second"))]);
    expect(result.sources).toHaveLength(1);
    expect(result.totals.totalCostUsd).toBe(0.1);
    expect(result.rows).toHaveLength(1);
  });

  it("prefers the newest equally healthy copy of one OpenRouter account", () => {
    const older = source("older");
    const newer = {
      ...source("newer"),
      lastSyncedAt: "2026-09-20T13:00:00Z",
      rows: [
        {
          ...source("newer").rows[0]!,
          metrics: { ...metrics, totalCostUsd: 0.2 },
        },
      ],
    };
    const result = aggregateAccounting([summary(older), summary(newer)]);

    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.sourceId).toBe(newer.sourceId);
    expect(result.totals.totalCostUsd).toBe(0.2);
  });

  it("reports unknown credit balance as null instead of a false zero", () => {
    const withoutCredits = {
      ...source("first"),
      totalCreditsUsd: null,
      totalUsageUsd: null,
    };
    expect(aggregateAccounting([summary(withoutCredits)]).creditsRemainingUsd).toBeNull();
  });
});
