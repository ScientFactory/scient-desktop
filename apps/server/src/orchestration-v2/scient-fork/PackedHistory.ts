// oxlint-disable effecttsgo/node-builtin-import -- lossless SQLite history frames, encoded off the writer.
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME } from "../legacy/HistoricalSystemMessage.ts";
import { HISTORY_FRAME_BYTES, readOnly } from "@t3tools/shared/nodeSqliteClient";

class FrameError extends Schema.TaggedError<FrameError>()("FrameError", {
  cause: Schema.Unknown,
}) {}
const compress = NodeUtil.promisify(NodeZlib.zstdCompress);
const decompress = NodeUtil.promisify(NodeZlib.zstdDecompress);
const MiB = 1024 * 1024;
const MAX_BYTES = 4 * MiB;
const MAX_HANDOFF_BYTES = 8 * MiB;
const PAGE = 128;

// The decoder in scientSqliteHistory runs on each SQLite connection. Verify the codec before
// publication, then check the exact stored version again under the writer lock.
export const packFrame = (raw: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      if (raw.length === 0 || raw.length > MAX_BYTES)
        throw new FrameError({ cause: "Invalid frame size" });
      const encoded = await compress(raw, {
        params: { [NodeZlib.constants.ZSTD_c_compressionLevel]: 3 },
      });
      const roundTrip = await decompress(encoded, { maxOutputLength: raw.length });
      if (!roundTrip.equals(raw)) throw new FrameError({ cause: "History did not round trip" });
      return Buffer.concat([
        Buffer.from([1, raw.length >>> 24, raw.length >>> 16, raw.length >>> 8, raw.length]),
        NodeCrypto.createHash("sha256").update(raw).digest(),
        encoded,
      ]);
    },
    catch: (cause) => new FrameError({ cause }),
  });

// Build the envelope off the writer. A receipt over 4 MiB owns a page to itself,
// so neither the payload nor its cursor can become visible a frame at a time.
const packHandoff = Effect.fn("PackedHistory.handoff")(function* (raw: Uint8Array) {
  const records: Buffer[] = [];
  const hash = NodeCrypto.createHash("sha256");
  for (let offset = 0; offset < raw.length; offset += HISTORY_FRAME_BYTES) {
    const frame = yield* packFrame(raw.subarray(offset, offset + HISTORY_FRAME_BYTES));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(frame.length);
    records.push(length, frame);
    hash.update(length).update(frame);
  }
  const header = Buffer.alloc(5);
  header[0] = 2;
  header.writeUInt32BE(raw.length, 1);
  return Buffer.concat([header, hash.digest(), ...records]);
});

type Job = "turn_items" | "context_handoffs";
type Candidate = { id: string; pos: number; bytes: number; eligible: number };
type Prepared = { id: string; raw: Uint8Array; packed: Uint8Array };

export const recordProgress = (
  sql: SqlClient.SqlClient,
  job: string,
  cursor: number,
  converted: number,
  saved: number,
  skipped: number,
) => sql`INSERT INTO scient_storage_progress (job,cursor,converted,saved_bytes,skipped)
  VALUES (${job},${cursor},${converted},${saved},${skipped})
  ON CONFLICT(job) DO UPDATE SET cursor=excluded.cursor,
    converted=converted+excluded.converted,saved_bytes=saved_bytes+excluded.saved_bytes,
    skipped=skipped+excluded.skipped`;

export const readCursor = (sql: SqlClient.SqlClient, job: string) =>
  sql<{ cursor: number }>`SELECT cursor FROM scient_storage_progress WHERE job=${job}`.pipe(
    Effect.map((rows) => rows[0]?.cursor ?? 0),
    readOnly,
  );

export type Attempt = (cursor: number, count: number, owner?: string) => void;

