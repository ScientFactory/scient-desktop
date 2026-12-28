import { summaryChunkSql, verifyHistoryBody } from "./SummaryFrames.ts";
/** SCIENT-OWNED. Immutable handoff membership uses the existing history owners.
 * Bodies are kept only before their owner rewrites them. Legacy payloads remain
 * lossless; routine reads return a reference before SQLite creates JS strings. */
import { ContextHandoffId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  IDLE_COMPACTION_TEXT,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ContextHandoffJson,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import {
  createHistorySelection,
  historyCost,
  limitCommandOutput,
} from "@t3tools/provider-core/server/handoffBudget";
import { historicalMessage } from "../ScientHistoricalContext.ts";
import { quoteSlashCommands } from "../ContextHandoffDelivery.ts";
import { attachedContext, withContextSources } from "../ContextHandoffService.ts";
import { JAVASCRIPT_TRIM_WHITESPACE } from "../deferredCommandMessage.ts";
import { forkContextFilter, readForkContext } from "./ForkContextBoundary.ts";
import { presentInheritedItem } from "./ForkHistory.ts";
import { decodeTurnItemRow } from "./projectionRowJson.ts";
import { handoffMetadataSql, handoffReferenceCasesSql } from "./ContextHistorySql.ts";
import { readJsonStringFieldPage } from "./JsonStringFieldPage.ts";
import {
  HANDOFF_ITEM_SUMMARY_BODY_FIELD,
  SHARED_SUMMARY_FIELD,
  convertLegacySourceToShared,
  scanHandoffItemSummaries,
  readSharedSource,
  shareHandoffItemSummary,
} from "./SharedHistoryBodies.ts";
import {
  expandRangesShowing,
  handoffHistoryRowsSql,
  hasHandoffHistory,
  writeHandoffHistory,
  type HandoffHistoryRow,
} from "./ForkHandoffRanges.ts";

const decodeHandoff = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJson),
);
const encodeHandoff = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2ContextHandoffJson));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2HistoricalMessage),
);

const indexLegacyContextHistory = Effect.fn("ContextHistory.indexLegacy")(function* (
  sql: SqlClient.SqlClient,
  sourceId: ContextHandoffId,
) {
  const source = yield* sql<{ readonly messages_indexed: number }>`
    SELECT messages_indexed FROM scient_handoff_legacy_sources WHERE source_id = ${sourceId}`;
  if (source[0]?.messages_indexed !== 0) return;
  yield* sql`
    INSERT OR REPLACE INTO scient_handoff_legacy_messages
      (source_id, position, item_id, role, text_bytes, metadata_json, payload_json)
    SELECT source.source_id, CAST(message.key AS INTEGER),
      CASE WHEN message.type = 'object' THEN COALESCE(json_extract(message.value, '$.itemId'), '') ELSE '' END,
      CASE WHEN message.type = 'object' THEN COALESCE(json_extract(message.value, '$.role'), '') ELSE '' END,
      CASE WHEN message.type = 'object' THEN COALESCE(octet_length(json_extract(message.value, '$.text')), 0) ELSE 0 END,
      CASE WHEN message.type = 'object' AND json_type(message.value, '$.text') = 'text'
        THEN json_set(message.value, '$.text', '') ELSE 'null' END,
      CASE WHEN message.type = 'object' THEN message.value ELSE 'null' END
    FROM scient_handoff_legacy_sources AS source
    LEFT JOIN orchestration_events AS event ON event.event_id = source.event_id
    JOIN json_each(COALESCE(source.payload_json, event.payload_json), '$.history.messages') AS message
    WHERE source.source_id = ${sourceId}
  `;
  yield* sql`UPDATE scient_handoff_legacy_sources SET messages_indexed = 1 WHERE source_id = ${sourceId}`;
});

const LegacySourceShape = Schema.Struct({
  bytes: Schema.Number,
  summaryText: Schema.Number,
  historyNull: Schema.Number,
  messagesArray: Schema.Number,
  count: Schema.Number,
});
const decodeLegacySourceShape = Schema.decodeUnknownOption(
  Schema.fromJsonString(LegacySourceShape),
);

/** Archived bodies are write-once, so a parsed shape is recorded against the body's
 * byte length (read from the record header without loading the body) and startup
 * checks it without re-parsing. Bodies that are not valid JSON are never recorded. */
const legacySourceShape = Effect.fn("ContextHistory.legacyShape")(function* (
  sql: SqlClient.SqlClient,
  sourceId: ContextHandoffId,
) {
  // A converted source keeps the shape verified before its bodies moved to shared storage.
  const shared = yield* readSharedSource(sql, sourceId);
  if (shared !== undefined) {
    const decoded = decodeLegacySourceShape(shared.shape_json);
    return decoded._tag === "Some" ? decoded.value : undefined;
  }
  const bytes = sql`CASE WHEN source.payload_json IS NOT NULL THEN octet_length(source.payload_json)
    ELSE octet_length(event.payload_json) END`;
  const cached = yield* sql<{ readonly shape: string | null; readonly bytes: number | null }>`
    SELECT source.shape_json AS shape, ${bytes} AS bytes
    FROM scient_handoff_legacy_sources AS source
    LEFT JOIN orchestration_events AS event ON event.event_id = source.event_id
    WHERE source.source_id = ${sourceId}`;
  if (cached[0] === undefined || cached[0].bytes === null) return undefined;
  const recorded = cached[0].shape === null ? undefined : decodeLegacySourceShape(cached[0].shape);
  if (recorded?._tag === "Some" && recorded.value.bytes === cached[0].bytes) return recorded.value;
  const parsed = yield* sql<{ readonly shape: string | null }>`
    SELECT CASE WHEN json_valid(body) THEN json_object('bytes', bytes,
      'summaryText', COALESCE(json_type(body, '$.summaryText') = 'text', 0),
      'historyNull', json_type(body, '$.history') IS NULL,
      'messagesArray', COALESCE(json_type(body, '$.history.messages') = 'array', 0),
      'count', COALESCE(json_array_length(body, '$.history.messages'), 0)) END AS shape
    FROM (SELECT COALESCE(source.payload_json, event.payload_json) AS body, ${bytes} AS bytes
      FROM scient_handoff_legacy_sources AS source
      LEFT JOIN orchestration_events AS event ON event.event_id = source.event_id
      WHERE source.source_id = ${sourceId})`;
  const shape = parsed[0]?.shape ?? null;
  if (shape === null) return undefined;
  yield* sql`UPDATE scient_handoff_legacy_sources SET shape_json = ${shape} WHERE source_id = ${sourceId}`;
  const decoded = decodeLegacySourceShape(shape);
  return decoded._tag === "Some" ? decoded.value : undefined;
});

