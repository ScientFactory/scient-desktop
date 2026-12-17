import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ScheduledTask, ScheduledTaskError, ScheduledTaskUpsertInput } from "../scheduledTask.ts";
import {
  isScheduledTaskChangedElsewhere,
  SCHEDULED_TASK_CHANGED_ELSEWHERE,
  scheduledTaskRevisionAccepts,
  scheduledTaskRevisionOf,
} from "./scheduledTaskRevision.ts";

const decodeTaskError = Schema.decodeSync(ScheduledTaskError);

const task = {
  id: "task",
  title: "Nightly review",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId: "project",
  threadId: null,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("scheduled task revisions", () => {
  it("accepts a save only over the settings it read", () => {
    expect(scheduledTaskRevisionAccepts("aa", "aa")).toBe(true);
    expect(scheduledTaskRevisionAccepts("aa", "bb")).toBe(false);
  });

  it("keeps accepting a save after the first run binds a thread", () => {
    const bound = scheduledTaskRevisionOf("aa", "thread:first");
    expect(scheduledTaskRevisionAccepts("aa", bound)).toBe(true);
    // The settings changed as well.
    expect(scheduledTaskRevisionAccepts("aa", scheduledTaskRevisionOf("bb", "thread:first"))).toBe(
      false,
    );
  });

  it("refuses a save that read a thread since rebound or unbound", () => {
    const read = scheduledTaskRevisionOf("aa", "thread:a");
    expect(scheduledTaskRevisionAccepts(read, read)).toBe(true);
    expect(scheduledTaskRevisionAccepts(read, scheduledTaskRevisionOf("aa", "thread:b"))).toBe(
      false,
    );
    expect(scheduledTaskRevisionAccepts(read, "aa")).toBe(false);
  });

  it("decodes tasks and saves with or without a revision", () => {
    const decodeTask = Schema.decodeUnknownSync(ScheduledTask);
    // Servers that predate revisions send none.
    expect(decodeTask(task).revision).toBeUndefined();
    expect(decodeTask({ ...task, revision: "aa:thread:a" }).revision).toBe("aa:thread:a");
    const decodeInput = Schema.decodeUnknownSync(ScheduledTaskUpsertInput);
    const input = {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      enabled: task.enabled,
      schedule: task.schedule,
      projectId: task.projectId,
      workspaceStrategy: task.workspaceStrategy,
      modelSelection: task.modelSelection,
      runtimeMode: task.runtimeMode,
      interactionMode: task.interactionMode,
    };
    expect(decodeInput(input).expectedRevision).toBeUndefined();
    expect(decodeInput({ ...input, expectedRevision: "aa" }).expectedRevision).toBe("aa");
  });

  it("recognizes a save refused because the task changed elsewhere", () => {
    const changed = new ScheduledTaskError({
      message: "This task changed after you opened it.",
      reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
    });
    expect(isScheduledTaskChangedElsewhere(changed)).toBe(true);
    const decoded = decodeTaskError({
      _tag: "ScheduledTaskError",
      message: "This task changed after you opened it.",
      reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
    });
    expect(isScheduledTaskChangedElsewhere(decoded)).toBe(true);
    expect(
      isScheduledTaskChangedElsewhere(
        new ScheduledTaskError({ message: "Schedule task not found." }),
      ),
    ).toBe(false);
    expect(isScheduledTaskChangedElsewhere(new Error(SCHEDULED_TASK_CHANGED_ELSEWHERE))).toBe(
      false,
    );
    expect(isScheduledTaskChangedElsewhere(null)).toBe(false);
  });
});
