import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import { resolveStartupRecoveryOffer } from "./DesktopStartupRecovery.ts";

const updateState = (patch: Partial<DesktopUpdateState>): DesktopUpdateState => ({
  ...createInitialDesktopUpdateState(
    "0.1.3",
    { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
    "latest",
  ),
  enabled: true,
  ...patch,
});

describe("resolveStartupRecoveryOffer while an update installs", () => {
  it("shows the install under way instead of offering Update again", () => {
    expect(
      resolveStartupRecoveryOffer(
        updateState({ status: "preparing", downloadedVersion: "0.1.4" }),
        "0.1.2",
      ),
    ).toEqual({ _tag: "Installing", version: "0.1.4" });
  });

  it("offers Update again once a failed install has returned the download", () => {
    expect(
      resolveStartupRecoveryOffer(
        updateState({ status: "error", errorContext: "install", downloadedVersion: "0.1.4" }),
        "0.1.2",
      ),
    ).toEqual({ _tag: "Update", version: "0.1.4" });
  });
});