/** Validate legacy message metadata before removing bodies from normal reads.
 * SQLite checks the text type; the public schema checks every other field.
 * Neither the transcript nor an oversized metadata row crosses the driver. */
export const isLegacyContextHistoryReadable = Effect.fn("ContextHistory.validateLegacy")(function* (
  sql: SqlClient.SqlClient,
  sourceId: ContextHandoffId,
  itemCount: number,
  summaryOnly: boolean,
  recovery?: Map<string, boolean>,
) {
  const shape = yield* legacySourceShape(sql, sourceId);
  if (
    shape === undefined ||
    shape.summaryText !== 1 ||
    (summaryOnly ? shape.historyNull : shape.messagesArray) !== 1 ||
    shape.count !== itemCount
  )
    return false;
  const shared = yield* readSharedSource(sql, sourceId);
  if (shared && recovery && !(yield* verifyHistoryBody(sql, shared.summary_hash, recovery)))
    return false;
  if (summaryOnly) return true;
  if (shared !== undefined) {
    if (recovery) {
      let after = -1;
      for (;;) {
        const packed = yield* sql<{
          position: number;
          body_hash: Uint8Array;
        }>`SELECT m.position,m.body_hash
          FROM scient_handoff_shared_messages m JOIN scient_history_bodies b ON b.hash=m.body_hash
          WHERE m.source_id=${sourceId} AND m.position>${after} AND typeof(b.body)='blob'
          ORDER BY m.position LIMIT 128`;
        if (!packed.length) break;
        for (const message of packed) {
          if (!(yield* verifyHistoryBody(sql, message.body_hash, recovery))) return false;
          after = message.position;
        }
      }
    }
    // Bodies were decoded and verified before conversion; a missing body still fails here.
    const complete = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count
      FROM scient_handoff_shared_messages AS message
      JOIN scient_read_history_bodies AS body ON body.hash = message.body_hash
      WHERE message.source_id = ${sourceId}`;
    return complete[0]!.count === itemCount;
  }
  yield* indexLegacyContextHistory(sql, sourceId).pipe(sql.withTransaction);
  const count = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count
    FROM scient_handoff_legacy_messages WHERE source_id = ${sourceId}`;
  if (count[0]!.count !== itemCount) return false;
  let position = -1;
  while (true) {
    const rows = yield* sql<{ readonly position: number; readonly payload_json: string | null }>`
      WITH messages AS (
        SELECT position, metadata_json AS body FROM scient_handoff_legacy_messages
        WHERE source_id = ${sourceId} AND position > ${position}
        ORDER BY position LIMIT 128
      ), sized AS (
        SELECT *, SUM(octet_length(body)) OVER (ORDER BY position) AS batch_bytes FROM messages
      )
      SELECT position, CASE WHEN octet_length(body) <= 65536 THEN body ELSE NULL END AS payload_json
      FROM sized WHERE batch_bytes <= 262144 OR position = (SELECT MIN(position) FROM sized)
    `;
    if (rows.length === 0) return true;
    for (const row of rows) {
      if (
        row.payload_json === null ||
        (yield* Effect.exit(decodeMessage(row.payload_json)))._tag === "Failure"
      )
        return false;
    }
    position = rows.at(-1)!.position;
    yield* Effect.yieldNow;
  }
});

/** Moves one legacy source to shared bodies once its shape and messages verify. */
const shareLegacyContextHistory = Effect.fn("ContextHistory.shareLegacy")(function* (
  sql: SqlClient.SqlClient,
  sourceId: ContextHandoffId,
  between: Effect.Effect<void>,
) {
  const shape = yield* legacySourceShape(sql, sourceId);
  if (shape === undefined) return "skipped" as const;
  if (
    shape.historyNull !== 1 &&
    !(yield* isLegacyContextHistoryReadable(sql, sourceId, shape.count, false))
  )
    return "skipped" as const;
  const recorded = yield* sql<{ readonly shape_json: string | null }>`
    SELECT shape_json FROM scient_handoff_legacy_sources WHERE source_id = ${sourceId}`;
  return yield* convertLegacySourceToShared(
    sql,
    sourceId,
    shape,
    recorded[0]?.shape_json ?? encodeJson(shape),
    between,
  );
});

/** Background pass over every unconverted legacy source; `between` paces the work.
 * A source that fails or does not verify stays inline and is retried on a later pass. */
export const shareLegacyContextHistories = Effect.fn("ContextHistory.shareLegacyAll")(function* (
  sql: SqlClient.SqlClient,
  between: Effect.Effect<void>,
) {
  const counts = { converted: 0, skipped: 0, failed: 0, items: 0 };
  let after = "";
  while (true) {
    // Already shared sources count toward the scan budget too.
    const rows = yield* sql<{ readonly source_id: string; readonly candidate: number }>`
      SELECT source.source_id, NOT EXISTS (
        SELECT 1 FROM scient_handoff_shared_sources AS shared WHERE shared.source_id = source.source_id
      ) AS candidate FROM scient_handoff_legacy_sources AS source
      WHERE source.source_id > ${after}
      ORDER BY source.source_id LIMIT 128`.pipe(readOnly);
    if (rows.length === 0) break;
    for (const row of rows) {
      if (!row.candidate) continue;
      const result = yield* shareLegacyContextHistory(
        sql,
        ContextHandoffId.make(row.source_id),
        between,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not share archived context history", {
            sourceId: row.source_id,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      );
      if (result === "converted") counts.converted++;
      else if (result === "failed") counts.failed++;
      else if (result === "skipped") counts.skipped++;
      yield* between;
    }
    after = rows.at(-1)!.source_id;
    yield* between;
  }
  // Timeline items whose large summary equals their own converted source's summary.
  let afterItem = "";
  while (true) {
    const rows = yield* scanHandoffItemSummaries(sql, afterItem);
    if (rows.length === 0) return counts;
    for (const row of rows) {
      if (!row.candidate) continue;
      const result = yield* shareHandoffItemSummary(sql, row.turn_item_id).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not share a handoff item summary", {
            itemId: row.turn_item_id,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      );
      if (result === "converted") counts.items++;
      else if (result === "failed") counts.failed++;
      yield* between;
    }
    afterItem = rows.at(-1)!.turn_item_id;
    yield* between;
  }
});

/** Initial membership is committed with the handoff event; status updates carry only its ID.
 * Membership is written once: a replayed or repeated capture of the same source keeps it. */
