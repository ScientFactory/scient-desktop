import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type * as Statement from "effect/sql/Statement";
import { prepareContextHistoryFreeze } from "./ContextHistorySource.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Freeze the stored version in the same transaction before rewriting referenced history. First
 * rewrite wins; preserve identities so loaded clients and recorded references remain valid.
 */
function prepareHistoryFreeze(sql: SqlClient.SqlClient, event: OrchestrationV2DomainEvent) {
  if (event.type !== "turn-item.updated" && event.type !== "message.updated") return;
  const source = event.threadId;
  return sql`
    INSERT OR IGNORE INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
    SELECT history.thread_id, history.position, item.payload_json, message.payload_json
    FROM scient_read_fork_history AS history
    JOIN scient_read_turn_items AS item
      ON item.turn_item_id = history.source_item_id
    LEFT JOIN orchestration_v2_projection_messages AS message
      ON message.message_id = history.message_id
    WHERE history.source_thread_id = ${source}
      AND history.thread_id <> ${source}
      AND ${
        event.type === "turn-item.updated"
          ? sql`history.source_item_id = ${event.payload.id}`
          : sql`history.message_id = ${event.payload.id}`
      }
  `;
}

export const freezeShownHistory = Effect.fn("ForkHistory.freezeShown")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
) {
  const freeze = prepareHistoryFreeze(sql, event);
  if (freeze) yield* freeze;
});

/** The projection uses last_insert_rowid(), so these writes precede the event insert.
 * Normalization already froze forks. Inherited handoff ranges use their fork's frozen copy. */
export function prepareHistoryBeforeInsert(
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
  statements: Statement.Statement<unknown>[],
  normalized = false,
) {
  if (!normalized) {
    const freeze = prepareHistoryFreeze(sql, event);
    if (freeze) statements.push(freeze);
  }
  if (event.type === "turn-item.updated") {
    statements.push(...prepareContextHistoryFreeze(sql, event));
  }
}