// rowid is a scan hint only. Rewrites, reopened runs and VACUUM can move work behind it.
// A periodic sweep starts over, and writes always compare the stable ID and original bytes.
export const packProjectionPage = Effect.fn("PackedHistory.page")(function* (
  sql: SqlClient.SqlClient,
  job: Job,
  attempt?: Attempt,
  recent?: { cursor: number; end: number },
  small = false,
) {
  const turn = job === "turn_items";
  const table = sql(`orchestration_v2_projection_${job}`);
  const key = sql(turn ? "turn_item_id" : "context_handoff_id");
  const old = recent?.cursor ?? (yield* readCursor(sql, job));
  const settled = turn
    ? sql`type IN ('command_execution','dynamic_tool')
    AND inline_work_output=0 AND status IN ('completed','interrupted','failed','cancelled')
    AND (p.run_id IS NULL OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
      WHERE r.run_id=p.run_id AND r.thread_id=p.thread_id
        AND r.status IN ('completed','interrupted','failed','cancelled','rolled_back')))`
    : sql`status IN ('ready','failed','superseded')`;
  const page = yield* sql<Candidate>`
    SELECT rowid AS pos, ${key} AS id, octet_length(payload_json) AS bytes,
      CASE WHEN scient_packed IS NULL AND octet_length(payload_json) BETWEEN 4096 AND ${turn ? MAX_BYTES : MAX_HANDOFF_BYTES}
        AND ${settled} THEN 1 ELSE 0 END AS eligible
    FROM ${table} AS p WHERE rowid > ${old} ${recent ? sql`AND rowid<=${recent.end}` : sql``} ORDER BY rowid LIMIT ${PAGE}`.pipe(
    readOnly,
  );
  if (page.length === 0) return false;
  let cursor = old;
  let bytes = 0;
  const candidates: Candidate[] = [];
  for (const row of page) {
    if (row.eligible) {
      if (
        candidates.length > 0 &&
        (bytes + row.bytes > MiB || candidates.length >= (small ? 4 : 16))
      )
        break;
      candidates.push(row);
      bytes += row.bytes;
    }
    cursor = row.pos;
  }
  attempt?.(cursor, candidates.length);
  const path = turn ? "$.output" : "$.delivery.omittedItemIds";
  const prepared: Prepared[] = [];
  // Inspect the original bytes, including escaping and field order. Keep tool name, command
  // input and all indexed fields inline. Only the full readers should ever see the output.
  for (const candidate of candidates) {
    const [row] = yield* sql<{ raw: Uint8Array; header: number }>`
      SELECT CAST(payload_json AS BLOB) AS raw, octet_length(json_remove(payload_json,${path})) AS header
      FROM ${table} AS p WHERE ${key}=${candidate.id} AND scient_packed IS NULL
        AND octet_length(payload_json)=${candidate.bytes} AND ${settled}
        AND CASE WHEN json_valid(payload_json) THEN
          ${
            turn
              ? sql`json_extract(payload_json,'$.type')=p.type AND json_type(payload_json,'$.output') IS NOT NULL
                -- Keep functional documents inline so retention can skip packed tools without decoding them.
                AND (p.type<>'dynamic_tool' OR (payload_json NOT LIKE '%htmlRender%'
                  AND payload_json NOT LIKE ${`%${MCP_APP_OUTPUT_KEY}%`}
                  AND payload_json NOT LIKE '%preview_recording_stop%'
                  AND payload_json NOT LIKE ${`%${HISTORICAL_SYSTEM_MESSAGE_TOOL_NAME}%`}))`
              : sql`json_type(payload_json,'$.delivery.omittedItemIds')='array'
            AND json_extract(payload_json,'$.delivery.status') IN ('inline','injected')`
          } END`.pipe(readOnly);
    if (!row || row.header > row.raw.length * 0.7) continue;
    const packed = yield* !turn && row.raw.length > MAX_BYTES
      ? packHandoff(row.raw)
      : packFrame(row.raw);
    if (packed.length + row.header < row.raw.length * 0.9)
      prepared.push({ id: candidate.id, raw: row.raw, packed });
  }
  if (recent && prepared.length === 0) {
    recent.cursor = cursor;
    return true;
  }
  yield* sql.withTransaction(
    Effect.gen(function* () {
      let count = 0;
      let saved = 0;
      for (const row of prepared) {
        const decoded = turn
          ? sql`scient_unpack_v1(${row.packed})`
          : sql`scient_unpack_handoff_v2(${row.packed})`;
        const [result] = yield* sql<{ size: number }>`UPDATE ${table} AS p
        SET payload_json=json_remove(payload_json,${path}), scient_packed=${row.packed}
        WHERE ${key}=${row.id} AND scient_packed IS NULL AND ${settled}
          AND CAST(payload_json AS BLOB)=${row.raw}
          AND ${decoded}=CAST(payload_json AS BLOB)
        RETURNING octet_length(payload_json)+octet_length(scient_packed) AS size`;
        if (result) {
          count++;
          saved += row.raw.length - result.size;
        }
      }
      // A tail visit may count successful writes, but never advance the older scan
      // or charge skips that the regular pass will account for.
      if (recent) {
        if (count > 0)
          yield* recordProgress(sql, job, yield* readCursor(sql, job), count, saved, 0);
      } else yield* recordProgress(sql, job, cursor, count, saved, candidates.length - count);
    }),
  );
  if (recent) recent.cursor = cursor;
  return true;
});
