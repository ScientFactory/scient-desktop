import { describe, expect, it } from "vite-plus/test";

import { createSerialRequestLane } from "./NcbiRequestLane.ts";

describe("createSerialRequestLane", () => {
  it("holds the lane until the active request settles", async () => {
    let now = 0;
    const waits: number[] = [];
    const events: string[] = [];
    let finishFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const run = createSerialRequestLane({
      minimumStartIntervalMs: 350,
      now: () => now,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
    });

    const first = run(async () => {
      events.push("first:start");
      await firstBlocked;
      events.push("first:end");
    });
    const second = run(async () => {
      events.push("second:start");
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["first:start"]);

    finishFirst?.();
    await Promise.all([first, second]);

    expect(events).toEqual(["first:start", "first:end", "second:start"]);
    expect(waits).toEqual([350]);
  });

  it("gives a request abandoned in the queue none of the lane's time", async () => {
    let now = 0;
    const started: number[] = [];
    const run = createSerialRequestLane({
      minimumStartIntervalMs: 350,
      now: () => now,
      wait: async (milliseconds) => {
        now += milliseconds;
      },
    });
    const first = run(async () => {
      started.push(now);
    });
    const abandoned = [1, 2, 3].map(() =>
      run(async () => {
        started.push(now);
      }, AbortSignal.abort()),
    );
    const kept = run(async () => {
      started.push(now);
    });
    await Promise.all([first, kept, ...abandoned.map((job) => job.catch(() => undefined))]);
    await expect(abandoned[0]).rejects.toThrow();
    expect(started).toEqual([0, 350]);

    // Nor does one given up while it waits out the interval.
    const leaving = new AbortController();
    const waiting = createSerialRequestLane({
      minimumStartIntervalMs: 350,
      now: () => now,
      wait: async (milliseconds) => {
        now += milliseconds;
        leaving.abort();
      },
    });
    const from = now;
    await waiting(async () => undefined);
    await expect(waiting(async () => started.push(now), leaving.signal)).rejects.toThrow();
    await waiting(async () => started.push(now - from));
    expect(started).toEqual([0, 350, 350]);
  });

  it("releases the lane when a request fails", async () => {
    const run = createSerialRequestLane({
      minimumStartIntervalMs: 0,
      wait: async () => undefined,
    });

    await expect(
      run(async () => {
        throw new Error("request failed");
      }),
    ).rejects.toThrow("request failed");
    await expect(run(async () => "recovered")).resolves.toBe("recovered");
  });
});
