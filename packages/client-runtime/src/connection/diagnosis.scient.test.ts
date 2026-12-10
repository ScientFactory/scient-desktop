import { EnvironmentAuthInvalidError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { presentConnectionDiagnosis } from "./diagnosis.ts";
import { mapRemoteEnvironmentError } from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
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

  it("tells a host that refused this device's login to sign in again, not to start Scient", () => {
    const failure = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId: "trace-1",
      }),
    );
    const steps = diagnose(backoff(failure), "direct")?.steps.join(" ");
    expect(steps).not.toContain("Make sure Scient is running");
    expect(steps).toMatch(/pair|sign in/i);
  });
});
