import { describe, expect, it } from "vite-plus/test";

import { libraryMoveRunning } from "./libraryMoveStatus";

describe("libraryMoveRunning", () => {
  it("asks again only while the move waits or runs", () => {
    expect(libraryMoveRunning({ state: "waiting" })).toBe(true);
    expect(libraryMoveRunning({ state: "restoring", progress: null })).toBe(true);
    expect(libraryMoveRunning({ state: "done", lines: [] })).toBe(false);
    expect(libraryMoveRunning(null)).toBe(false);
  });
});
