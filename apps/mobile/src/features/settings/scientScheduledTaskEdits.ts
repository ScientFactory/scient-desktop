import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  draftGroupsWhileSame,
  rebaseScheduledTaskDraft,
  type ScheduledTaskDraftGroups,
} from "@t3tools/client-runtime/scient-scheduled-task-edits";

import { appAtomRegistry } from "../../state/atom-registry";
import { scheduledTaskEditorSessionAtom } from "./scheduled-task-editor-state";
import { editDraft, type ScheduleDraft, type ScheduledTaskDraft } from "./scheduledTaskDraft";

export {
  isScheduledTaskChangedElsewhere,
  scheduledTaskChangedSince,
  scheduledTaskEditRevision,
} from "@t3tools/client-runtime/scient-scheduled-task-edits";

const SCHEDULE_GROUPS: ScheduledTaskDraftGroups<ScheduleDraft> = [
  ["mode"],
  ["timeOfDay"],
  ["runAt"],
  ["weekdays"],
  ["intervalMinutes"],
  ["signature"],
  ["maxDeliveryAgeMinutes"],
  ["replayKey"],
  ["coalesceKey"],
  ["coalesceWindowSeconds"],
  ["filters", "savedFilters"],
];

const TASK_GROUPS: ScheduledTaskDraftGroups<ScheduledTaskDraft> = [
  // Moving a project or a thread resets the workspace with it, so where a run goes is one choice.
  [
    "projectId",
    "threadId",
    "threadMode",
    "workspace",
    "baseRef",
    "checkoutPath",
    "startFromOrigin",
  ],
  ["modelSelection", "modelSelectionIsExplicit"],
];

/**
 * The user's draft moved onto `latest`, the task as it is now. `opened` is the draft the editor
 * opened with: what the user changed from it is kept, the rest shows `latest`.
 */
export function rebaseScheduledTaskDraftOnto(
  opened: ScheduledTaskDraft,
  draft: ScheduledTaskDraft,
  latest: ScheduledTaskDraft,
): ScheduledTaskDraft {
  const schedules = [opened.schedule, draft.schedule, latest.schedule];
  return {
    ...rebaseScheduledTaskDraft(opened, draft, latest, TASK_GROUPS),
    // A first run can bind a thread while this form is open. Keeping the old null
    // alongside the new task would turn a path edit into an explicit unbind.
    ...(opened.threadId === null && draft.threadId === null && draft.projectId === latest.projectId
      ? { threadId: latest.threadId }
      : {}),
    schedule: rebaseScheduledTaskDraft(
      opened.schedule,
      draft.schedule,
      latest.schedule,
      draftGroupsWhileSame(schedules, "mode", SCHEDULE_GROUPS),
    ),
  };
}

/**
 * Moves the open edit onto `latest`, the task as it is now, which it counts as opened on from
 * here: its changes stay unsaved until the user saves again.
 */
export function rebaseScheduledTaskEditor(latest: ScheduledTask): void {
  const session = appAtomRegistry.get(scheduledTaskEditorSessionAtom);
  const current = session?.current;
  const task = current?.draft.task;
  if (!session || !current || !task) return;
  const opened = session.initial?.draft.task === task ? session.initial.draft : editDraft(task);
  const latestDraft = editDraft(latest);
  appAtomRegistry.set(scheduledTaskEditorSessionAtom, {
    ...session,
    initial: { ...current, draft: latestDraft },
    current: {
      ...current,
      draft: rebaseScheduledTaskDraftOnto(opened, current.draft, latestDraft),
    },
  });
}
