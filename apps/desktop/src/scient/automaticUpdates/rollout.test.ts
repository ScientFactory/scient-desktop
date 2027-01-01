// SCIENT-OWNED: tests for per-platform progressive rollout and kill-switch gating.
import { describe, expect, it } from "vite-plus/test";

import {
  computeRolloutBucket,
  evaluateBackgroundIdleRollout,
  resolveRolloutPlatformKey,
} from "./rollout.ts";

describe("automaticUpdates rollout gate", () => {
  it("resolves platform keys accurately across macOS, Windows, and Linux", () => {
    expect(resolveRolloutPlatformKey("darwin", "arm64")).toBe("mac-arm64");
    expect(resolveRolloutPlatformKey("darwin", "x64")).toBe("mac-x64");
    expect(resolveRolloutPlatformKey("win32", "x64")).toBe("win-x64");
    expect(resolveRolloutPlatformKey("win32", "arm64")).toBe("win-arm64");
    expect(resolveRolloutPlatformKey("linux", "x64")).toBe("linux-x64");
    expect(resolveRolloutPlatformKey("linux", "arm64")).toBe("linux-arm64");
  });

  it("assigns deterministic installation buckets in [0, 99]", () => {
    const b1 = computeRolloutBucket("install-abc-123");
    const b2 = computeRolloutBucket("install-abc-123");
    expect(b1).toBe(b2);
    expect(b1).toBeGreaterThanOrEqual(0);
    expect(b1).toBeLessThan(100);
  });

  it("defaults OFF across all platforms until explicitly opted in for qualified platforms", () => {
    for (const [platform, arch] of [
      ["darwin", "arm64"],
      ["darwin", "x64"],
      ["win32", "x64"],
      ["win32", "arm64"],
      ["linux", "x64"],
    ] as const) {
      expect(
        evaluateBackgroundIdleRollout({
          platform,
          arch,
          bucket: 0,
          preparedForRestart: true,
        }),
      ).toMatchObject({ allowed: false, reason: "platform-disabled" });
    }
  });

  it("requires preparedForRestart even when a platform is explicitly enabled", () => {
    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 10,
        preparedForRestart: false,
        env: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64" },
      }),
    ).toMatchObject({ allowed: false, reason: "unprepared-fast-activation" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 10,
        preparedForRestart: true,
        env: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64" },
      }),
    ).toMatchObject({ allowed: true, platformKey: "mac-arm64" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "win32",
        arch: "x64",
        bucket: 50,
        preparedForRestart: true,
        env: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "win-x64" },
      }),
    ).toMatchObject({ allowed: true, platformKey: "win-x64" });
  });

  it("enforces progressive percentage rollouts and immediate 0% / platform kill-switches", () => {
    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 24,
        preparedForRestart: true,
        env: {
          SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64",
          SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "25",
        },
      }),
    ).toMatchObject({ allowed: true });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 25,
        preparedForRestart: true,
        env: {
          SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64",
          SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "25",
        },
      }),
    ).toMatchObject({ allowed: false, reason: "outside-rollout-bucket" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "win32",
        arch: "x64",
        bucket: 0,
        preparedForRestart: true,
        env: {
          SCIENT_BACKGROUND_UPDATE_PLATFORMS: "win-x64",
          SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "0",
        },
      }),
    ).toMatchObject({ allowed: false, reason: "kill-switch" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 0,
        preparedForRestart: true,
        env: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "none" },
      }),
    ).toMatchObject({ allowed: false, reason: "kill-switch" });
  });
});
