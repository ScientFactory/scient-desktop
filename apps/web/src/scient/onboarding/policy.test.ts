import { describe, expect, it } from "vite-plus/test";

import {
  resolveResumableScientOnboardingStep,
  resolveScientOnboardingEntry,
  resolveScientOnboardingJourney,
  shouldDismissScientOnboardingOnManualExit,
} from "./policy";

describe("resolveScientOnboardingEntry", () => {
  const ready = {
    status: "unseen" as const,
    shellBootstrapped: true,
    primaryEnvironmentReady: true,
    operateAccess: "granted" as const,
    hasExistingActivity: false,
  };

  it("presents only on an empty, ready, writable environment", () => {
    expect(resolveScientOnboardingEntry(ready)).toBe("present");
    expect(resolveScientOnboardingEntry({ ...ready, shellBootstrapped: false })).toBe("wait");
    expect(resolveScientOnboardingEntry({ ...ready, primaryEnvironmentReady: false })).toBe("wait");
    expect(resolveScientOnboardingEntry({ ...ready, operateAccess: "pending" })).toBe("wait");
    expect(resolveScientOnboardingEntry({ ...ready, operateAccess: "denied" })).toBe("bypass");
  });

  it("never repeats a dismissed or completed flow", () => {
    expect(resolveScientOnboardingEntry({ ...ready, status: "dismissed" })).toBe("bypass");
    expect(resolveScientOnboardingEntry({ ...ready, status: "completed" })).toBe("bypass");
  });

  it("silently handles existing users instead of interrupting them", () => {
    expect(resolveScientOnboardingEntry({ ...ready, hasExistingActivity: true })).toBe(
      "complete-silently",
    );
    expect(
      resolveScientOnboardingEntry({
        ...ready,
        status: "in-progress",
        hasExistingActivity: true,
      }),
    ).toBe("complete-silently");
  });

  it("does not unmount an active import when its first project reaches the shell", () => {
    const importing = {
      ...ready,
      status: "in-progress" as const,
      hasExistingActivity: true,
      presentationActive: true,
    };
    expect(resolveScientOnboardingEntry(importing)).toBe("present");
    expect(resolveScientOnboardingEntry({ ...importing, status: "completed" })).toBe("bypass");
    expect(resolveScientOnboardingEntry({ ...importing, status: "dismissed" })).toBe("bypass");
    // A later app launch still recognizes existing work instead of reopening setup.
    expect(resolveScientOnboardingEntry({ ...importing, presentationActive: false })).toBe(
      "complete-silently",
    );
  });
});

describe("resolveScientOnboardingJourney", () => {
  it("goes directly from Connect to Start, including on manual replay", () => {
    expect(resolveScientOnboardingJourney({ mode: "automatic", providerReady: false })).toEqual([
      "agent",
      "start",
    ]);
    expect(resolveScientOnboardingJourney({ mode: "manual", providerReady: true })).toEqual([
      "agent",
      "start",
    ]);
  });

  it("starts immediately if an AI is already connected", () => {
    expect(resolveScientOnboardingJourney({ mode: "automatic", providerReady: true })).toEqual([
      "start",
    ]);
  });
});

describe("resolveResumableScientOnboardingStep", () => {
  it("resumes valid steps and skips the retired profile question on upgrade", () => {
    expect(
      resolveResumableScientOnboardingStep({ journey: ["agent", "start"], lastStep: "start" }),
    ).toBe("start");
    expect(resolveResumableScientOnboardingStep({ journey: ["start"], lastStep: "agent" })).toBe(
      "start",
    );
    expect(
      resolveResumableScientOnboardingStep({ journey: ["start"], lastStep: "preferences" }),
    ).toBe("start");
    expect(
      resolveResumableScientOnboardingStep({
        journey: ["agent", "start"],
        lastStep: "preferences",
      }),
    ).toBe("agent");
  });
});

describe("shouldDismissScientOnboardingOnManualExit", () => {
  it("prevents a fresh manual exit from immediately reopening automatic onboarding", () => {
    expect(shouldDismissScientOnboardingOnManualExit("unseen")).toBe(true);
    expect(shouldDismissScientOnboardingOnManualExit("in-progress")).toBe(true);
    expect(shouldDismissScientOnboardingOnManualExit("dismissed")).toBe(false);
    expect(shouldDismissScientOnboardingOnManualExit("completed")).toBe(false);
  });
});
