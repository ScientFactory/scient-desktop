import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  draftGroupsWhileSame,
  rebaseScheduledTaskDraft,
  type ScheduledTaskDraftGroups,
} from "@t3tools/client-runtime/scient-scheduled-task-edits";

import { type DraftState, taskToDraft } from "~/components/settings/scheduledTasksSettings.logic";

export {
  isScheduledTaskChangedElsewhere,
  scheduledTaskChangedSince,
  scheduledTaskEditRevision,
} from "@t3tools/client-runtime/scient-scheduled-task-edits";

/** The task an edit form opened on, and the draft it built from it. */
export interface OpenedScheduledTaskEdit {
  readonly task: ScheduledTask;
  readonly draft: DraftState;
}

const SCHEDULE_GROUPS: ScheduledTaskDraftGroups<DraftState> = [
  ["scheduleMode"],
  ["intervalMinutes"],
  ["timeOfDay"],
  ["weekdays"],
  ["runAt", "savedRunAt"],
  [
    "signatureEnabled",
    "signatureHeader",
    "signatureEncoding",
    "signaturePrefix",
    "signatureSecret",
  ],
  ["maxDeliveryAgeMinutes"],
  ["replayKey"],
  ["coalesceKey"],
  ["coalesceWindowSeconds"],
  ["filters", "savedFilters"],
];

// Moving a project or a thread resets the workspace with it, so where a run goes is one choice.
const DESTINATION_GROUP: ScheduledTaskDraftGroups<DraftState> = [
  [
    "projectId",
    "threadId",
    "savedThreadId",
    "threadMode",
    "workspaceMode",
    "baseRef",
    "startFromOrigin",
    "existingWorktreePath",
  ],
];

/**
 * Moves an edit onto `latest`, the task as it is now: what the user changed is kept, the rest
 * shows `latest`, and the edit counts as opened on `latest` from here on.
 */
export function rebaseScheduledTaskEdit(
  opened: OpenedScheduledTaskEdit,
  draft: DraftState,
  latest: ScheduledTask,
): { readonly opened: OpenedScheduledTaskEdit; readonly draft: DraftState } {
  const latestDraft = taskToDraft(latest);
  const drafts = [opened.draft, draft, latestDraft];
  const groups = [
    ...draftGroupsWhileSame(drafts, "scheduleMode", SCHEDULE_GROUPS),
    ...DESTINATION_GROUP,
  ];
  return {
    opened: { task: latest, draft: latestDraft },
    draft: rebaseScheduledTaskDraft(opened.draft, draft, latestDraft, groups),
  };
}
