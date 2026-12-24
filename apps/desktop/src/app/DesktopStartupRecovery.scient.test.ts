import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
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
        "incompatible-database",
      ),
    ).toEqual({ _tag: "Installing", version: "0.1.4" });
  });
});
