import { describe, expect, it } from "vite-plus/test";

import { resolveScientOnboardingEntry, shouldDismissScientOnboardingOnManualExit } from "./policy";

describe("resolveScientOnboardingEntry", () => {
  const ready = {
    status: "unseen" as const,
    shellBootstrapped: true,
    primaryEnvironmentReady: true,
    operateAccess: "granted" as const,
    hasExistingActivity: false,
    providerReady: false,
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

  it("skips Connect for an existing connection but leaves Continue available after sign-in", () => {
    const connected = { ...ready, providerReady: true };
    expect(resolveScientOnboardingEntry(connected)).toBe("complete-silently");
    expect(resolveScientOnboardingEntry({ ...connected, presentationActive: true })).toBe(
      "present",
    );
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
