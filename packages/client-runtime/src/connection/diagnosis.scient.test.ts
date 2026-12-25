import { describe, expect, it } from "@effect/vitest";

import { presentConnectionDiagnosis } from "./diagnosis.ts";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
  type SupervisorConnectionState,
} from "./model.ts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const diagnose = (state: SupervisorConnectionState, via: "relay" | "direct" = "relay") =>
  presentConnectionDiagnosis({ hostLabel: "Mac mini", state, via });

describe("presentConnectionDiagnosis (Scient)", () => {
  it("asks for approval on the host instead of reporting it unreachable", () => {
    const diagnosis = diagnose(
      backoff(
        new ConnectionTransientError({
          reason: "approval-pending",
          detail: "Approve this device on Mac mini. It shows code K7QM-2XFD.",
          verificationCode: "K7QM-2XFD",
          hop: "server",
          via: "relay",
          failureCause: "approval_pending",
        }),
      ),
    );
    expect(diagnosis?.headline).toBe("Mac mini is waiting for someone to approve this device");
    expect(diagnosis?.steps.join(" ")).toContain("scient auth connect-device approve K7QM-2XFD");
  });

  it("points at the organization's network when one of its addresses does not answer", () => {
    const unreachable = backoff(
      new ConnectionTransientError({
        reason: "network",
        detail: "Could not reach the environment.",
        hop: "server",
        via: "direct",
      }),
    );
    const diagnose = (organizationNetwork: boolean) =>
      presentConnectionDiagnosis({
        hostLabel: "Lab workstation",
        state: unreachable,
        via: "direct",
        organizationNetwork,
      });

    expect(diagnose(true)?.steps[0]).toBe(
      "Connect this device to your organization's network or VPN, then retry.",
    );
    expect(diagnose(true)?.steps.slice(1)).toEqual(diagnose(false)?.steps);
  });

  it("keeps that advice for failures the network explains", () => {
    const diagnosis = presentConnectionDiagnosis({
      hostLabel: "Lab workstation",
      state: backoff(
        new ConnectionBlockedError({
          reason: "authentication",
          detail: "The session was revoked.",
          hop: "server",
          via: "direct",
        }),
      ),
      via: "direct",
      organizationNetwork: true,
    });

    expect(diagnosis?.steps.join(" ")).not.toContain("VPN");
  });
});
