import { describe, expect, it } from "@effect/vitest";
import { scheduledTaskEditRevision } from "@t3tools/client-runtime/scient-scheduled-task-edits";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ScheduledTask,
  ScheduledTaskId,
} from "@t3tools/contracts";

import { editDraft, rebaseScheduledTaskEditorSession } from "./scheduledTaskDraft.ts";

const opened = {
  id: ScheduledTaskId.make("task"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60 * 60_000 },
  projectId: ProjectId.make("project"),
  threadId: null,
  threadMode: "new_thread",
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "mobile",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-01T01:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  revision: "settings-1",
} satisfies ScheduledTask;

function editorSession(saved: ScheduledTask) {
  const draft = editDraft(saved);
  return { key: "session", environmentId: EnvironmentId.make("env"), draft, base: draft };
}

describe("scheduled task saves carry the revision the form last took", () => {
  it("sends the revision the form opened on", () => {
    const { draft } = editorSession(opened);
    expect(scheduledTaskEditRevision(draft.task)).toEqual({ expectedRevision: "settings-1" });
  });

  it("takes a pause made elsewhere, keeps the new title, and saves over the paused task", () => {
    const session = editorSession(opened);
    const renamed = { ...session, draft: { ...session.draft, title: "Review issues daily" } };
    const paused: ScheduledTask = {
      ...opened,
      enabled: false,
      nextRunAt: null,
      revision: "settings-2",
    };
    const merged = rebaseScheduledTaskEditorSession(renamed, paused);
    expect(merged.draft).toMatchObject({ title: "Review issues daily", enabled: false });
    // The save names the paused task, so a change the form has not taken yet still refuses it.
    expect(scheduledTaskEditRevision(merged.draft.task)).toEqual({
      expectedRevision: "settings-2",
    });
  });

  it("sends nothing for a new task or a server without revisions", () => {
    const { revision: _revision, ...older } = opened;
    expect(scheduledTaskEditRevision(editorSession(older).draft.task)).toEqual({});
    expect(scheduledTaskEditRevision(null)).toEqual({});
  });
});
