import { afterEach, describe, expect, it } from "vite-plus/test";

import { isForkLandingReady, settleForkLanding, settledListThreadKey } from "./forkLanding";

const fork = "env:fork";

afterEach(() => {
  settleForkLanding(fork);
});

describe("isForkLandingReady", () => {
  const loaded = {
    threadKey: fork,
    threadExists: true,
    threadDeleted: false,
    detailLoaded: true,
    displayedThreadKey: fork,
    timelineEmpty: false,
    positionedThreadKey: fork,
  };

  it("waits for the fork's own rows to be loaded and positioned", () => {
    expect(isForkLandingReady(loaded)).toBe(true);
    expect(isForkLandingReady({ ...loaded, threadExists: false })).toBe(false);
    expect(isForkLandingReady({ ...loaded, detailLoaded: false })).toBe(false);
    expect(isForkLandingReady({ ...loaded, positionedThreadKey: null })).toBe(false);
    // The list positioned the origin's rows, not the fork's.
    expect(isForkLandingReady({ ...loaded, positionedThreadKey: "env:origin" })).toBe(false);
    // Another thread's rows are on screen.
    expect(
      isForkLandingReady({
        ...loaded,
        displayedThreadKey: "env:origin",
        positionedThreadKey: "env:origin",
      }),
    ).toBe(false);
  });

  it("shows an empty fork once its detail is known, and a deleted fork at once", () => {
    expect(isForkLandingReady({ ...loaded, timelineEmpty: true, positionedThreadKey: null })).toBe(
      true,
    );
    expect(isForkLandingReady({ ...loaded, timelineEmpty: true, detailLoaded: false })).toBe(false);
    expect(
      isForkLandingReady({
        ...loaded,
        threadDeleted: true,
        threadExists: false,
        detailLoaded: false,
        positionedThreadKey: null,
      }),
    ).toBe(true);
  });

  it("counts a list as settled only once its rows held still", () => {
    const list = { listThreadKey: fork, listLoaded: true, restoring: false };
    expect(settledListThreadKey({ ...list, abandonedThreadKey: null })).toBe(fork);
    expect(settledListThreadKey({ ...list, restoring: true, abandonedThreadKey: null })).toBe(null);
    expect(settledListThreadKey({ ...list, listLoaded: false, abandonedThreadKey: null })).toBe(
      null,
    );
    // A restore that ran out of frames leaves the landing to its expiry.
    expect(settledListThreadKey({ ...list, abandonedThreadKey: fork })).toBe(null);
    expect(settledListThreadKey({ ...list, abandonedThreadKey: "env:origin" })).toBe(fork);
  });
});
