import { roomShareId } from "@t3tools/contracts/scient/threadRoom";
import { GuestShareId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * A thread is created without a share of its own, so a share its creation event already carried
 * was copied from the thread it was made for (older forks did this) and must not open the copy.
 */
export const shareCopiedAtCreation = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  shareId: GuestShareId,
) =>
  sql<{ readonly present: number }>`
    SELECT 1 AS present FROM orchestration_events
    WHERE stream_id = ${threadId}
      AND application_event_version = 2
      AND aggregate_kind = 'thread'
      AND event_type = 'thread.created'
      AND json_extract(payload_json, '$.guestShare.id') = ${shareId}
    LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

/** Each unexpired room invite has its own Stop sharing action, even after someone joins. */
export const listRoomShares = (sql: SqlClient.SqlClient, now: string) =>
  sql<{
    thread_id: string;
    title: string;
    participant_id: string;
    guest_name: string | null;
    expires_at: string;
  }>`
    SELECT t.thread_id, t.title, json_extract(p.value, '$.id') AS participant_id,
      json_extract(p.value, '$.name') AS guest_name,
      json_extract(p.value, '$.expiresAt') AS expires_at
    FROM orchestration_v2_projection_threads AS t INDEXED BY orchestration_v2_projection_threads_room_idx
    CROSS JOIN json_each(t.payload_json, '$.room.participants') AS p
    WHERE CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.room.id') END IS NOT NULL
      AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(p.value, '$.expiresAt') > ${now}
    ORDER BY json_extract(p.value, '$.invitedAt') DESC
  `.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        threadId: ThreadId.make(row.thread_id),
        shareId: roomShareId(row.participant_id),
        title: row.title,
        guestName: row.guest_name,
        expiresAt: row.expires_at,
      })),
    ),
  );