const captureContextHistory = Effect.fn("ContextHistory.capture")(function* (
  sql: SqlClient.SqlClient,
  handoff: OrchestrationV2ContextHandoff,
) {
  const source = handoff.historySource;
  if (source?.entries === undefined) return;
  yield* Effect.gen(function* () {
    if (yield* hasHandoffHistory(sql, source.id)) return;
    const rows = yield* sql<HandoffHistoryRow>`
      WITH entries AS MATERIALIZED (
        SELECT CAST(key AS INTEGER) AS position,json_extract(value,'$.threadId') AS view_thread_id,
          json_extract(value,'$.itemId') AS source_item_id,json_extract(value,'$.runStatus') AS run_status,
          json_extract(value,'$.forkPosition') AS requested FROM json_each(${encodeJson(source.entries)})
      ), resolved AS MATERIALIZED (
        SELECT entries.*, (SELECT MIN(h.position) FROM scient_read_fork_history h
          WHERE h.thread_id=entries.view_thread_id AND h.source_item_id=entries.source_item_id
          AND (entries.requested IS NULL OR entries.requested=h.position)) AS fork_position
        FROM entries
      )
      SELECT ${source.id} AS source_id,position,view_thread_id,
        COALESCE((SELECT h.source_thread_id FROM scient_read_fork_history h
          WHERE h.thread_id=resolved.view_thread_id AND h.position=resolved.fork_position
          AND h.block_start=resolved.fork_position/32*32),view_thread_id) AS source_thread_id,
        source_item_id,fork_position,run_status,NULL AS body_id FROM resolved ORDER BY position
    `;
    yield* writeHandoffHistory(sql, rows);
  }).pipe(sql.withTransaction);
});

export const recordContextHistory = Effect.fn("ContextHistory.record")(function* (
  sql: SqlClient.SqlClient,
  event: Extract<OrchestrationV2DomainEvent, { type: "context-handoff.updated" }>,
) {
  const handoff = event.payload;
  yield* captureContextHistory(sql, handoff);
  if (handoff.historySource !== undefined) {
    yield* sql`INSERT OR IGNORE INTO scient_handoff_projection_sources (source_id) VALUES (${handoff.historySource.id})`;
    const { entries: _entries, ...source } = handoff.historySource;
    return { ...handoff, historySource: source };
  }
  const id = ContextHandoffId.make(`legacy-event:${event.id}`);
  // The body is copied, never referenced: event pruning deletes the event it came from.
  // The stored event text is preferred because it is the lossless original.
  yield* sql`
    INSERT OR IGNORE INTO scient_handoff_legacy_sources (source_id, event_id, payload_json)
    VALUES (${id},
      (SELECT event_id FROM orchestration_events WHERE event_id = ${event.id}),
      COALESCE((SELECT payload_json FROM orchestration_events WHERE event_id = ${event.id}),
        ${encodeHandoff(handoff)}))
  `;
  if (handoff.history === undefined)
    return {
      ...handoff,
      summaryText: "",
      historySource: { id, itemCount: 0, summaryOnly: true as const },
    };
  return {
    ...handoff,
    summaryText: "",
    history: { ...handoff.history, messages: [] },
    historySource: { id, itemCount: handoff.history.messages.length },
  };
});

export const freezeContextHistory = Effect.fn("ContextHistory.freeze")(function* (
  sql: SqlClient.SqlClient,
  event: OrchestrationV2DomainEvent,
) {
  if (event.type !== "turn-item.updated") return;
  yield* expandRangesShowing(sql, event.threadId, event.payload.id);
  yield* sql.batch(prepareContextHistoryFreeze(sql, event));
});

/** Freeze direct handoff references. Inherited ranges read the fork's frozen copy. */
export function prepareContextHistoryFreeze(
  sql: SqlClient.SqlClient,
  event: Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>,
) {
  const bodyId = `before:${event.id}`;
  return [
    sql`
    INSERT OR IGNORE INTO scient_handoff_frozen_items (body_id, item_json)
    SELECT ${bodyId}, item.payload_json FROM scient_read_turn_items AS item
    WHERE item.turn_item_id = ${event.payload.id} AND item.thread_id = ${event.threadId}
      AND EXISTS (SELECT 1 FROM scient_handoff_history AS history
        WHERE history.source_thread_id = ${event.threadId} AND history.source_item_id = ${event.payload.id}
          AND history.body_id IS NULL AND NOT EXISTS (
            SELECT 1 FROM scient_fork_frozen_items AS frozen
            WHERE frozen.thread_id = history.view_thread_id AND frozen.position = history.fork_position)
          AND EXISTS (SELECT 1 FROM scient_handoff_projection_sources AS projected WHERE projected.source_id = history.source_id))
  `,
    sql`
    UPDATE scient_handoff_history SET body_id = ${bodyId}
    WHERE source_thread_id = ${event.threadId} AND source_item_id = ${event.payload.id}
      AND body_id IS NULL AND EXISTS (SELECT 1 FROM scient_handoff_frozen_items WHERE body_id = ${bodyId})
      AND EXISTS (SELECT 1 FROM scient_handoff_projection_sources AS projected WHERE projected.source_id = scient_handoff_history.source_id)
  `,
  ];
}

/** Membership and kept bodies survive rebuild. Only the replay cursor resets:
 * a source cannot freeze an item until its capture event has been replayed. */
export const resetContextHistoryProjection = (sql: SqlClient.SqlClient) =>
  sql`DELETE FROM scient_handoff_projection_sources`;

export class ContextHistoryReadError extends Schema.TaggedError<ContextHistoryReadError>()(
  "ContextHistoryReadError",
  { sourceId: ContextHandoffId, detail: Schema.String },
) {}

/** Body materialization has a separate limit from the receiving context. SQL
 * discards fields the historical formatter never uses before measuring that limit;
 * a user message keeps reply and thread pointers. Read captures separately after admission. */
const contextItemSql = (
  sql: SqlClient.SqlClient,
  payload: import("effect/sql/Statement").Fragment,
  viewThreadId: import("effect/sql/Statement").Fragment,
) => sql`
  CASE json_extract(${payload}, '$.type')
    ${handoffReferenceCasesSql(sql, payload, viewThreadId)}
    WHEN 'file_change' THEN json_remove(${payload}, '$.diffStr', '$.oldStr', '$.newStr')
    WHEN 'user_message' THEN CASE
      WHEN EXISTS (
        SELECT 1 FROM json_each(${payload}, '$.context.records')
        WHERE json_extract(value, '$.kind') IN ('response', 'thread')
      )
      THEN json_set(${payload}, '$.context.records', json((
        SELECT json_group_array(json(value)) FROM json_each(${payload}, '$.context.records')
        WHERE json_extract(value, '$.kind') IN ('response', 'thread')
      )))
      ELSE json_remove(${payload}, '$.context') END
    WHEN 'assistant_message' THEN json_remove(${payload}, '$.context')
    ELSE ${payload} END
`;

