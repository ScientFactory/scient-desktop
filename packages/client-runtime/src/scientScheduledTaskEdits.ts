import {
  isScheduledTaskChangedElsewhere,
  scheduledTaskRevisionAccepts,
} from "@t3tools/contracts/scient/scheduledTaskRevision";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";

export { isScheduledTaskChangedElsewhere };

/** Draft fields that are edited, and so kept or replaced, together. */
export type ScheduledTaskDraftGroups<Draft> = ReadonlyArray<ReadonlyArray<keyof Draft & string>>;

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

/** Equality for draft values: primitives, arrays, sets and plain records, compared by content. */
export function sameDraftValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left instanceof Set && right instanceof Set) {
    return left.size === right.size && [...left].every((value) => right.has(value));
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => sameDraftValue(value, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].every((key) => sameDraftValue(left[key], right[key]));
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `groups` kept apart while `key` is the same in every draft. Once it differs the fields mean
 * different things (a time of day under another schedule kind, say), so they go as one.
 */
export function draftGroupsWhileSame<Draft extends object>(
  drafts: ReadonlyArray<Draft>,
  key: keyof Draft & string,
  groups: ScheduledTaskDraftGroups<Draft>,
): ScheduledTaskDraftGroups<Draft> {
  const [first, ...rest] = drafts;
  return first !== undefined && rest.every((draft) => sameDraftValue(draft[key], first[key]))
    ? groups
    : [groups.flat()];
}

/**
 * The user's draft moved onto the task as it is now. `base` is the draft the editor opened with
 * and `latest` a draft of the task as it is now. Each group the user changed keeps the user's
 * values; every other group, and every field no group names, takes `latest`'s.
 */
export function rebaseScheduledTaskDraft<Draft extends object>(
  base: Draft,
  draft: Draft,
  latest: Draft,
  groups: ScheduledTaskDraftGroups<Draft>,
): Draft {
  const grouped = new Set<string>(groups.flat());
  const fields = new Set<string>([...Object.keys(draft), ...Object.keys(latest)]);
  const singles = [...fields]
    .filter((field) => !grouped.has(field))
    .map((field) => [field as keyof Draft & string]);
  const rebased = { ...draft } as Record<string, unknown>;
  for (const group of [...groups, ...singles]) {
    const edited = group.some((field) => !sameDraftValue(base[field], draft[field]));
    if (!edited) for (const field of group) rebased[field] = latest[field];
  }
  return rebased as Draft;
}
