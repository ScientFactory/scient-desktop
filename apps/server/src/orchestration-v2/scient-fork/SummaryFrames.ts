// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 identifies the exact stored bytes.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import { JSON_FIELD_READ_BYTES as FRAME } from "./JsonStringFieldPage.ts";
import { packFrame, readCursor, recordProgress, type Attempt } from "./PackedHistory.ts";

export const summaryChunkSql = (sql: SqlClient.SqlClient, byteOffset: number, length: number) => {
  if (
    !Number.isSafeInteger(byteOffset) ||
    byteOffset < 0 ||
    byteOffset % FRAME !== 0 ||
    length !== FRAME
  )
    throw new RangeError("Summary reads must request one aligned frame");
  return sql`
 CASE WHEN typeof(body)='text' THEN substr(CAST(body AS BLOB), ${byteOffset + 1}, ${length})
 ELSE scient_frame_v1((SELECT frame FROM scient_history_frames AS f
    WHERE f.hash=scient_history_bodies.hash AND f.offset=${byteOffset}),hash,${byteOffset},bytes) END`;
};

const job = "summaries";
const slice = 16 * FRAME;
// A body is immutable and addressed by its original digest. Frames are invisible while the body
// is TEXT. Replaying after shutdown replaces any staged frames. Publish only after verifying the
// complete stream, including the offsets and checksum of every frame read back from SQLite.
export const packSummaryPage = Effect.fn("SummaryFrames.pack")(function* (
  sql: SqlClient.SqlClient,
  between: Effect.Effect<void>,
  attempt?: Attempt,
) {
  // A crash can leave unpublished frames behind, even if a source disappears
  // before the next scan. Only one summary can be in progress per server.
  const [pending] = yield* sql<{
    owner: string;
  }>`SELECT owner FROM scient_storage_progress WHERE job='summary-stage'`;
  if (pending)
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM scient_history_frames WHERE hash=unhex(${pending.owner})
      AND NOT EXISTS(SELECT 1 FROM scient_history_bodies WHERE hash=unhex(${pending.owner}) AND typeof(body)='blob')`;
        yield* sql`DELETE FROM scient_storage_progress WHERE job='summary-stage'`;
      }),
    );
  const cursor = yield* readCursor(sql, job);
  // Both kinds of shared body are content addressed. A summary has a source
  // record. Archived messages also carry their role and kind in the original JSON.
  const rows = yield* sql<{ pos: number; hash: Uint8Array; bytes: number; summary: number | null }>`
    SELECT rowid AS pos,hash,bytes,CASE WHEN bytes BETWEEN 4096 AND 134217728
      AND typeof(body)='text' AND octet_length(body)=bytes
      THEN EXISTS(SELECT 1 FROM scient_handoff_shared_sources s WHERE s.summary_hash=b.hash) END AS summary
    FROM scient_history_bodies b WHERE rowid>${cursor} ORDER BY rowid LIMIT 128`.pipe(readOnly);
  const row = rows.find((candidate) => candidate.summary !== null);
  if (!row) {
    const last = rows.at(-1);
    if (!last) return false;
    yield* recordProgress(sql, job, last.pos, 0, 0, 0);
    return true;
  }
  const { hash, bytes, pos } = row;
  attempt?.(pos, 1);
  let messageKind: string | null = null;
  if (!row.summary) {
    // Indexing a transcript should not need to reassemble every archived message.
    if (bytes <= 4194304) {
      // A usage-limit resume or bare /compact stays text: history selection reads its mark
      // before any body.
      const [message] = yield* sql<{ kind: string }>`SELECT json_extract(body,'$.kind') AS kind
        FROM scient_history_bodies WHERE hash=${hash} AND typeof(body)='text'
        AND CASE WHEN json_valid(body) THEN json_type(body,'$.kind')='text'
          AND json_type(body,'$.itemId')='text' AND json_type(body,'$.role')='text'
          AND json_type(body,'$.text')='text'
          AND json_type(body,'$.automatedPrompt') IS NOT 'true'
          AND json_type(body,'$.usageLimitResume') IS NOT 'true'
          AND json_type(body,'$.compactionCommand') IS NOT 'true' END`.pipe(readOnly);
      messageKind = message?.kind ?? null;
    }
    if (messageKind === null) {
      yield* recordProgress(sql, job, pos, 0, 0, 1);
      return true;
    }
  }
  const digest = NodeCrypto.createHash("sha256");
  let stored = 0;
  let checked = 0;
  for (let start = 0; start < bytes; start += slice) {
    const [part] = yield* sql<{
      raw: Uint8Array;
    }>`SELECT substr(CAST(body AS BLOB),${start + 1},${slice}) AS raw
   FROM scient_history_bodies WHERE hash=${hash} AND bytes=${bytes} AND typeof(body)='text'`.pipe(
      readOnly,
    );
    if (!part || part.raw.length !== Math.min(slice, bytes - start)) break;
    const frames: Array<{ offset: number; frame: Uint8Array }> = [];
    for (let i = 0; i < part.raw.length; i += FRAME) {
      const offset = start + i;
      const prefix = Buffer.alloc(36);
      prefix.set(hash);
      prefix.writeUInt32BE(offset, 32);
      const frame = yield* packFrame(Buffer.concat([prefix, part.raw.subarray(i, i + FRAME)]));
      stored += frame.length + 64;
      frames.push({ offset, frame });
    }
    yield* sql.withTransaction(
      Effect.gen(function* () {
        if (start === 0)
          yield* sql`INSERT INTO scient_storage_progress(job,cursor,owner)
          VALUES ('summary-stage',0,hex(${hash}))`;
        for (const { offset, frame } of frames)
          yield* sql`INSERT OR REPLACE INTO scient_history_frames(hash,offset,frame,message_kind) VALUES (${hash},${offset},${frame},${offset === 0 ? messageKind : null})`;
      }),
    );
    const actual = yield* sql<{
      chunk: Uint8Array;
    }>`SELECT scient_frame_v1(frame,hash,offset,${bytes}) AS chunk
   FROM scient_history_frames WHERE hash=${hash} AND offset>=${start} AND offset<${start + slice} ORDER BY offset`.pipe(
      readOnly,
    );
    for (const { chunk } of actual) {
      digest.update(chunk);
      checked += chunk.length;
    }
    if (stored >= bytes * 0.9) break;
    yield* between;
  }
  const verified = checked === bytes && digest.digest().equals(hash) && stored < bytes * 0.9;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const changed = verified
        ? yield* sql`UPDATE scient_history_bodies SET body=X''
    WHERE hash=${hash} AND bytes=${bytes} AND typeof(body)='text'
    AND (${messageKind} IS NOT NULL OR EXISTS(SELECT 1 FROM scient_handoff_shared_sources WHERE summary_hash=${hash}))
    AND (SELECT count(*) FROM scient_history_frames WHERE hash=${hash})=${Math.ceil(bytes / FRAME)}
    RETURNING 1`
        : [];
      if (!changed.length)
        yield* sql`DELETE FROM scient_history_frames WHERE hash=${hash}
    AND NOT EXISTS(SELECT 1 FROM scient_history_bodies WHERE hash=${hash} AND typeof(body)='blob')`;
      yield* sql`DELETE FROM scient_storage_progress WHERE job='summary-stage'`;
      yield* recordProgress(
        sql,
        job,
        pos,
        changed.length,
        changed.length ? bytes - stored : 0,
        1 - changed.length,
      );
    }),
  );
  return true;
});

// Recovery checks every frame and the digest in bounded reads, once per body even if
// several handoffs share it. A malformed frame is local damage. SQL errors still propagate.
export const verifyHistoryBody = Effect.fn("SummaryFrames.verify")(function* (
  sql: SqlClient.SqlClient,
  hash: Uint8Array,
  cache: Map<string, boolean>,
) {
  const key = Buffer.from(hash).toString("hex");
  const known = cache.get(key);
  if (known !== undefined) return known;
  const [body] = yield* sql<{
    bytes: number;
    packed: number;
  }>`SELECT bytes,typeof(body)='blob' AS packed
    FROM scient_history_bodies WHERE hash=${hash}`.pipe(readOnly);
  if (!body) return false;
  if (!body.packed) return true;
  const [size] = yield* sql<{
    n: number;
  }>`SELECT count(*) AS n FROM scient_history_frames WHERE hash=${hash}`.pipe(readOnly);
  if (size?.n !== Math.ceil(body.bytes / FRAME)) return false;
  const digest = NodeCrypto.createHash("sha256");
  let offset = 0;
  while (offset < body.bytes) {
    const chunks = yield* sql<{
      offset: number;
      chunk: Uint8Array | null;
    }>`SELECT offset,scient_probe_frame_v1(frame,hash,offset,${body.bytes}) AS chunk
      FROM scient_history_frames WHERE hash=${hash} AND offset>=${offset} ORDER BY offset LIMIT 16`.pipe(
      readOnly,
    );
    if (!chunks.length) break;
    for (const entry of chunks) {
      if (entry.offset !== offset || !entry.chunk) {
        cache.set(key, false);
        return false;
      }
      digest.update(entry.chunk);
      offset += entry.chunk.length;
    }
  }
  const valid = offset > 0 && offset === body.bytes && digest.digest().equals(hash);
  cache.set(key, valid);
  return valid;
});