// Messages stored before upstream's usage-limit resume mark lack it. While the source
// thread's records remain, its turn item and run still show an automatic resume: the run
// continues a limited run and was started by this very message. Both are primary-key reads.
const storedResumeSql = (
  sql: SqlClient.SqlClient,
  itemId: import("effect/sql/Statement").Fragment,
) => sql`EXISTS (
  SELECT 1 FROM orchestration_v2_projection_turn_items AS item
  JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
  WHERE item.turn_item_id = ${itemId} AND item.type = 'user_message'
    AND json_extract(run.payload_json, '$.usageLimitContinuationOfRunId') IS NOT NULL
    AND json_extract(run.payload_json, '$.userMessageId') = json_extract(item.payload_json, '$.messageId')
)`;

// Selection order also needs upstream's bare /compact mark before any body is read: that prompt
// carries no instruction, so it must not take the latest instruction's place. As in delivery, a
// stored message without the mark may have lost its attachments, so it stays an instruction.
const isCompactionTextSql = (
  sql: SqlClient.SqlClient,
  text: import("effect/sql/Statement").Fragment,
) => sql`lower(trim(${text}, ${JAVASCRIPT_TRIM_WHITESPACE})) = ${IDLE_COMPACTION_TEXT}`;

// Older snapshots carry item IDs without positions. For a fork with a reset,
// suppress every ID that appears on the excluded side, including ambiguous
// duplicates. Local items outside the inherited list remain eligible.
const clearedForkItems = Effect.fn("ContextHistory.clearedForkItems")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const cut = yield* readForkContext(sql, threadId);
  const cleared = new Set<string>();
  if (cut.start === 0 && cut.excluded.length === 0) return cleared;
  const rows = yield* sql<{ source_item_id: string }>`
    SELECT source_item_id FROM scient_read_fork_history
    WHERE thread_id=${threadId} AND (position<${cut.start}
      OR position IN (SELECT value FROM json_each(${encodeJson(cut.excluded)})))`;
  for (const row of rows) cleared.add(row.source_item_id);
  return cleared;
});

