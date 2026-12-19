import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { retryWhileServerBusy, serverBusy } from "./retryWhileServerBusy";

const busy = () => serverBusy(new Error("Upload rejected (503)"));

describe("retryWhileServerBusy", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends again after a busy refusal, after growing delays spread at random", async () => {
    let sends = 0;
    const waits: Array<number> = [];
    const result = await retryWhileServerBusy(
      async () => {
        sends += 1;
        if (sends < 3) throw busy();
        return "stored";
      },
      new AbortController().signal,
      {
        wait: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.2,
      },
    );
    expect(result).toBe("stored");
    expect(sends).toBe(3);
    expect(waits).toEqual([250 * 0.7, 1_000 * 0.7]);
  });

  it("fails with the last refusal after five resends", async () => {
    let sends = 0;
    const refusals: Array<Error> = [];
    const sending = retryWhileServerBusy(
      async () => {
        sends += 1;
        const refusal = busy();
        refusals.push(refusal);
        throw refusal;
      },
      new AbortController().signal,
      { wait: async () => {}, random: () => 1 },
    );
    const failure = await sending.then(
      () => null,
      (error: unknown) => error,
    );
    expect(sends).toBe(6);
    expect(failure).toBe(refusals[5]);
  });

  it("fails at once on any other refusal", async () => {
    let sends = 0;
    const refusal = new Error("Upload rejected (507)");
    const sending = retryWhileServerBusy(
      async () => {
        sends += 1;
        throw refusal;
      },
      new AbortController().signal,
      { wait: async () => {}, random: () => 0 },
    );
    await expect(sending).rejects.toBe(refusal);
    expect(sends).toBe(1);
  });

  it("waits out its delay before it sends again", async () => {
    vi.useFakeTimers();
    let sends = 0;
    const sending = retryWhileServerBusy(
      async () => {
        sends += 1;
        if (sends === 1) throw busy();
        return "stored";
      },
      new AbortController().signal,
      { random: () => 0.5 },
    );
    await vi.advanceTimersByTimeAsync(249);
    expect(sends).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(sending).resolves.toBe("stored");
    expect(sends).toBe(2);
  });

  it("stops waiting and sends nothing more once the upload is cancelled", async () => {
    vi.useFakeTimers();
    let sends = 0;
    const controller = new AbortController();
    const sending = retryWhileServerBusy(async () => {
      sends += 1;
      throw busy();
    }, controller.signal);
    const failure = sending.then(
      () => null,
      (error: unknown) => error,
    );
    // Cancelled while it waits to send again.
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await failure).toMatchObject({ message: "Upload cancelled" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sends).toBe(1);
  });
});
