import { expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";

import * as UsageLimitSources from "./UsageLimitSources.ts";

const NOW = Date.parse("2026-11-13T12:00:00.000Z");
const at = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + hours * 3_600_000));
const spent = (id: string, hours: number): ServerProviderUsageWindow => ({
  id,
  kind: "weekly",
  label: id,
  usedPercent: 100,
  resetsAt: at(hours),
});

// Scient keeps Antigravity, whose accounts hold separate Gemini and third-party quotas.
it.each([
  {
    name: "a spent Gemini quota does not hold back Claude on Antigravity",
    windows: [spent("3p-5h", 1), spent("gemini-5h", 24)],
    model: "claude-opus-4-6-thinking",
    expected: at(1),
  },
  {
    name: "an alias of unknown family is held back by every Antigravity quota",
    windows: [spent("gemini-5h", 24)],
    model: "fast",
    expected: at(24),
  },
])("hub pool reset: $name", ({ windows, model, expected }) => {
  const hub: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy",
    label: "hub",
    checkedAt: at(0),
    accounts: [
      {
        id: "account-0",
        driver: ProviderDriverKind.make("antigravity"),
        models: [model],
        usageLimits: { checkedAt: at(0), windows },
      },
    ],
  };
  expect(
    UsageLimitSources.hubPoolResetAt([hub], ProviderDriverKind.make("claudeAgent"), model, NOW),
  ).toBe(expected);
});
