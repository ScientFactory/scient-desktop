import { describe, expect, it } from "vite-plus/test";

import { DESKTOP_MISS_RETRY_MS, DesktopMisses } from "./DesktopMisses.ts";

const clock = () => {
  let now = 0;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe("DesktopMisses", () => {
  it("stops waiting after two misses in a row, only in that thread", () => {
    const time = clock();
    const misses = new DesktopMisses(DESKTOP_MISS_RETRY_MS, time.now);
    misses.missed("delegated");
    // One miss can be a slow page: the next tab still waits.
    expect(misses.shouldWait("delegated")).toBe(true);
    misses.missed("delegated");
    expect(misses.shouldWait("delegated")).toBe(false);
    expect(misses.shouldWait("delegated")).toBe(false);
    expect(misses.shouldWait("person")).toBe(true);
  });

  it("waits again once the desktop takes a tab of the thread", () => {
    const misses = new DesktopMisses(DESKTOP_MISS_RETRY_MS, clock().now);
    misses.missed("thread");
    misses.missed("thread");
    misses.attached("thread");
    expect(misses.shouldWait("thread")).toBe(true);
    misses.missed("thread");
    expect(misses.shouldWait("thread")).toBe(true);
  });

  it("lets one tab look again after the retry time, and skips at once if it misses too", () => {
    const time = clock();
    const misses = new DesktopMisses(DESKTOP_MISS_RETRY_MS, time.now);
    misses.missed("thread");
    misses.missed("thread");
    time.advance(DESKTOP_MISS_RETRY_MS - 1);
    expect(misses.shouldWait("thread")).toBe(false);
    time.advance(1);
    expect(misses.shouldWait("thread")).toBe(true);
    misses.missed("thread");
    expect(misses.shouldWait("thread")).toBe(false);
  });
});
