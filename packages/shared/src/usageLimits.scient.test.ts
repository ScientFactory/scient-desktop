import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageLimits,
  UsageLimitSourceAccount,
} from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  exhaustedUsageWindow,
  providersReadingAccounts,
  resolveNewThreadModelSelection,
  usageEvaluationDeadlines,
} from "./usageLimits.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:59:00.000Z";
const antigravity = ProviderDriverKind.make("antigravity");

function quota(id: string, usedPercent: number) {
  return {
    id,
    kind: "session" as const,
    label: id,
    usedPercent,
    windowDurationMins: 300,
    resetsAt: "2026-09-03T14:00:00.000Z",
  };
}

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: antigravity,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const withWindows = (windows: ReturnType<typeof quota>[]) =>
  provider({ usageLimits: { checkedAt, windows } });

describe("Antigravity Gemini quotas", () => {
  const perFamily = withWindows([
    quota("gemini-5h", 20),
    quota("gemini-argon-5h", 10),
    quota("gemini-carbon-5h", 100),
  ]);

  it("a spent Carbon quota holds back only Carbon models", () => {
    expect(exhaustedUsageWindow(perFamily, now, "gemini-4-argon-high")).toBeUndefined();
    expect(exhaustedUsageWindow(perFamily, now, "gemini-3.1-pro")).toBeUndefined();
    expect(exhaustedUsageWindow(perFamily, now, "gemini-4-carbon")?.id).toBe("gemini-carbon-5h");
  });

  it("an older account's one Gemini quota still holds back every Gemini model", () => {
    const aggregate = withWindows([quota("gemini-quota", 100)]);
    expect(exhaustedUsageWindow(aggregate, now, null)?.id).toBe("gemini-quota");
    expect(exhaustedUsageWindow(aggregate, now, "gemini-4-argon-high")?.id).toBe("gemini-quota");
    expect(exhaustedUsageWindow(aggregate, now, "gemini-4-carbon")?.id).toBe("gemini-quota");
  });
});

describe("Scient quota pools", () => {
  it.each([
    ["cursor", "totalPercentUsed", "auto"],
    ["cursor", "totalPercentUsed", "claude-opus-5-5"],
    ["antigravity", "3p-weekly", "claude-opus-5-5"],
    ["claudeAgent", "seven_day_fable", "claude-fable-5-1"],
  ] as const)("a spent %s %s pool holds back %s", (driver, id, model) => {
    const spent = provider({
      driver: ProviderDriverKind.make(driver),
      usageLimits: { checkedAt, windows: [quota(id, 100)] },
    });
    expect(exhaustedUsageWindow(spent, now, model)?.id).toBe(id);
  });
});

describe("providersReadingAccounts", () => {
  const hubAccount = (limits: Partial<ServerProviderUsageLimits>, email?: string) =>
    ({
      id: "agy.json",
      driver: antigravity,
      ...(email ? { email } : {}),
      usageLimits: { checkedAt, windows: [], ...limits },
    }) satisfies UsageLimitSourceAccount;
  const local = (instance: string, limits: Partial<ServerProviderUsageLimits>, email?: string) =>
    provider({
      instanceId: ProviderInstanceId.make(instance),
      auth: { status: "authenticated", ...(email ? { email } : {}) },
      usageLimits: { checkedAt, windows: [], ...limits },
    });

  it("matches a local login to a hub account by its Google credential fingerprint", () => {
    const same = local("agy-local", { credentialFingerprint: "fp-1" });
    const other = local("agy-other", { credentialFingerprint: "fp-2" });
    expect(
      providersReadingAccounts([same, other], [hubAccount({ credentialFingerprint: "fp-1" })]).map(
        (entry) => entry.instanceId,
      ),
    ).toEqual([same.instanceId]);
  });

  it("leaves out a login whose workspace is ambiguous among the hub's accounts", () => {
    const codex = ProviderDriverKind.make("codex");
    const account = (workspaceId: string, readable: boolean) =>
      ({
        id: `codex-${workspaceId}.json`,
        driver: codex,
        email: "researcher@example.org",
        workspaceId,
        usageLimits: readable
          ? { checkedAt, windows: [] }
          : { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } },
      }) satisfies UsageLimitSourceAccount;
    const login = provider({
      instanceId: ProviderInstanceId.make("codex"),
      driver: codex,
      auth: { status: "authenticated", email: "researcher@example.org" },
    });
    const readable = [account("ws-a", true)];
    expect(providersReadingAccounts([login], readable)).toEqual([login]);
    expect(
      providersReadingAccounts([login], readable, [...readable, account("ws-b", false)]),
    ).toEqual([]);
  });

  it("matches nothing when neither side names the account", () => {
    expect(providersReadingAccounts([local("agy-local", {})], [hubAccount({})])).toEqual([]);
  });
});

