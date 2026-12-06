import { describe, expect, it } from "vite-plus/test";

import { webhookAddress } from "./webhookAddress.ts";

const endpoint = {
  path: "/hooks/abc",
  url: null,
  hasSecret: true,
};

describe("webhookAddress", () => {
  it("is not copyable and says how to reach it when no base URL exists", () => {
    const result = webhookAddress(endpoint, null);
    expect(result.address).toBe("/hooks/abc");
    expect(result.copyable).toBe(false);
    // SCIENT-FORK: Scient's note names reachable routes, not a hosted relay.
    expect(result.note).toContain("Tailscale or your own proxy");
  });
});
