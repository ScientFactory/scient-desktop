import { describe, expect, it } from "@effect/vitest";

import type { RelayT3ChatPlan } from "../relay.ts";
import { managedTunnelCap, reportedManagedTunnelCap } from "./managedTunnelCap.ts";

type Row = readonly [
  defaultLimit: number,
  plan: RelayT3ChatPlan | null,
  limit: number,
  upgrade: "link" | "pro" | "premier" | null,
  raisingPlans: ReadonlyArray<"pro" | "premier">,
];

// Pro allows 10 tunnels and Premier 100. The relay's default is configured, so a plan at or
// under it adds nothing and is never suggested.
const ROWS: ReadonlyArray<Row> = [
  [3, null, 3, "link", ["pro", "premier"]],
  [3, "free", 3, "pro", ["pro", "premier"]],
  [3, "pro", 10, "premier", ["premier"]],
  [3, "premier", 100, null, []],
  [10, null, 10, "link", ["premier"]],
  [10, "free", 10, "premier", ["premier"]],
  [10, "pro", 10, "premier", ["premier"]],
  [10, "premier", 100, null, []],
  [12, null, 12, "link", ["premier"]],
  [12, "free", 12, "premier", ["premier"]],
  [12, "pro", 12, "premier", ["premier"]],
  [12, "premier", 100, null, []],
  [100, null, 100, null, []],
  [100, "free", 100, null, []],
  [100, "pro", 100, null, []],
  [100, "premier", 100, null, []],
  [120, null, 120, null, []],
  [120, "free", 120, null, []],
  [120, "pro", 120, null, []],
  [120, "premier", 120, null, []],
];

describe("managedTunnelCap", () => {
  it.each(ROWS)(
    "default %i, plan %s: cap %i, suggests %s",
    (defaultLimit, plan, limit, upgrade, raisingPlans) => {
      expect(
        managedTunnelCap({ override: null, defaultLimit, t3ChatAvailable: true, plan }),
      ).toEqual({ limit, upgrade, raisingPlans });
    },
  );

  it("takes an override as the exact cap, above or below the default, and suggests nothing", () => {
    for (const plan of [null, "free", "pro", "premier"] as const) {
      for (const override of [0, 2, 5, 150]) {
        expect(
          managedTunnelCap({ override, defaultLimit: 12, t3ChatAvailable: true, plan }),
        ).toEqual({ limit: override, upgrade: null, raisingPlans: [] });
      }
    }
  });

  it("keeps the default and suggests nothing when the relay doesn't offer T3 Chat", () => {
    for (const defaultLimit of [3, 10, 12, 100, 120]) {
      for (const plan of [null, "free", "pro", "premier"] as const) {
        expect(
          managedTunnelCap({ override: null, defaultLimit, t3ChatAvailable: false, plan }),
        ).toEqual({ limit: defaultLimit, upgrade: null, raisingPlans: [] });
      }
    }
  });
});

describe("reportedManagedTunnelCap", () => {
  it("reads the relay's configured default, override and linked plan", () => {
    expect(
      reportedManagedTunnelCap({
        available: true,
        link: { email: "a@example.com", plan: "pro" },
        defaultMaxTunnels: 12,
      }),
    ).toEqual({ limit: 12, upgrade: "premier", raisingPlans: ["premier"] });
    expect(
      reportedManagedTunnelCap({
        available: true,
        link: { email: "a@example.com", plan: "premier" },
        defaultMaxTunnels: 120,
      }),
    ).toEqual({ limit: 120, upgrade: null, raisingPlans: [] });
    expect(
      reportedManagedTunnelCap({
        available: true,
        link: { email: "a@example.com", plan: "premier" },
        maxTunnelsOverride: 5,
        defaultMaxTunnels: 10,
      }),
    ).toEqual({ limit: 5, upgrade: null, raisingPlans: [] });
    expect(
      reportedManagedTunnelCap({ available: false, link: null, defaultMaxTunnels: 10 }),
    ).toEqual({ limit: 10, upgrade: null, raisingPlans: [] });
  });

  it("falls back to the contract's default for a relay that reports none", () => {
    expect(reportedManagedTunnelCap({ available: true, link: null })).toEqual({
      limit: 3,
      upgrade: "link",
      raisingPlans: ["pro", "premier"],
    });
  });
});