describe("usageEvaluationDeadlines", () => {
  const sol = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
  const fable = { instanceId: ProviderInstanceId.make("claude"), model: "claude-fable-5-1" };
  const spent = provider({
    instanceId: sol.instanceId,
    driver: ProviderDriverKind.make("codex"),
    models: [{ slug: sol.model, name: "Sol", isCustom: false, capabilities: null }],
    // Checked after the replacement, so each case below turns on the replacement's expiry.
    usageLimits: { checkedAt: "2026-09-03T11:59:30.000Z", windows: [quota("five_hour", 100)] },
  });
  const replacement = (usageLimits: ServerProviderUsageLimits) =>
    provider({
      instanceId: fable.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      models: [{ slug: fable.model, name: "Fable", isCustom: false, capabilities: null }],
      usageLimits,
    });
  const resolve = (claude: ServerProvider, at: number) =>
    resolveNewThreadModelSelection({
      defaultSelection: sol,
      fallbackSelection: fable,
      providers: [spent, claude],
      now: at,
    }).selection;

  it.each([
    ["an hour after its check", { checkedAt, windows: [quota("five_hour", 40)] }],
    [
      "an hour after its fetch",
      {
        checkedAt,
        windows: [
          { ...quota("five_hour", 40), status: "ok" as const, fetchedAt: "2026-09-03T11:50:00Z" },
        ],
      },
    ],
    [
      "at a window reset",
      { checkedAt, windows: [{ ...quota("five_hour", 40), resetsAt: "2026-09-03T12:10:00Z" }] },
    ],
  ])("the replacement's reading expires %s", (_name, usageLimits) => {
    const claude = replacement(usageLimits);
    const next = Math.min(
      ...[spent, claude].flatMap(usageEvaluationDeadlines).filter((deadline) => deadline > now),
    );
    expect(resolve(claude, now)).toEqual(fable);
    expect(resolve(claude, next - 1)).toEqual(fable);
    // An unconfirmed replacement no longer stands in for the spent default.
    expect(resolve(claude, next)).toEqual(sol);
  });
});

describe("which plan windows hold back a model route", () => {
  const route = (driver: string, windows: ReadonlyArray<ReturnType<typeof quota>>) =>
    provider({
      driver: ProviderDriverKind.make(driver),
      usageLimits: {
        checkedAt,
        windows: windows.map((window) => ({ ...window, fetchedAt: checkedAt })),
      },
    });

  it("spends Codex credits only past a seat plan's own windows", () => {
    const credits = quota("individual", 100);
    expect(exhaustedUsageWindow(route("codex", [credits]), now, "gpt-5.5")?.id).toBe("individual");
    expect(
      exhaustedUsageWindow(route("codex", [quota("primary", 20), credits]), now, "gpt-5.5"),
    ).toBeUndefined();
    expect(
      exhaustedUsageWindow(route("codex", [quota("secondary", 20), credits]), now, "gpt-5.5"),
    ).toBeUndefined();
    expect(
      exhaustedUsageWindow(route("codex", [quota("primary", 100), credits]), now, "gpt-5.5")?.id,
    ).toBe("primary");
  });

  it("spends Claude's monthly cap only past its rolling allowances", () => {
    const spend = quota("monthly_spend", 100);
    const model = "claude-opus-5-5";
    expect(exhaustedUsageWindow(route("claudeAgent", [spend]), now, model)?.id).toBe(
      "monthly_spend",
    );
    expect(
      exhaustedUsageWindow(route("claudeAgent", [quota("five_hour", 20), spend]), now, model),
    ).toBeUndefined();
  });

  it("never holds a route back on a window marked as not gating", () => {
    const shown = { ...quota("individual", 100), gating: false };
    expect(exhaustedUsageWindow(route("codex", [shown]), now, "gpt-5.5")).toBeUndefined();
  });
});
