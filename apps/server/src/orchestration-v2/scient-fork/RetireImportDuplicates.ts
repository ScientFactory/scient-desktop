// oxlint-disable effecttsgo/node-builtin-import -- cumulative identity receipt for retired import rows.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import { LEGACY_HISTORY_REPAIR_VERSION } from "../legacy/LegacyV1ThreadImporter.ts";
import { readCursor, recordProgress, type Attempt } from "./PackedHistory.ts";

const job = "imports";
const sources = ["projection_thread_activities", "projection_thread_messages"] as const;

// Reproduce refreshLegacyV1Snapshot's serialization from the retained copy. Unknown schemas,
// rewinds and previous versions stay put. Never use the editable V2 projection as a baseline.
const duplicateCheck = Effect.fn("Storage.duplicateCheck")(function* (
  sql: SqlClient.SqlClient,
  table: (typeof sources)[number],
) {
  const columns = yield* sql<{
    name: string;
    pk: number;
  }>`SELECT name,pk FROM pragma_table_info(${table}) ORDER BY cid`.pipe(readOnly);
  const keys = columns.filter((c) => c.pk > 0);
  if (keys.length !== 1 || !columns.some((c) => c.name === "thread_id")) return sql`0`;
  const id = sql(keys[0]!.name);
  const fields = sql.join(", ", false)(columns.map((c) => sql`${c.name},original.${sql(c.name)}`));
  return sql`(c.table_name=${table} AND EXISTS(
   SELECT 1 FROM ${sql(table)} AS original
   WHERE original.${id}=CASE WHEN json_valid(c.row_key) THEN json_extract(c.row_key,'$[0]') END
     AND original.thread_id=c.thread_id AND json_array(original.${id})=c.row_key
     AND json_object(${fields})=c.after_json))`;
});

type Retired = { change_id: string; thread_id: string; revision: number; bytes: number };
export const retireImportPage = Effect.fn("Storage.retireImportPage")(function* (
  sql: SqlClient.SqlClient,
  attempt?: Attempt,
) {
  const cursor = yield* readCursor(sql, job);
  const rows = yield* sql<{
    pos: number;
    bytes: number;
  }>`SELECT rowid AS pos,coalesce(octet_length(after_json),0) AS bytes
 FROM scient_legacy_reconciliation_changes WHERE rowid>${cursor} ORDER BY rowid LIMIT 128`.pipe(
    readOnly,
  );
  if (rows.length === 0) return false;
  let end = cursor,
    bytes = 0,
    count = 0;
  for (const row of rows) {
    if (count > 0 && bytes + row.bytes > 1048576) break;
    bytes += row.bytes;
    count++;
    end = row.pos;
  }
  attempt?.(end, count);
  const checks = yield* Effect.forEach(sources, (t) => duplicateCheck(sql, t));
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // The importer only reads unresolved changes. A refresh creates and consumes one new revision
      // in its own transaction. Recheck the committed watermark and the whole thread at deletion.
      const retired = yield* sql<Retired>`DELETE FROM scient_legacy_reconciliation_changes AS c
    WHERE c.rowid>${cursor} AND c.rowid<=${end} AND c.resolved=1
      AND c.before_json IS NULL AND octet_length(c.after_json) BETWEEN 1 AND 4194304
      -- node:sqlite binds JavaScript numbers as REAL. Older snapshots may have integer keys.
      AND c.change_id IN (c.revision||':'||c.table_name||':'||c.row_key,
        CAST(c.revision AS REAL)||':'||c.table_name||':'||c.row_key)
      AND EXISTS(SELECT 1 FROM scient_legacy_reconciliation_state s WHERE s.id=1
        AND c.revision BETWEEN 1 AND s.revision AND s.last_error IS NULL
        AND CASE WHEN json_valid(s.source_token) THEN json_type(s.source_token,'$[0]')='integer'
          AND json_type(s.source_token,'$[1]')='text' AND length(json_extract(s.source_token,'$[1]'))>0
          AND json_type(s.source_token,'$[2]')='integer' AND json_type(s.source_token,'$[3]') IN ('text','null')
          AND json_array_length(s.source_token)=4 END)
      AND EXISTS(SELECT 1 FROM orchestration_v2_legacy_imports i WHERE i.thread_id=c.thread_id
        AND i.transcript_imported_at IS NOT NULL AND i.history_repair_version=${LEGACY_HISTORY_REPAIR_VERSION} AND i.last_error IS NULL)
      AND NOT EXISTS(SELECT 1 FROM scient_legacy_reconciliation_changes p
        WHERE p.thread_id=c.thread_id AND p.resolved=0)
      AND ${sql.or(checks)}
    RETURNING change_id,thread_id,revision,octet_length(after_json) AS bytes`;
      const receipts = new Map<string, Retired[]>();
      let saved = 0;
      for (const change of retired) {
        saved += change.bytes;
        const key = String(change.revision) + ":" + change.thread_id;
        const group = receipts.get(key) ?? [];
        group.push(change);
        receipts.set(key, group);
      }
      for (const group of receipts.values()) {
        const { thread_id, revision } = group[0]!;
        const [prior] = yield* sql<{ digest: Uint8Array }>`SELECT digest FROM scient_import_receipts
     WHERE thread_id=${thread_id} AND revision=${revision}`;
        const digest = NodeCrypto.createHash("sha256").update(prior?.digest ?? "");
        for (const row of group)
          digest.update(String(Buffer.byteLength(row.change_id)) + ":" + row.change_id);
        yield* sql`INSERT INTO scient_import_receipts (thread_id,revision,removed,digest)
    VALUES (${thread_id},${revision},${group.length},${digest.digest()})
    ON CONFLICT(thread_id,revision) DO UPDATE SET removed=removed+excluded.removed,digest=excluded.digest`;
      }
      yield* recordProgress(sql, job, end, retired.length, saved, count - retired.length);
    }),
  );
  return true;
});
