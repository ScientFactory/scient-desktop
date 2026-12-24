import { describe, expect, it } from "vite-plus/test";
import { currentLiveActivityRowId } from "./liveActivity";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

const row = (value: Record<string, unknown>) => value as unknown as MessagesTimelineRow;

describe("currentLiveActivityRowId while compacting or preparing a worktree", () => {
  const working = row({ kind: "working", id: "working-indicator-row" });

  const thinking = row({ kind: "thinking", id: "live-activity-row" });

  it("gives the activity to the header while the Thinking row stands empty", () => {
    expect(currentLiveActivityRowId([working, thinking], true)).toBe("working-indicator-row");
    expect(currentLiveActivityRowId([working, thinking], false)).toBe("live-activity-row");
  });
});

describe("currentLiveActivityRowId for a setup that has just begun", () => {
  it("gives the activity to the header until a setup stage runs", () => {
    const working = row({ kind: "working", id: "working-indicator-row" });
    const pending = row({
      kind: "worktree-setup",
      id: "setup",
      snapshot: { phase: "running", stages: [{ id: "fetch", status: "pending" }] },
    });
    expect(currentLiveActivityRowId([working, pending])).toBe("working-indicator-row");
    const running = row({
      kind: "worktree-setup",
      id: "setup",
      snapshot: { phase: "running", stages: [{ id: "fetch", status: "running" }] },
    });
    expect(currentLiveActivityRowId([working, running])).toBe("setup");
  });
});
