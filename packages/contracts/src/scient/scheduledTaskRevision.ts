import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/**
 * Names a scheduled task's settings as one read saw them. The server derives it from what saves,
 * pauses, moves and rebinds change, never from run state, so an editor hands it back with its save
 * and the server refuses that save if the settings changed in between. Servers that predate it
 * send none.
 */
export const ScheduledTaskRevision = TrimmedNonEmptyString;
export type ScheduledTaskRevision = typeof ScheduledTaskRevision.Type;

/** `ScheduledTaskError.reason` for a save refused because the task changed after the edit's read. */
export const SCHEDULED_TASK_CHANGED_ELSEWHERE = "changed_elsewhere";

// The settings digest is hex, so the first separator always ends it; a thread id may contain one.
const THREAD_SEPARATOR = ":";

function revisionParts(revision: string) {
  const separator = revision.indexOf(THREAD_SEPARATOR);
  return separator === -1
    ? { settings: revision, threadId: null }
    : { settings: revision.slice(0, separator), threadId: revision.slice(separator + 1) };
}

/** A revision from the digest of a task's settings and the thread it is bound to, if any. */
export function scheduledTaskRevisionOf(settingsDigest: string, threadId: string | null): string {
  return threadId === null ? settingsDigest : `${settingsDigest}${THREAD_SEPARATOR}${threadId}`;
}

/**
 * Whether a save that read `expected` may write over the task at `current`. The first run of a
 * task saved without a thread binds one; that alone does not refuse the save, which keeps the
 * thread the run bound. Any other thread change does.
 */
export function scheduledTaskRevisionAccepts(expected: string, current: string): boolean {
  if (expected === current) return true;
  const read = revisionParts(expected);
  const now = revisionParts(current);
  return read.threadId === null && read.settings === now.settings;
}

/** Whether a save failed because the task changed after the editor read it. */
export function isScheduledTaskChangedElsewhere(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { _tag, reason } = error as { readonly _tag?: unknown; readonly reason?: unknown };
  return _tag === "ScheduledTaskError" && reason === SCHEDULED_TASK_CHANGED_ELSEWHERE;
}
