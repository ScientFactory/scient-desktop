import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import {
  isUpdateReadyCardEligible,
  shouldRevealUpdateReadyCardOnReturn,
  UPDATE_READY_CARD_AWAY_THRESHOLD_MS,
  UPDATE_READY_CARD_DISMISS_DURATION_MS,
  UPDATE_READY_CARD_READY_AGE_THRESHOLD_MS,
} from "./updateReadyCard.logic";

function downloadedState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "0.6.24",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.6.25",
    downloadedVersion: "0.6.25",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: "2026-12-30T10:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: true,
    ...overrides,
  };
}

describe("updateReadyCard.logic", () => {
  const baseNow = Date.UTC(2026, 11, 30, 12, 0, 0);

  it("reveals on foreground return after >= 1 hour away when idle", () => {
    const state = downloadedState({ readySince: baseNow - 5 * 60_000 });
    expect(
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
        awayMs: UPDATE_READY_CARD_AWAY_THRESHOLD_MS - 1,
        readySince: state.readySince ?? null,
        activeWorkBlocking: false,
      }),
    ).toBe(false);

    expect(
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
        awayMs: UPDATE_READY_CARD_AWAY_THRESHOLD_MS,
        readySince: state.readySince ?? null,
        activeWorkBlocking: false,
      }),
    ).toBe(true);
  });

  it("reveals on next foreground return once update has been ready >= 24 hours", () => {
    const state = downloadedState({
      readySince: baseNow - UPDATE_READY_CARD_READY_AGE_THRESHOLD_MS,
    });
    // Without returning from away (awayMs === 0), does not interrupt active session.
    expect(
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
        awayMs: 0,
        readySince: state.readySince ?? null,
        activeWorkBlocking: false,
      }),
    ).toBe(false);

    // On the next foreground return (even brief away), surfaces cleanly.
    expect(
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
        awayMs: 5_000,
        readySince: state.readySince ?? null,
        activeWorkBlocking: false,
      }),
    ).toBe(true);
  });

  it("never interrupts active agents, Compute, or active work", () => {
    const state = downloadedState({
      readySince: baseNow - UPDATE_READY_CARD_READY_AGE_THRESHOLD_MS,
    });
    expect(
      shouldRevealUpdateReadyCardOnReturn({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
        awayMs: 2 * UPDATE_READY_CARD_AWAY_THRESHOLD_MS,
        readySince: state.readySince ?? null,
        activeWorkBlocking: true,
      }),
    ).toBe(false);
  });

  it("honors 24-hour shared dismissal across windows and restarts", () => {
    const dismissedUntil = baseNow + UPDATE_READY_CARD_DISMISS_DURATION_MS;
    const state = downloadedState({ readyCardDismissedUntil: dismissedUntil });
    expect(
      isUpdateReadyCardEligible({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: dismissedUntil - 1,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state,
        managedDenial: undefined,
        dismissedUntil: null,
        now: dismissedUntil,
      }),
    ).toBe(true);
  });

  it("preserves policy denial, channel block, error/retry, track mismatch, and not-applied guards", () => {
    expect(
      isUpdateReadyCardEligible({
        state: downloadedState(),
        managedDenial: "Updates are managed by your organization.",
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ errorContext: "install" }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ channelBlockedByPolicy: true }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ trackMismatch: { buildChannel: "beta" } }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ notAppliedVersion: "0.6.25" }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ status: "preparing" }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyCardEligible({
        state: downloadedState({ status: "manual" }),
        managedDenial: undefined,
        dismissedUntil: null,
        now: baseNow,
      }),
    ).toBe(false);
  });
});
