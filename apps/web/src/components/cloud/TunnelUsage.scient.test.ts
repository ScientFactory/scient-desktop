import { reportedManagedTunnelCap } from "@t3tools/contracts/scient-managed-tunnel-cap";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { tunnelUpgradeCopy } from "./TunnelUsage";

const advice = (defaultMaxTunnels: number, plan: "free" | "pro" | "premier" | null) => {
  const cap = reportedManagedTunnelCap({
    available: true,
    link: plan === null ? null : { email: "a@example.com", plan },
    defaultMaxTunnels,
  });
  return cap.upgrade === null ? null : tunnelUpgradeCopy(cap.upgrade, mSource, cap.raisingPlans);
};

describe("tunnelUpgradeCopy", () => {
  it("names only the plans that raise the relay's configured cap", () => {
    expect(advice(3, null)).toBe(
      "Link T3 Chat Pro for up to 10 tunnels, or Premier for up to 100.",
    );
    expect(advice(3, "free")).toBe(
      "Upgrade to T3 Chat Pro for up to 10 tunnels, or Premier for up to 100.",
    );
    // Pro's 10 tunnels add nothing at a default of 10 or 12.
    expect(advice(10, null)).toBe("Link T3 Chat Premier for up to 100 tunnels.");
    expect(advice(12, "free")).toBe("Upgrade to T3 Chat Premier for up to 100 tunnels.");
    expect(advice(12, "pro")).toBe("Upgrade to T3 Chat Premier for up to 100 tunnels.");
    // No plan raises a default of 100 or more.
    expect(advice(100, null)).toBeNull();
    expect(advice(120, "pro")).toBeNull();
  });
});
