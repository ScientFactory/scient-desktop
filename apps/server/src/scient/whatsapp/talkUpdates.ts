import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Runs that answer a WhatsApp request after the reply it got: the run a scheduled task's message
 * went to (its own, or the running turn it steered), or the caller's turn on a launched thread's
 * completion notice. Read from durable rows, so a restart loses nothing. Only requests whose
 * message came from WhatsApp count; desktop turns never do.
 */
export interface TalkUpdate {
  /** The WhatsApp conversation's thread, where the request was made. */
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly origin?: string;
  /** When the run was requested, or a steered message joined it, in epoch ms. */
  readonly at: number;
  readonly kind: "schedule" | "completion";
  /** Where the run happened, when that is not `threadId`: read its answer there. */
  readonly runThreadId?: ThreadId;
}

const FROM_WHATSAPP = "wa-*";
const NOTICE = "message:launch-notice:";
const millis = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

export const makeTalkUpdates = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // CROSS JOIN starts with the owner's tasks instead of scanning all runs. A message's run is the
  // one that answers it: the run it opened, or the running turn a steer-or-start send joined,
  // which another prompt opened. A steered message joins later than that run was requested.
  const schedules = (threadIds: readonly ThreadId[], after: string, limit: number) =>
    sql<{
      thread_id: string;
      run_id: string;
      run_thread_id: string;
      origin: string;
      requested_at: string;
    }>`
      SELECT origin, thread_id, run_id, run_thread_id, requested_at FROM (
        SELECT task.origin_message_id AS origin,task.origin_thread_id AS thread_id, run.run_id, run.thread_id AS run_thread_id,
          MAX(run.requested_at, message.created_at) AS requested_at
        FROM scheduled_tasks AS task
        CROSS JOIN orchestration_v2_projection_messages AS message
          ON message.message_id > 'scheduled-task-message:' || task.task_id || ':'
          AND message.message_id < 'scheduled-task-message:' || task.task_id || ';'
          AND json_extract(message.payload_json, '$.scheduledTaskId') = task.task_id
        CROSS JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = message.run_id
          AND run.thread_id = message.thread_id
        WHERE ${sql.in("task.origin_thread_id", threadIds)}
          AND message.message_id NOT GLOB '*:manual'
          AND task.origin_message_id GLOB ${FROM_WHATSAPP}
      )
      WHERE requested_at > ${after}
      ORDER BY requested_at, run_id
      LIMIT ${limit}
    `;

  // Only the launch handler can attribute a completion to its caller. A nearby
  // desktop run or a clock tie is never evidence of a WhatsApp request.
  const completions = Effect.fn("WhatsApp.talkCompletions")(function* (
    threadIds: readonly ThreadId[],
    after: string,
    limit: number,
  ) {
    const rows = yield* sql<{
      thread_id: string;
      run_id: string;
      requested_at: string;
      message_id: string;
    }>`
      SELECT thread_id,run_id,requested_at,json_extract(payload_json,'$.userMessageId') AS message_id
      FROM orchestration_v2_projection_runs
      WHERE ${sql.in("thread_id", threadIds)} AND requested_at > ${after}
        AND json_extract(payload_json,'$.userMessageId') GLOB ${NOTICE + "wa-*:origin:*"}
      ORDER BY requested_at,run_id LIMIT ${limit}
    `;
    return rows.map((row): TalkUpdate => ({
      threadId: ThreadId.make(row.thread_id),
      runId: RunId.make(row.run_id),
      at: millis(row.requested_at),
      kind: "completion",
      origin: row.message_id.slice(NOTICE.length, row.message_id.indexOf(":origin:")),
    }));
  });

  const updates = Effect.fn("WhatsApp.talkUpdates")(function* (
    threadIds: readonly ThreadId[],
    after: number,
    limit: number,
  ) {
    if (threadIds.length === 0 || limit <= 0) return [] as readonly TalkUpdate[];
    const since = DateTime.formatIso(DateTime.makeUnsafe(after));
    const scheduled = (yield* schedules(threadIds, since, limit)).map((row): TalkUpdate => ({
      threadId: ThreadId.make(row.thread_id),
      runId: RunId.make(row.run_id),
      at: millis(row.requested_at),
      origin: row.origin,
      kind: "schedule",
      ...(row.run_thread_id === row.thread_id
        ? {}
        : { runThreadId: ThreadId.make(row.run_thread_id) }),
    }));
    const notified = yield* completions(threadIds, since, limit);
    return [...scheduled, ...notified]
      .toSorted((a, b) => a.at - b.at || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0))
      .slice(0, limit) as readonly TalkUpdate[];
  });

  return { updates };
});
export type TalkUpdates = Effect.Success<typeof makeTalkUpdates>;
