import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { SessionControl } from "./SessionControl.ts";

describe("SessionControl (Scient)", () => {
  // regression: df7bb1656dc an expired browser request answers without queueing.
  it("rejects an expired action without waiting behind tracked navigation", async () => {
    const control = new SessionControl("agent");
    const committed = Promise.withResolvers<void>();
    const events: string[] = [];
    control.track(committed.promise);
    const queued = control.system(async () => events.push("queued"));
    // Deadlines are performance.now() readings; zero has passed whatever the clock says.
    await expect(
      control.agent("agent", async () => events.push("expired"), 0),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    committed.resolve();
    await queued;
    expect(events).toEqual(["queued"]);
  });

  it("answers a queued action at its deadline, and never runs it after", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    onTestFinished(() => void vi.useRealTimers());
    const wake = vi.fn();
    const control = new SessionControl("agent", undefined, (run) => {
      wake();
      return run();
    });
    const ahead = Promise.withResolvers<string>();
    const events: string[] = [];
    const running = control.agent("agent", () => ahead.promise, 60_000);
    control
      .agent("agent", async () => events.push("ran"), 1_000)
      .catch((error: Error) => events.push(error.name));
    await vi.advanceTimersByTimeAsync(999);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(["TimeoutError"]);

    // One that has started keeps to its own limit.
    await vi.advanceTimersByTimeAsync(60_000);
    ahead.resolve("finished");
    expect(await running).toBe("finished");
    await control.agent("agent", async () => events.push("next"), 120_000);
    expect(events).toEqual(["TimeoutError", "next"]);
    expect(wake).toHaveBeenCalledTimes(2); // The expired entry never wakes the page.
  });
});