const contextCandidates = Effect.fn("ContextHistory.candidates")(function* (
  sql: SqlClient.SqlClient,
  handoff: OrchestrationV2ContextHandoff,
  budget: number,
) {
  const source = handoff.historySource;
  if (source?.summaryOnly === true) return [];
  if (source === undefined) {
    const cleared = yield* clearedForkItems(sql, handoff.threadId);
    return (handoff.history?.messages ?? [])
      .filter((message) => !cleared.has(message.itemId))
      .map((message) => ({
        itemId: message.itemId,
        kind: message.kind,
        role: message.role,
        minimumBytes: Buffer.byteLength(message.text),
        ...(message.automatedPrompt ? { automatedPrompt: true } : {}),
        ...(message.usageLimitResume ? { usageLimitResume: true } : {}),
        ...(message.compactionCommand === true ? { compactionCommand: true } : {}),
        read: () => Effect.succeed(message as OrchestrationV2HistoricalMessage | null),
      }));
  }
  const legacy = yield* sql<{ readonly messages_indexed: number }>`
    SELECT messages_indexed FROM scient_handoff_legacy_sources WHERE source_id = ${source.id}
  `;
  const readLimit = Math.max(128_000, budget * 2);
  if (legacy.length > 0) {
    if (!(yield* isLegacyContextHistoryReadable(sql, source.id, source.itemCount, false)))
      return yield* new ContextHistoryReadError({
        sourceId: source.id,
        detail: "Legacy context history is malformed.",
      });
    const shared = (yield* readSharedSource(sql, source.id)) !== undefined;
    const index = yield* sql<{
      readonly position: number;
      readonly bytes: number;
      readonly raw_bytes: number;
      readonly item_id: string;
      readonly kind: string | null;
      readonly usage_limit_resume: number | null;
      readonly automated_prompt: number | null;
      readonly compaction_command: number | null;
    }>`${
      // Selection order needs upstream's usage-limit resume mark before any body is read.
      // SummaryFrames never packs a marked body. An unmarked user message, including a
      // packed one, was stored before the mark, so its source records decide.
      shared
        ? sql`SELECT message.position, message.text_bytes AS bytes, body.bytes AS raw_bytes,
            message.item_id, CASE WHEN typeof(body.body)='text' THEN json_extract(body.body, '$.kind')
              ELSE (SELECT message_kind FROM scient_history_frames WHERE hash=body.hash AND offset=0) END AS kind,
            CASE WHEN typeof(body.body)='text' THEN json_extract(body.body, '$.automatedPrompt') END AS automated_prompt,
            CASE WHEN typeof(body.body)='text' AND json_extract(body.body, '$.usageLimitResume') = 1
              THEN 1 WHEN message.role = 'user' AND ${storedResumeSql(sql, sql`message.item_id`)}
              THEN 1 ELSE 0 END AS usage_limit_resume,
            CASE WHEN typeof(body.body)='text' AND json_extract(body.body, '$.compactionCommand') = 1
              THEN 1 ELSE 0 END AS compaction_command
          FROM scient_handoff_shared_messages AS message
          JOIN scient_history_bodies AS body ON body.hash = message.body_hash
          WHERE message.source_id = ${source.id} ORDER BY message.position`
        : sql`SELECT position, text_bytes AS bytes, octet_length(payload_json) AS raw_bytes, item_id,
            json_extract(payload_json, '$.kind') AS kind,
            json_extract(payload_json, '$.automatedPrompt') AS automated_prompt,
            CASE WHEN json_extract(payload_json, '$.usageLimitResume') = 1 THEN 1
              WHEN role = 'user' AND ${storedResumeSql(sql, sql`item_id`)} THEN 1
              ELSE 0 END AS usage_limit_resume,
            CASE WHEN json_extract(payload_json, '$.compactionCommand') = 1 THEN 1
              ELSE 0 END AS compaction_command
          FROM scient_handoff_legacy_messages WHERE source_id = ${source.id} ORDER BY position`
    }`;
    if (index.length !== source.itemCount)
      return yield* new ContextHistoryReadError({
        sourceId: source.id,
        detail: "Legacy context history membership is incomplete.",
      });
    const cleared = yield* clearedForkItems(sql, handoff.threadId);
    return index
      .filter((row) => !cleared.has(row.item_id))
      .map((row) => ({
        itemId: row.item_id,
        kind: row.kind ?? "",
        ...(row.usage_limit_resume === 1 ? { usageLimitResume: true } : {}),
        ...(row.automated_prompt === 1 ? { automatedPrompt: true } : {}),
        ...(row.compaction_command === 1 ? { compactionCommand: true } : {}),
        minimumBytes: row.bytes,
        read: Effect.fn("ContextHistorySource.read")(function* () {
          if (row.raw_bytes > readLimit) return null;
          const body = yield* sql<{ readonly payload_json: string }>`${
            shared
              ? sql`SELECT body.body AS payload_json FROM scient_handoff_shared_messages AS message
                JOIN scient_read_history_bodies AS body ON body.hash = message.body_hash
                WHERE message.source_id = ${source.id} AND message.position = ${row.position}`
              : sql`SELECT payload_json FROM scient_handoff_legacy_messages
                WHERE source_id = ${source.id} AND position = ${row.position}`
          }`;
          return yield* decodeMessage(body[0]!.payload_json);
        }),
      }));
  }
  const payload = sql`COALESCE(frozen.item_json, body.item_json, item.payload_json)`;
  // A fork presents inherited messages with its own thread and null run IDs.
  // Only count text for kinds whose formatter can append but never truncate it.
  const index = yield* sql<CapturedItem>`
    SELECT history.source_thread_id, history.source_item_id, history.view_thread_id,
      history.fork_position, history.body_id, history.run_status,
      COALESCE(json_extract(${payload}, '$.type'), '') AS kind,
      CASE WHEN json_extract(${payload}, '$.type') IN ('user_message','assistant_message')
        THEN octet_length(json_quote(json_extract(${payload}, '$.text'))) - 2
        ELSE 0 END
      + CASE WHEN history.fork_position IS NOT NULL AND json_extract(${payload}, '$.threadId') <> history.view_thread_id
        THEN octet_length(history.view_thread_id) + octet_length('imported') + octet_length('none')
        ELSE octet_length(json_extract(${payload}, '$.threadId'))
          + octet_length(COALESCE(json_extract(${payload}, '$.runId'), 'imported'))
          + octet_length(COALESCE(json_extract(${payload}, '$.providerThreadId'), 'none'))
        END
      + octet_length(json_extract(${payload}, '$.status')) AS minimum_bytes,
      CASE WHEN json_extract(${payload}, '$.type') = 'user_message'
        AND (json_extract(${payload}, '$.createdBy') IS NOT 'user'
          OR json_extract(${payload}, '$.scheduledTaskId') IS NOT NULL)
        THEN 1 ELSE 0 END AS automated_prompt,
      -- Upstream marks a run's own message when the run resumes after a usage limit. Those run
      -- fields never change, so delivery reads them instead of storing a copy. A run status
      -- means the run was known at capture, which is when upstream marks the message. Fork
      -- merge-backs were once captured without their runs, and a capture is never rewritten.
      CASE WHEN (history.run_status IS NOT NULL OR ${handoff.strategy} = 'fork_delta_summary')
        AND json_extract(${payload}, '$.type') = 'user_message'
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.run_id = json_extract(${payload}, '$.runId')
          AND json_extract(run.payload_json, '$.usageLimitContinuationOfRunId') IS NOT NULL
          AND json_extract(run.payload_json, '$.userMessageId') = json_extract(${payload}, '$.messageId'))
        THEN 1 ELSE 0 END AS usage_limit_resume,
      CASE WHEN json_extract(${payload}, '$.type') = 'user_message'
        AND json_array_length(${payload}, '$.context.records') > 0
        THEN 1 ELSE 0 END AS has_context,
      -- Mirrors historicalMessage: a /compact sent with files is an ordinary prompt.
      CASE WHEN json_extract(${payload}, '$.type') = 'user_message'
        AND ${isCompactionTextSql(sql, sql`json_extract(${payload}, '$.text')`)}
        AND COALESCE(json_array_length(${payload}, '$.attachments'), 0) = 0
        THEN 1 ELSE 0 END AS compaction_command,
      CASE WHEN frozen.item_json IS NULL AND body.item_json IS NULL AND item.scient_packed IS NOT NULL
        THEN (
          -- The correlated subquery decodes just this row once. SQLite otherwise
          -- inlines the read view for every type and length expression.
          SELECT CASE WHEN item.type IN ('command_execution','dynamic_tool')
            AND json_valid(item.payload_json) AND json_valid(decoded.payload)
            AND item.type = json_extract(item.payload_json, '$.type')
            AND item.type = json_extract(decoded.payload, '$.type')
            THEN octet_length(${contextItemSql(sql, sql`decoded.payload`, sql`history.view_thread_id`)}) END
          FROM (SELECT CAST(scient_unpack_v1(item.scient_packed) AS TEXT) AS payload LIMIT -1 OFFSET 0) AS decoded
        )
        ELSE octet_length(${contextItemSql(sql, payload, sql`history.view_thread_id`)})
      END AS bytes
    FROM (${handoffHistoryRowsSql(sql, sql`${source.id}`)}) AS history
    LEFT JOIN scient_handoff_frozen_items AS body ON body.body_id = history.body_id
    LEFT JOIN scient_fork_frozen_items AS frozen
      ON frozen.thread_id = history.view_thread_id AND frozen.position = history.fork_position
    LEFT JOIN orchestration_v2_projection_turn_items AS item
      ON item.turn_item_id = history.source_item_id AND item.thread_id = history.source_thread_id
    ORDER BY history.position
  `;
  if (index.length !== source.itemCount || index.some((row) => row.bytes === null))
    return yield* new ContextHistoryReadError({
      sourceId: source.id,
      detail: "Context history membership or its body is missing or inconsistent.",
    });
  // A pending delivery may have been captured by a version that included
  // pre-clear rows. Verify the entire snapshot first, then restrict delivery.
  const filters = new Map<string, ReturnType<typeof forkContextFilter>>();
  for (const row of index) {
    if (row.fork_position !== null && !filters.has(row.view_thread_id)) {
      const boundary = yield* readForkContext(sql, ThreadId.make(row.view_thread_id));
      filters.set(row.view_thread_id, forkContextFilter(boundary));
    }
  }
  const visible = index.filter(
    (row) => row.fork_position === null || filters.get(row.view_thread_id)?.(row.fork_position),
  );
  return visible.map((row) => ({
    itemId: row.source_item_id,
    kind: row.kind,
    role:
      row.kind === "user_message" || row.kind === "user_input_request"
        ? ("user" as const)
        : ("assistant" as const),
    runStatus: row.run_status,
    ...(row.usage_limit_resume === 1 ? { usageLimitResume: true } : {}),
    ...(row.automated_prompt === 1 ? { automatedPrompt: true } : {}),
    ...(row.compaction_command === 1 ? { compactionCommand: true } : {}),
    minimumBytes: row.minimum_bytes ?? 0,
    row,
  }));
});

interface CapturedItem {
  readonly minimum_bytes: number | null;
  readonly source_thread_id: string;
  readonly source_item_id: string;
  readonly kind: string;
  readonly view_thread_id: string;
  readonly fork_position: number | null;
  readonly body_id: string | null;
  readonly run_status: string | null;
  readonly usage_limit_resume: number;
  readonly automated_prompt: number;
  readonly compaction_command: number;
  readonly has_context: number;
  readonly bytes: number | null;
}

const PAGE_ITEMS = 64;
const PAGE_BYTES = 512 * 1024;

