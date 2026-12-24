import type { MessageId, RunId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { worktreeSetupPending } from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";

export const WORKTREE_SETUP_HOLD_ERROR =
  "This task's thread could not set up its worktree, so the message waits in the thread's queue. Retry worktree setup in the thread or choose a workspace.";

type Threads = Pick<
  ThreadManagement.ThreadManagementService["Service"],
  "getProjectThreadRecords" | "waitForThread"
>;

/**
 * Report failed setup while the scheduler watches for a start or a move to another run.
 * Only those events (or the scheduler's timeout) should win the race. If setup is still
 * running, check for a hold again when it ends.
 */
export const reportWorktreeSetupHold = Effect.fn("ScientWorktreeSetupHold.report")(function* (
  threads: Threads,
  sql: SqlClient.SqlClient,
  input: ThreadManagement.ThreadManagementWaitInput & { readonly runId: RunId },
  task: {
    readonly taskId: ScheduledTaskId;
    readonly startedAtIso: string;
    readonly messageId: MessageId;
  },
  onRecorded: Effect.Effect<void>,
) {
  while (true) {
    const records = yield* threads.getProjectThreadRecords(input, ["runs"]);
    const run = records.runs.find((candidate) => candidate.id === input.runId);
    if (run?.status !== "queued") return yield* Effect.never;
    const ahead = records.runs.find(
      (candidate) =>
        candidate.status !== "queued" && !ThreadManagement.isTerminalRunStatus(candidate.status),
    );
    if (ahead === undefined) {
      if (!worktreeSetupPending(records)) return yield* Effect.never;
      break;
    }
    const waited = yield* threads.waitForThread({ ...input, runId: ahead.id });
    if (waited.timedOut) return yield* Effect.never;
  }

  const updated = yield* sql`
    UPDATE scheduled_tasks
    SET last_run_status = 'failed', last_run_error = ${WORKTREE_SETUP_HOLD_ERROR}
    WHERE task_id = ${task.taskId} AND last_run_at = ${task.startedAtIso}
      AND pending_outcome_message_id = ${task.messageId}
      AND last_run_status = 'succeeded'
    RETURNING task_id
  `;
  if (updated.length > 0) yield* onRecorded;
  return yield* Effect.never;
});
