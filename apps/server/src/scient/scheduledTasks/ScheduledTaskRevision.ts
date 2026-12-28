// oxlint-disable effecttsgo/node-builtin-import -- Task snapshots need a synchronous, deterministic digest inside the database transaction.
import * as NodeCrypto from "node:crypto";

import {
  SCHEDULED_TASK_CHANGED_ELSEWHERE,
  scheduledTaskRevisionAccepts,
  scheduledTaskRevisionOf,
} from "@t3tools/contracts/scient/scheduledTaskRevision";
import {
  ScheduledTaskError,
  type ScheduledTask,
  scheduledTaskThreadMode,
} from "@t3tools/contracts/scheduledTask";
import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";

const CHANGED_ELSEWHERE_MESSAGE =
  "This task changed after you opened it. Review its current settings and save again.";

/** JSON with sorted keys and no undefined members, so equal settings always hash alike. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * What an edit can change. Run state, the next run time, `updatedAt` (runs rewrite it), webhook
 * credentials and policy notes are left out, so a run never refuses an edit; `createdAt` tells a
 * task from one recreated under its id.
 */
function settingsOf(task: ScheduledTask) {
  return {
    createdAt: task.createdAt,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    schedule: task.schedule,
    projectId: task.projectId,
    threadMode: scheduledTaskThreadMode(task),
    sendMode: task.sendMode,
    workspaceStrategy: task.workspaceStrategy,
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    gateScript: task.gateScript ?? null,
  };
}

/** The revision of a task as stored: its settings, and the thread it is bound to. */
function scheduledTaskRevision(task: ScheduledTask): string {
  const digest = NodeCrypto.createHash("sha256")
    .update(canonicalJson(settingsOf(task)))
    .digest("hex")
    .slice(0, 32);
  return scheduledTaskRevisionOf(digest, task.threadId);
}

export function withScheduledTaskRevision(task: ScheduledTask): ScheduledTask {
  return { ...task, revision: scheduledTaskRevision(task) };
}

/**
 * Why a save that read `expected` may not write over `stored`, if it may not. A save without a
 * revision (older clients, agents) is not checked. A task deleted since the read is not found, so
 * the save never brings it back.
 */
export function scheduledTaskRevisionRefusal(
  expected: string | undefined,
  stored: ScheduledTask | null,
  taskId: ScheduledTaskId,
): ScheduledTaskError | undefined {
  if (expected === undefined) return undefined;
  if (stored === null) {
    return new ScheduledTaskError({ message: "Schedule task not found.", taskId });
  }
  return scheduledTaskRevisionAccepts(expected, scheduledTaskRevision(stored))
    ? undefined
    : new ScheduledTaskError({
        message: CHANGED_ELSEWHERE_MESSAGE,
        taskId,
        reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
      });
}
