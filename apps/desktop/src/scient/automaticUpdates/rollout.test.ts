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

  it("gates Linux off by default and requires preparedForRestart on macOS/Windows", () => {
    expect(
      evaluateBackgroundIdleRollout({
        platform: "linux",
        arch: "x64",
        bucket: 0,
        preparedForRestart: true,
      }),
    ).toMatchObject({ allowed: false, reason: "platform-disabled" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 10,
        preparedForRestart: false,
      }),
    ).toMatchObject({ allowed: false, reason: "unprepared-fast-activation" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 10,
        preparedForRestart: true,
      }),
    ).toMatchObject({ allowed: true, platformKey: "mac-arm64" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "win32",
        arch: "x64",
        bucket: 50,
        preparedForRestart: true,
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
        env: { SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "25" },
      }),
    ).toMatchObject({ allowed: true });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "darwin",
        arch: "arm64",
        bucket: 25,
        preparedForRestart: true,
        env: { SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "25" },
      }),
    ).toMatchObject({ allowed: false, reason: "outside-rollout-bucket" });

    expect(
      evaluateBackgroundIdleRollout({
        platform: "win32",
        arch: "x64",
        bucket: 0,
        preparedForRestart: true,
        env: { SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "0" },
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
