import {
  isScheduledTaskChangedElsewhere,
  scheduledTaskRevisionAccepts,
} from "@t3tools/contracts/scient/scheduledTaskRevision";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";

export { isScheduledTaskChangedElsewhere };

/**
 * What a save from an editor opened on `opened` sends so the server refuses it if the task has
 * changed since. Nothing for a new task, or one from a server that names no revisions.
 */
export function scheduledTaskEditRevision(opened: Pick<ScheduledTask, "revision"> | null): {
  readonly expectedRevision?: string;
} {
  return opened?.revision === undefined ? {} : { expectedRevision: opened.revision };
}

/**
 * `latest` when it differs from the task the editor opened in more than run state or a first
 * run's thread, else null. A deleted task is not a change here: the save reports it.
 */
export function scheduledTaskChangedSince(
  opened: ScheduledTask | null,
  latest: ScheduledTask | null | undefined,
): ScheduledTask | null {
  if (opened?.revision === undefined || latest?.revision === undefined) return null;
  return scheduledTaskRevisionAccepts(opened.revision, latest.revision) ? null : latest;
}