// The index and these lookups share one snapshot. Use the resolved addresses
// directly, even when selection jumps between forks or overlapping handoffs.
const readCapturedPage = (
  sql: SqlClient.SqlClient,
  page: ReadonlyArray<{ readonly row: CapturedItem }>,
  includeContext = false,
) => sql<{ readonly payload_json: string }>`
  SELECT ${includeContext ? sql`payload` : contextItemSql(sql, sql`payload`, sql`view_thread_id`)} AS payload_json
  FROM (
    SELECT requested.key AS position, COALESCE(frozen.item_json, body.item_json, item.payload_json) AS payload,
      json_extract(requested.value, '$.view_thread_id') AS view_thread_id
    FROM json_each(${encodeJson(page.map(({ row }) => row))}) AS requested
    LEFT JOIN scient_handoff_frozen_items AS body
      ON body.body_id = json_extract(requested.value, '$.body_id')
    LEFT JOIN scient_fork_frozen_items AS frozen
      ON frozen.thread_id = json_extract(requested.value, '$.view_thread_id')
      AND frozen.position = json_extract(requested.value, '$.fork_position')
    LEFT JOIN scient_read_turn_items AS item
      ON item.turn_item_id = json_extract(requested.value, '$.source_item_id')
      AND item.thread_id = json_extract(requested.value, '$.source_thread_id')
    -- Prevent SQLite from inlining a packed decode into every reference field.
    LIMIT -1 OFFSET 0
  ) ORDER BY position
`;

const capturedMessage = Effect.fn("ContextHistorySource.read")(function* (
  row: CapturedItem,
  payload: string,
  attachmentsDir: string | undefined,
) {
  const original = yield* decodeTurnItemRow(payload);
  const item =
    row.fork_position === null || original.threadId === row.view_thread_id
      ? original
      : presentInheritedItem(original, row.fork_position, ThreadId.make(row.view_thread_id));
  const message = historicalMessage(limitCommandOutput(withContextSources(item, attachmentsDir)));
  return message === null
    ? null
    : {
        ...message,
        ...(row.run_status === null ? {} : { runStatus: row.run_status }),
        ...(row.usage_limit_resume === 1 ? { usageLimitResume: true } : {}),
      };
});

const readContextSummaryPage = Effect.fn("ContextHistory.readSummaryPage")(function* <E = never>(
  sql: SqlClient.SqlClient,
  sourceId: ContextHandoffId,
  offset: number,
  maxChars: number,
  onPage?: (text: string) => Effect.Effect<void, E>,
) {
  const shared = yield* readSharedSource(sql, sourceId);
  if (shared !== undefined)
    return yield* readJsonStringFieldPage<E | ContextHistoryReadError | SqlError.SqlError>({
      field: SHARED_SUMMARY_FIELD,
      alignedFrames: true,
      offset,
      maxChars,
      ...(onPage === undefined ? {} : { onPage }),
      read: Effect.fn("ContextHistorySource.readShared")(function* (byteOffset, length) {
        const rows = yield* sql<{ readonly chunk: Uint8Array }>`
          SELECT ${summaryChunkSql(sql, byteOffset, length)} AS chunk
          FROM scient_history_bodies WHERE hash = ${shared.summary_hash}`;
        if (rows[0] === undefined)
          return yield* new ContextHistoryReadError({
            sourceId,
            detail: "The shared summary body is missing.",
          });
        return rows[0].chunk;
      }),
    });
  return yield* readJsonStringFieldPage<E | ContextHistoryReadError | SqlError.SqlError>({
    field: "summaryText",
    offset,
    maxChars,
    ...(onPage === undefined ? {} : { onPage }),
    read: Effect.fn("ContextHistorySource.read")(function* (byteOffset, length) {
      const rows = yield* sql<{ readonly chunk: Uint8Array }>`
        SELECT substr(CAST(COALESCE(source.payload_json, event.payload_json) AS BLOB),
          ${byteOffset + 1}, ${length}) AS chunk FROM scient_handoff_legacy_sources AS source
        LEFT JOIN orchestration_events AS event ON event.event_id = source.event_id
        WHERE source.source_id = ${sourceId}
      `;
      if (rows[0] === undefined)
        return yield* new ContextHistoryReadError({
          sourceId,
          detail: "The legacy summary source is missing.",
        });
      return rows[0].chunk;
    }),
  });
});

/** One shared allowance across all pending handoffs. Only selected messages
 * and one bounded page of candidate bodies remain live. */
