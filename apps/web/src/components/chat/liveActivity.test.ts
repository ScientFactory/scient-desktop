import { describe, expect, it } from "vite-plus/test";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { currentLiveActivityRowId } from "./liveActivity";

const row = (value: Record<string, unknown>) => value as unknown as MessagesTimelineRow;

describe("currentLiveActivityRowId", () => {
  it("picks the latest live activity row, so only it sweeps", () => {
    const rows = [
      row({ kind: "working", id: "working-indicator-row" }),
      row({ kind: "work-live", id: "earlier-group", active: true }),
      row({ kind: "message", id: "note" }),
      row({ kind: "work-live", id: "current-group", active: true }),
    ];
    expect(currentLiveActivityRowId(rows)).toBe("current-group");
  });

  it("counts Thinking, active compaction and running setup, and nothing settled", () => {
    expect(currentLiveActivityRowId([row({ kind: "thinking", id: "thinking" })])).toBe("thinking");
    expect(
      currentLiveActivityRowId([
        row({ kind: "context-compaction", id: "compaction", active: true }),
      ]),
    ).toBe("compaction");
    expect(
      currentLiveActivityRowId([
        row({
          kind: "worktree-setup",
          id: "setup",
          snapshot: { phase: "running", stages: [{ id: "fetch", status: "running" }] },
        }),
      ]),
    ).toBe("setup");
    expect(
      currentLiveActivityRowId([
        row({ kind: "work-live", id: "settled", active: false }),
        row({ kind: "context-compaction", id: "done", active: false }),
        row({ kind: "worktree-setup", id: "finished", snapshot: { phase: "done", stages: [] } }),
        row({ kind: "working", id: "working-indicator-row" }),
      ]),
    ).toBeNull();
  });
});

describe("currentLiveActivityRowId while compacting or preparing a worktree", () => {
  const working = row({ kind: "working", id: "working-indicator-row" });
  const thinking = row({ kind: "thinking", id: "live-activity-row" });
  it("gives the activity to the header while the Thinking row stands empty", () => {
    expect(currentLiveActivityRowId([working, thinking], true)).toBe("working-indicator-row");
    expect(currentLiveActivityRowId([working, thinking], false)).toBe("live-activity-row");
  });
  it("gives it to the header while a compaction owns the working row", () => {
    const compacting = row({
      kind: "working",
      id: "working-indicator-row",
      compacting: "Compacting after being idle…",
    });
    expect(currentLiveActivityRowId([compacting])).toBe("working-indicator-row");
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
