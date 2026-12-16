import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME } from "../legacy/HistoricalSystemMessage.ts";
import { packFrame, recordProgress, type Attempt } from "./PackedHistory.ts";

const job = "activities";
const prefix = "migration:v1:history:activity:";
// Half-open binary range on the existing unique event_id index. No scan of
// unrelated events, including on profiles that never imported V1.
const end = "migration:v1:history:activity;";
const boundary = (sql: SqlClient.SqlClient) => sql`(SELECT last_sequence
  FROM orchestration_v2_projection_metadata WHERE projection_name='event-log-pruned-through')`;

export const hasActivityPage = (sql: SqlClient.SqlClient) =>
  sql`SELECT 1 WHERE ${boundary(sql)}>0 AND EXISTS (SELECT 1 FROM orchestration_events
    WHERE event_id>${prefix} AND event_id<${end})`.pipe(
    readOnly,
    Effect.map((rows) => rows.length > 0),
  );

type Candidate = { sequence: number; id: string; thread: string; bytes: number };
type Prepared = Candidate & { raw: Uint8Array; packed: Uint8Array; project: number };

// Unlike normal tools, the original V1 activity lives in input.payload. Keep the
// folding marker and all other fields inline. Reconciliation needs the original
// even if the user edits the projection, so the two frames have independent lives.
export const packActivityPage = Effect.fn("Storage.packActivityPage")(function* (
  sql: SqlClient.SqlClient,
  attempt?: Attempt,
  small = false,
) {
  const [progress] = yield* sql<{ owner: string; cursor: number }>`SELECT owner,cursor
    FROM scient_storage_progress WHERE job=${job}`.pipe(readOnly);
  const start = progress?.owner?.startsWith(prefix) ? progress.owner : prefix;
  const eligible = sql`application_event_version=2 AND aggregate_kind='thread'
    AND event_type='turn-item.updated' AND command_id IS NULL AND scient_packed IS NULL
    AND sequence<=${boundary(sql)} AND EXISTS (
      SELECT 1 FROM orchestration_events newer WHERE newer.aggregate_kind='thread'
        AND newer.application_event_version=2 AND newer.stream_id=e.stream_id AND newer.sequence>e.sequence)`;
  const page = yield* sql<Candidate>`SELECT sequence,event_id AS id,stream_id AS thread,
    CASE WHEN octet_length(payload_json) BETWEEN 4096 AND 4194304 AND ${eligible}
      THEN octet_length(payload_json) ELSE 0 END AS bytes
    FROM orchestration_events AS e WHERE event_id>${start} AND event_id<${end}
    -- A NUL-truncated key could keep revisiting the same page through the SQLite text binding.
    AND instr(event_id,char(0))=0 ORDER BY event_id LIMIT 64`.pipe(readOnly);
  if (!page.length) return false;
  let owner = start;
  let cursor = progress?.cursor ?? 0;
  let bytes = 0;
  const candidates: Candidate[] = [];
  for (const row of page) {
    if (row.bytes) {
      if (bytes && (bytes + row.bytes > 1048576 || candidates.length >= (small ? 2 : 8))) break;
      candidates.push(row);
      bytes += row.bytes;
    }
    owner = row.id;
    cursor++;
  }
  attempt?.(cursor, candidates.length, owner);
  const prepared: Prepared[] = [];
  for (const row of candidates) {
    const [body] = yield* sql<{ raw: Uint8Array; header: number; project: number }>`
      SELECT CAST(payload_json AS BLOB) AS raw,
        octet_length(json_remove(payload_json,'$.input.payload')) AS header,
        payload_json NOT LIKE '%htmlRender%' AND payload_json NOT LIKE ${`%${MCP_APP_OUTPUT_KEY}%`}
          AND payload_json NOT LIKE '%preview_recording_stop%'
          AND payload_json NOT LIKE ${`%${HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME}%`}
          AND payload_json NOT LIKE '%t3_widget_set%' AS project
      FROM orchestration_events AS e WHERE sequence=${row.sequence} AND event_id=${row.id}
        AND stream_id=${row.thread} AND ${eligible} AND octet_length(payload_json)=${row.bytes}
        AND CASE WHEN json_valid(payload_json) THEN
          json_extract(payload_json,'$.id')=event_id AND json_extract(payload_json,'$.threadId')=stream_id
          AND json_extract(payload_json,'$.type')='dynamic_tool' AND json_type(payload_json,'$.runId')='null'
          AND json_type(payload_json,'$.input.activityId')='text'
          AND event_id=${prefix}||json_extract(payload_json,'$.input.activityId')
          AND json_type(payload_json,'$.input.payload')='object'
          AND json_type(payload_json,'$.output') IS NULL AND json_type(payload_json,'$.attachments') IS NULL
          AND json_type(payload_json,'$.prompt') IS NULL AND json_type(payload_json,'$.promptSequence') IS NULL
        END`.pipe(readOnly);
    if (!body || body.header > row.bytes * 0.7) continue;
    const packed = yield* packFrame(body.raw);
    if (packed.length + body.header < row.bytes * 0.9)
      prepared.push({ ...row, raw: body.raw, packed, project: body.project });
  }

  yield* sql.withTransaction(
    Effect.gen(function* () {
      let converted = 0,
        saved = 0,
        skipped = candidates.length;
      for (const row of prepared) {
        const [event] = yield* sql<{ size: number }>`UPDATE orchestration_events AS e
        SET scient_packed=${row.packed},payload_json=json_remove(payload_json,'$.input.payload')
        WHERE sequence=${row.sequence} AND event_id=${row.id} AND stream_id=${row.thread}
          AND ${eligible} AND CAST(payload_json AS BLOB)=${row.raw}
          AND scient_unpack_v1(${row.packed})=CAST(payload_json AS BLOB)
        RETURNING octet_length(payload_json)+octet_length(scient_packed) AS size`;
        if (!event) continue;
        converted++;
        skipped--;
        saved += row.bytes - event.size;
        if (!row.project) continue;
        const [item] = yield* sql<{ size: number }>`UPDATE orchestration_v2_projection_turn_items
        SET scient_packed=${row.packed},payload_json=json_remove(payload_json,'$.input.payload')
        WHERE turn_item_id=${row.id} AND thread_id=${row.thread} AND scient_packed IS NULL
          AND run_id IS NULL AND inline_work_output=0 AND type='dynamic_tool'
          AND status IN ('completed','interrupted','failed','cancelled')
          AND CAST(payload_json AS BLOB)=${row.raw}
        RETURNING octet_length(payload_json)+octet_length(scient_packed) AS size`;
        if (item) {
          converted++;
          saved += row.bytes - item.size;
        }
      }
      yield* recordProgress(sql, job, cursor, converted, saved, skipped);
      yield* sql`UPDATE scient_storage_progress SET owner=${owner} WHERE job=${job}`;
    }),
  );
  return true;
});
