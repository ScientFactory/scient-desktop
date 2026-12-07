import { describe, expect, it } from "vite-plus/test";

import { applyUsageLimitsUpdate } from "./usageLimits.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const weekly = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 20,
  windowDurationMins: 10_080,
} as const;

describe("applyUsageLimitsUpdate (Scient)", () => {
  it("keeps a status-tracked window until its status changes", () => {
    const statusTracked = {
      checkedAt,
      unknownProviderIds: ["openai-codex"],
      windows: [
        {
          ...weekly,
          accountId: "anthropic:acct-1",
          status: "warning" as const,
          gating: true,
          fetchedAt: checkedAt,
        },
      ],
    };
    expect(
      applyUsageLimitsUpdate({
        previous: statusTracked,
        checkedAt,
        update: { windows: [{ ...statusTracked.windows[0]! }] },
      }),
    ).toBe(statusTracked);
    const updatedStatus = applyUsageLimitsUpdate({
      previous: statusTracked,
      checkedAt,
      update: { windows: [{ ...statusTracked.windows[0]!, status: "exhausted" }] },
    });
    expect(updatedStatus?.windows[0]?.status).toBe("exhausted");
    expect(updatedStatus?.unknownProviderIds).toEqual(["openai-codex"]);
  });
});
