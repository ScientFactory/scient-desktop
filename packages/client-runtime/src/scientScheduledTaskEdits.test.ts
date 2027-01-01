import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it } from "vite-plus/test";
import { rebaseScheduledTaskSchedule } from "./scheduledTaskDraftRebase.ts";

import {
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

it("keeps a locally changed schedule together when the remote interval changes", () => {
  const base = { mode: "interval", minutes: "60", time: "09:00", filters: [], savedFilters: [] };
  const draft = { ...base, mode: "fixed", time: "07:30" };
  const session = rebaseScheduledTaskSchedule(
    "mode",
    [["minutes"], ["time"]],
    { base, draft },
    { ...base, minutes: "15" },
  );
  expect(session.draft).toEqual(draft);
});