const selectCapturedContextHistory = Effect.fn("ContextHistory.selectCaptured")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
    readonly coverage: string;
    readonly budget: number;
    readonly alreadyDeliveredItemIds: ReadonlySet<string>;
    readonly attachmentsDir?: string;
  },
) {
  let coverage = input.coverage;
  for (const handoff of input.handoffs) {
    if (handoff.historySource?.summaryOnly !== true || input.budget <= 0) continue;
    const sourceId = handoff.historySource.id;
    if (!(yield* isLegacyContextHistoryReadable(sql, sourceId, 0, true)))
      return yield* new ContextHistoryReadError({
        sourceId,
        detail: "Legacy context summary is malformed or missing.",
      });
    // A summary has no item boundaries, so its pre-reset text cannot be separated.
    // The original is still available through an explicit summary read.
    const cut = yield* readForkContext(sql, handoff.threadId);
    if (cut.start > 0 || cut.excluded.length > 0) continue;
    const summary = yield* readContextSummaryPage(sql, sourceId, 0, Math.floor(input.budget));
    // Upstream's thread reader cannot return this text, so name the reader that can.
    const pointer = `Saved summary omitted. Read it with scient_handoff_summary_read({threadId:"${handoff.threadId}",contextHandoffId:"${handoff.id}"}), then textOffset=nextTextOffset until null.`;
    const fits = (text: string) => historyCost([], `${coverage}\n${text}`) + 512 <= input.budget;
    const quoted = quoteSlashCommands(summary.text);
    if (summary.nextTextOffset === null && fits(quoted)) coverage += `\n${quoted}`;
    else if (fits(pointer)) coverage += `\n${pointer}`;
  }
  const groups = yield* Effect.forEach(input.handoffs, (handoff) =>
    contextCandidates(sql, handoff, input.budget),
  );
  const itemIdsByHandoff = new Map(
    input.handoffs.map(
      (handoff, at) =>
        [handoff.id, new Set(groups[at]!.map((candidate) => candidate.itemId))] as const,
    ),
  );
  const seen = new Set(input.alreadyDeliveredItemIds);
  const candidates = groups.flat().filter((candidate) => {
    if (seen.has(candidate.itemId)) return false;
    seen.add(candidate.itemId);
    return true;
  });
  const selection = createHistorySelection({
    messages: candidates,
    coverage,
    budget: input.budget,
    omittedItems: input.handoffs.reduce(
      (sum, handoff) => sum + (handoff.history?.omittedItems ?? 0),
      0,
    ),
    omittedItemIds: input.handoffs.flatMap((handoff) => handoff.history?.omittedItemIds ?? []),
  });
  const page: Array<{ index: number; row: CapturedItem }> = [];
  let bytes = 0;
  const readLimit = Math.max(128_000, input.budget * 2);
  const commented: Array<number> = [];
  const admit = (index: number, message: OrchestrationV2HistoricalMessage | null) => {
    if (message === null) return false;
    const { attachedComments, attachedExcerpts, ...body } = message;
    if (!selection.tryAdd(index, { ...body, text: quoteSlashCommands(body.text) })) return false;
    if (
      attachedComments !== undefined ||
      attachedExcerpts !== undefined ||
      (body.kind === "user_message" && body.text.includes("](t3-context:"))
    )
      commented.push(index);
    return true;
  };
  // Comments take precedence over every excerpt in their batch. Keep only addresses between
  // passes: the captures for a single selected message can be larger than the whole budget.
  const readAttached = Effect.fn("ContextHistory.readAttached")(function* (index: number) {
    const candidate = candidates[index]!;
    if (!("row" in candidate)) return (yield* candidate.read()) ?? undefined;
    const rows = yield* readCapturedPage(sql, [candidate], true);
    const item = yield* decodeTurnItemRow(rows[0]!.payload_json);
    return attachedContext(item, Math.floor(input.budget / 8));
  });
  const flush = Effect.gen(function* () {
    if (page.length === 0) return;
    const bodies = yield* readCapturedPage(sql, page);
    for (const [offset, { index, row }] of page.entries()) {
      if (!selection.canRead(candidates[index]!)) continue;
      const message = yield* capturedMessage(
        row,
        bodies[offset]!.payload_json,
        input.attachmentsDir,
      );
      admit(index, message);
    }
    page.length = 0;
    bytes = 0;
    yield* Effect.yieldNow;
  });
  // Keep a single read page across priority groups when there are no captures to price.
  const batches = candidates.some((candidate) =>
    "row" in candidate ? candidate.row.has_context === 1 : true,
  )
    ? selection.batches
    : [selection.batches.flat()];
  for (const batch of batches) {
    for (const index of batch) {
      const candidate = candidates[index]!;
      if (!selection.canRead()) break;
      if ("row" in candidate) {
        const size = candidate.row.bytes!;
        if (size > readLimit || !selection.canRead(candidate)) continue;
        // Larger eligible items retain the existing single-item limit.
        if (bytes + size > PAGE_BYTES && page.length > 0) {
          yield* flush;
          if (!selection.canRead(candidate)) continue;
        }
        page.push({ index, row: candidate.row });
        bytes += size;
        if (page.length === PAGE_ITEMS || bytes >= PAGE_BYTES) yield* flush;
      } else {
        // Inline and legacy messages participate in the same selection order.
        yield* flush;
        if (selection.canRead(candidate) && admit(index, yield* candidate.read()))
          yield* Effect.yieldNow;
      }
    }
    yield* flush;
    const excerpts: Array<number> = [];
    for (const index of commented.splice(0)) {
      const context = yield* readAttached(index);
      if (context?.attachedComments !== undefined) {
        const attachedComments = quoteSlashCommands(context.attachedComments);
        if (!selection.expand(index, { attachedComments }, attachedComments)) continue;
      }
      if (context?.attachedExcerpts !== undefined) excerpts.push(index);
    }
    for (const index of excerpts) {
      const context = yield* readAttached(index);
      if (context?.attachedExcerpts === undefined) continue;
      const attachedExcerpts = quoteSlashCommands(context.attachedExcerpts);
      selection.expand(index, { attachedExcerpts }, attachedExcerpts);
    }
  }
  return { ...selection.finish(), itemIdsByHandoff };
});

type CapturedContextHistorySelection = Effect.Success<
  ReturnType<typeof selectCapturedContextHistory>
>;

// Rollback signal only: the selection never leaves this module or gets encoded.
class UncommittedContextHistorySelection extends Schema.TaggedError<UncommittedContextHistorySelection>()(
  "UncommittedContextHistorySelection",
  {
    selected: Schema.declare((_: unknown): _ is CapturedContextHistorySelection => true),
  },
) {}

/** A plan whose handoff event is not committed yet (a fit check before a start)
 * reads its membership from a capture that is rolled back after selection. */
const selectWithWriter = Effect.fn("ContextHistory.selectWithWriter")(function* (
  sql: SqlClient.SqlClient,
  input: Parameters<typeof selectCapturedContextHistory>[1],
) {
  const uncommitted: Array<OrchestrationV2ContextHandoff> = [];
  for (const handoff of input.handoffs) {
    const source = handoff.historySource;
    if (source?.entries === undefined || source.entries.length === 0) continue;
    if (!(yield* hasHandoffHistory(sql, source.id))) uncommitted.push(handoff);
  }
  if (uncommitted.length === 0) return yield* selectCapturedContextHistory(sql, input);
  return yield* Effect.gen(function* () {
    for (const handoff of uncommitted) yield* captureContextHistory(sql, handoff);
    const selected = yield* selectCapturedContextHistory(sql, input);
    return yield* new UncommittedContextHistorySelection({ selected });
  }).pipe(
    sql.withTransaction,
    Effect.catchTags({
      UncommittedContextHistorySelection: ({ selected }) => Effect.succeed(selected),
    }),
  );
});

/** Keep membership and body reads on one snapshot. Unconverted legacy sources
 * may need indexing and provisional captures need temporary writes. Recheck
 * membership on the writer in case the source was committed while waiting. */
export const selectContextHistory = Effect.fn("ContextHistory.select")(function* (
  sql: SqlClient.SqlClient,
  input: Parameters<typeof selectCapturedContextHistory>[1],
) {
  const selected = yield* Effect.gen(function* () {
    for (const { historySource: source } of input.handoffs) {
      if (!source) continue;
      if (source.entries?.length && !(yield* hasHandoffHistory(sql, source.id))) return;
      const unconverted = yield* sql`
        SELECT 1 FROM scient_handoff_legacy_sources AS legacy
        WHERE legacy.source_id = ${source.id} AND NOT EXISTS (
          SELECT 1 FROM scient_handoff_shared_sources WHERE source_id = legacy.source_id)`;
      if (unconverted.length > 0) return;
    }
    return yield* selectCapturedContextHistory(sql, input);
  }).pipe(sql.withTransaction, readOnly);
  if (selected !== undefined) return selected;
  return yield* selectWithWriter(sql, input).pipe(sql.withTransaction);
});

/** The requesting thread must own the handoff or retain its frozen timeline identity.
 * An inherited summary is read from that frozen version, never a moving parent. */
