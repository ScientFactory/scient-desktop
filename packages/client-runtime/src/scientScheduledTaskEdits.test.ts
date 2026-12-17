import type { ScheduledTask } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  draftGroupsWhileSame,
  rebaseScheduledTaskDraft,
  sameDraftValue,
  scheduledTaskChangedSince,
  scheduledTaskEditRevision,
} from "./scientScheduledTaskEdits.ts";

const task = (revision: string | undefined) =>
  ({ id: "task", ...(revision === undefined ? {} : { revision }) }) as unknown as ScheduledTask;

describe("scheduled task edit revisions", () => {
  it("sends the revision the editor opened on, when the server named one", () => {
    expect(scheduledTaskEditRevision(task("aa"))).toEqual({ expectedRevision: "aa" });
    expect(scheduledTaskEditRevision(task(undefined))).toEqual({});
    expect(scheduledTaskEditRevision(null)).toEqual({});
  });

  it("reports the task as it is now only when its settings changed", () => {
    const paused = task("bb");
    expect(scheduledTaskChangedSince(task("aa"), paused)).toBe(paused);
    expect(scheduledTaskChangedSince(task("aa"), task("aa"))).toBeNull();
    // A first run bound a thread; nothing the editor shows changed.
    expect(scheduledTaskChangedSince(task("aa"), task("aa:thread:first"))).toBeNull();
    // Deleted, or from a server without revisions: the save itself decides.
    expect(scheduledTaskChangedSince(task("aa"), null)).toBeNull();
    expect(scheduledTaskChangedSince(task("aa"), task(undefined))).toBeNull();
    expect(scheduledTaskChangedSince(null, paused)).toBeNull();
  });
});

describe("rebasing a draft onto the task as it is now", () => {
  interface Draft {
    readonly title: string;
    readonly enabled: boolean;
    readonly mode: "interval" | "fixed";
    readonly minutes: string;
    readonly time: string;
    readonly days: ReadonlySet<number>;
    readonly threadId: string;
    readonly savedThreadId: string;
  }
  const base: Draft = {
    title: "Digest",
    enabled: true,
    mode: "interval",
    minutes: "60",
    time: "09:00",
    days: new Set([1, 2]),
    threadId: "thread:a",
    savedThreadId: "thread:a",
  };

  it("keeps what the user edited and takes everything else from the latest task", () => {
    const draft = { ...base, title: "Renamed digest" };
    const latest = { ...base, enabled: false, minutes: "30" };
    expect(rebaseScheduledTaskDraft(base, draft, latest, [])).toEqual({
      ...base,
      title: "Renamed digest",
      enabled: false,
      minutes: "30",
    });
  });

  it("keeps or replaces a group as one", () => {
    const groups = [["threadId", "savedThreadId"]] as const;
    const cleared = { ...base, threadId: "" };
    const moved = { ...base, threadId: "thread:b", savedThreadId: "thread:b" };
    expect(rebaseScheduledTaskDraft(base, cleared, moved, groups)).toEqual(cleared);
    expect(rebaseScheduledTaskDraft(base, base, moved, groups)).toEqual(moved);
  });

  it("splits groups only while the field that gives them meaning agrees", () => {
    const groups = [["mode"], ["minutes"], ["time"]] as const;
    const fixed: Draft = { ...base, mode: "fixed" };
    expect(draftGroupsWhileSame<Draft>([base, base, base], "mode", groups)).toBe(groups);
    expect(draftGroupsWhileSame<Draft>([base, fixed], "mode", groups)).toEqual([
      ["mode", "minutes", "time"],
    ]);
    // The user switched to a fixed time while the task's interval changed elsewhere: the user's
    // whole schedule wins, not a mix of the two.
    const draft: Draft = { ...fixed, time: "07:30" };
    const latest: Draft = { ...base, minutes: "15" };
    const rebased = rebaseScheduledTaskDraft(
      base,
      draft,
      latest,
      draftGroupsWhileSame<Draft>([base, draft, latest], "mode", groups),
    );
    expect(rebased).toEqual(draft);
  });

  it("compares sets, arrays and records by content", () => {
    expect(sameDraftValue(new Set([1, 2]), new Set([2, 1]))).toBe(true);
    expect(sameDraftValue(new Set([1, 2]), new Set([1]))).toBe(false);
    expect(sameDraftValue([{ path: "body.action" }], [{ path: "body.action" }])).toBe(true);
    expect(sameDraftValue({ model: "a", options: undefined }, { model: "a" })).toBe(true);
    expect(sameDraftValue({ model: "a" }, { model: "b" })).toBe(false);
    expect(sameDraftValue(null, {})).toBe(false);
    // A set the user rebuilt with the same days is no edit.
    const draft = { ...base, days: new Set([2, 1]) };
    const latest = { ...base, days: new Set([3]) };
    expect(rebaseScheduledTaskDraft(base, draft, latest, []).days).toEqual(new Set([3]));
  });
});
