import { describe, expect, it } from "vite-plus/test";

import { ScientActivityStateMachine } from "./activityTracker.ts";

describe("ScientActivityStateMachine", () => {
  it("measures away duration across blur/focus transitions and ignores focus switches between windows", () => {
    const start = 1_000_000;
    const tracker = new ScientActivityStateMachine(start, true);
    expect(tracker.noteWindowFocus(1, start)).toBeNull();
    expect(tracker.snapshot().inBackground).toBe(false);

    // Focusing window 2 while window 1 is focused does not enter background.
    expect(tracker.noteWindowFocus(2, start + 1_000)).toBeNull();
    tracker.noteWindowBlurOrClose(1, start + 2_000);
    expect(tracker.snapshot().inBackground).toBe(false);

    // Blurring last focused window enters background.
    tracker.noteWindowBlurOrClose(2, start + 3_000);
    expect(tracker.snapshot().inBackground).toBe(true);
    expect(tracker.backgroundInactiveMs(start + 3_000 + 3_600_000)).toBe(3_600_000);

    // Returning to foreground emits exact awayMs.
    const returned = tracker.noteWindowFocus(2, start + 3_000 + 3_600_000);
    expect(returned).toEqual({
      awayMs: 3_600_000,
      returnedAt: start + 3_000 + 3_600_000,
    });
    expect(tracker.snapshot().inBackground).toBe(false);
    expect(tracker.backgroundInactiveMs(start + 3_000 + 3_600_000)).toBe(0);
  });

  it("tracks system suspend/lock as away and resets background inactivity on user interaction", () => {
    const start = 5_000_000;
    const tracker = new ScientActivityStateMachine(start, true);
    tracker.noteWindowFocus(1, start);
    tracker.noteSystemAway(start + 10_000);
    expect(tracker.snapshot().inBackground).toBe(true);
    expect(tracker.isSuspendedOrLocked).toBe(true);

    // Direct background user interaction (e.g. tray click) resets inactivity clock.
    tracker.noteUserActivity(start + 1_000_000, false);
    expect(tracker.backgroundInactiveMs(start + 1_005_000)).toBe(5_000);

    // System resume with focused window reports full return.
    const returned = tracker.noteSystemReturn(true, 1, start + 5_000_000);
    expect(returned?.awayMs).toBe(4_000_000);
    expect(tracker.isSuspendedOrLocked).toBe(false);
  });
});