export const readContextHandoffSummary = Effect.fn("ContextHistory.readHandoffSummary")(function* <
  E = never,
>(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  offset: number,
  maxChars: number,
  consume?: (text: string) => Effect.Effect<void, E>,
) {
  const rows = yield* sql<{ readonly payload_json: string }>`
          SELECT ${handoffMetadataSql(sql, sql`context.payload_json`, sql`'legacy-projection:' || context.context_handoff_id`, sql`context.header_json`)} AS payload_json
          FROM scient_read_context_handoffs AS context
          WHERE context.context_handoff_id = ${handoffId} AND (context.thread_id = ${threadId} OR EXISTS (
            SELECT 1 FROM scient_read_fork_history AS history
            LEFT JOIN scient_fork_frozen_items AS frozen ON frozen.thread_id = history.thread_id AND frozen.position = history.position
            LEFT JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = history.source_item_id
            WHERE history.thread_id = ${threadId} AND history.item_type = 'handoff'
AND json_extract(COALESCE(frozen.item_json, item.payload_json), '$.contextHandoffId') = ${handoffId}
          )) LIMIT 1
        `;
  if (rows[0] === undefined) return null;
  const handoff = yield* decodeHandoff(rows[0].payload_json);
  if (consume !== undefined && maxChars <= 0)
    return yield* new ContextHistoryReadError({
      sourceId: handoffId,
      detail: "Streaming pages must have positive length.",
    });
  if (handoff.threadId !== threadId) {
    const inherited = yield* sql<{
      readonly position: number;
      readonly bytes: number;
      readonly body_hash: string | null;
    }>`
    SELECT history.position,
      json_extract(COALESCE(frozen.item_json, item.payload_json), ${`$.${HANDOFF_ITEM_SUMMARY_BODY_FIELD}`}) AS body_hash,
      COALESCE((SELECT s.summary_bytes FROM scient_handoff_shared_sources s WHERE s.summary_hash=unhex(json_extract(
          COALESCE(frozen.item_json, item.payload_json), ${`$.${HANDOFF_ITEM_SUMMARY_BODY_FIELD}`})) LIMIT 1),
        (SELECT octet_length(json_extract(body.body, ${`$.${SHARED_SUMMARY_FIELD}`}))
        FROM scient_read_history_bodies AS body WHERE body.hash = unhex(json_extract(
          COALESCE(frozen.item_json, item.payload_json), ${`$.${HANDOFF_ITEM_SUMMARY_BODY_FIELD}`}))),
        octet_length(json_extract(COALESCE(frozen.item_json, item.payload_json), '$.summary'))) AS bytes
    FROM scient_read_fork_history AS history
    LEFT JOIN scient_fork_frozen_items AS frozen ON frozen.thread_id = history.thread_id AND frozen.position = history.position
    LEFT JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = history.source_item_id
    WHERE history.thread_id = ${threadId} AND history.item_type = 'handoff'
      AND json_extract(COALESCE(frozen.item_json, item.payload_json), '$.contextHandoffId') = ${handoffId}
      AND json_type(COALESCE(frozen.item_json, item.payload_json), '$.summary') = 'text'
    ORDER BY history.position LIMIT 1
  `;
    if (inherited[0] !== undefined) {
      const saved = inherited[0];
      // A shared summary is read whole from its body; the inline field keeps only a prefix.
      if (saved.body_hash !== null)
        return {
          handoff,
          textBytes: saved.bytes,
          ...(yield* readJsonStringFieldPage<E | ContextHistoryReadError | SqlError.SqlError>({
            field: SHARED_SUMMARY_FIELD,
            alignedFrames: true,
            offset,
            maxChars,
            ...(consume === undefined ? {} : { onPage: consume }),
            read: Effect.fn("ContextHistorySource.readSharedItemSummary")(
              function* (byteOffset, length) {
                const rows = yield* sql<{ readonly chunk: Uint8Array }>`
                  SELECT ${summaryChunkSql(sql, byteOffset, length)} AS chunk
                  FROM scient_history_bodies WHERE hash = unhex(${saved.body_hash})`;
                if (rows[0] === undefined)
                  return yield* new ContextHistoryReadError({
                    sourceId: handoffId,
                    detail: "The shared handoff summary body is missing.",
                  });
                return rows[0].chunk;
              },
            ),
          })),
        };
      return {
        handoff,
        textBytes: saved.bytes,
        ...(yield* readJsonStringFieldPage<E | ContextHistoryReadError | SqlError.SqlError>({
          field: "summary",
          offset,
          maxChars,
          ...(consume === undefined ? {} : { onPage: consume }),
          read: (byteOffset, length) =>
            sql<{ readonly chunk: Uint8Array }>`
          SELECT substr(CAST(COALESCE(frozen.item_json, item.payload_json) AS BLOB), ${byteOffset + 1}, ${length}) AS chunk
          FROM scient_read_fork_history AS history
          LEFT JOIN scient_fork_frozen_items AS frozen ON frozen.thread_id = history.thread_id AND frozen.position = history.position
          LEFT JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = history.source_item_id
          WHERE history.thread_id = ${threadId} AND history.position = ${saved.position}`.pipe(
              Effect.map((parts) => parts[0]!.chunk),
            ),
        })),
      };
    }
  }
  const source = handoff.historySource;
  const legacy =
    source === undefined
      ? []
      : yield* sql`
          SELECT 1 FROM scient_handoff_legacy_sources WHERE source_id = ${source.id}
        `;
  const shared = source === undefined ? undefined : yield* readSharedSource(sql, source.id);
  if (source !== undefined && shared !== undefined)
    return {
      handoff,
      textBytes: shared.summary_bytes,
      ...(yield* readContextSummaryPage(sql, source.id, offset, maxChars, consume)),
    };
  if (source !== undefined && legacy.length > 0)
    return {
      handoff,
      textBytes: (yield* sql<{ readonly bytes: number }>`
      SELECT octet_length(json_extract(COALESCE(source.payload_json, event.payload_json), '$.summaryText')) AS bytes
      FROM scient_handoff_legacy_sources AS source
      LEFT JOIN orchestration_events AS event ON event.event_id = source.event_id
      WHERE source.source_id = ${source.id}`)[0]!.bytes,
      ...(yield* readContextSummaryPage(sql, source.id, offset, maxChars, consume)),
    };
  const text = handoff.summaryText || handoff.history?.coverage || "";
  if (consume !== undefined) {
    for (let at = offset; at < text.length; at += maxChars)
      yield* consume(text.slice(at, at + maxChars));
  }
  return {
    handoff,
    textBytes: Buffer.byteLength(text),
    text: text.slice(offset, offset + maxChars),
    nextTextOffset: text.length > offset + maxChars ? offset + maxChars : null,
  };
});
