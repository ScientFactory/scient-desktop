import type { ScientConnectHostStatus } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { describeScientConnectHostWhileSignedOut as describeWhileSignedOut } from "./connectHost";

const describeScientConnectHostWhileSignedOut = (status: ScientConnectHostStatus) =>
  describeWhileSignedOut(status, mSource);

const status = (overrides: Partial<ScientConnectHostStatus>): ScientConnectHostStatus => ({
  managed: true,
  off: false,
  phase: "connected",
  linkedAccountId: "account-1",
  authorizationRequest: 0,
  ...overrides,
});

describe("describeScientConnectHostWhileSignedOut", () => {
  it("says a linked computer is still on Scient Connect after the window's sign-in lapses", () => {
    expect(describeScientConnectHostWhileSignedOut(status({}))).toBe(
      "This computer is still on Scient Connect.",
    );
  });

  it("does not claim the computer is on Scient Connect when it was turned off", () => {
    expect(describeScientConnectHostWhileSignedOut(status({ off: true }))).toBe(
      "Scient Connect is off on this computer.",
    );
  });

  it("asks for a sign-in when setup is waiting for one", () => {
    expect(
      describeScientConnectHostWhileSignedOut(
        status({ phase: "needs-authorization", linkedAccountId: null }),
      ),
    ).toBe("Sign in to make this computer reachable from your other devices and invites.");
  });

  it("gives a policy block's own reason rather than a sign-in prompt", () => {
    expect(
      describeScientConnectHostWhileSignedOut(
        status({
          phase: "blocked",
          linkedAccountId: null,
          block: { reason: "policy", message: "Your administrator turned Scient Connect off." },
        }),
      ),
    ).toBe("Your administrator turned Scient Connect off.");
  });
});
