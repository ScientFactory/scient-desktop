import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { waitForProjectionValue } from "./projectProjection";

function projectionSource<T>(initial: T) {
  const value = initial;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(() => unsubscribe);

  return {
    read: vi.fn(() => value),
    subscribe,
    unsubscribe,
  };
}

describe("projection readiness", () => {
  afterEach(() => vi.useRealTimers());

  it("re-reads after subscribing so a boundary update cannot be missed", async () => {
    const project = { id: "project-ready" };
    let reads = 0;
    const unsubscribe = vi.fn();

    await expect(
      waitForProjectionValue(
        {
          read: () => (++reads === 1 ? null : project),
          subscribe: () => unsubscribe,
        },
        (value) => value !== null,
        5_000,
      ),
    ).resolves.toBe(true);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("times out and releases its subscription instead of opening an invalid draft", async () => {
    vi.useFakeTimers();
    const source = projectionSource<{ id: string } | null>(null);
    const ready = waitForProjectionValue(source, (value) => value !== null, 250);

    await vi.advanceTimersByTimeAsync(250);

    await expect(ready).resolves.toBe(false);
    expect(source.unsubscribe).toHaveBeenCalledOnce();
  });
});
