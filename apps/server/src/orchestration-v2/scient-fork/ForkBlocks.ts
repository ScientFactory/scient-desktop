// oxlint-disable effecttsgo/node-builtin-import -- shared blocks use a digest over ordered membership.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { recordProgress, type Attempt } from "./PackedHistory.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const BLOCK = 32;
const PAGE = BLOCK * 8;
export type Member = readonly [
  source: string,
  item: string,
  kind: string,
  message: string | null,
  start: number,
  user: number,
];
class MembershipMismatch extends Schema.TaggedError<MembershipMismatch>()(
  "MembershipMismatch",
  {},
) {}

// Position belongs to the identity too. Read, freeze and handoff joins can use absolute offsets
// without walking the parent chain. Frozen versions stay keyed by (fork, position).
const storeBlocks = Effect.fn("ForkBlocks.store")(function* (
  sql: SqlClient.SqlClient,
  thread: string,
  base: number,
  entries: readonly Member[],
  parent?: string,
) {
  const groups: [string, number, readonly Member[]][] = [];
  for (let at = 0; at < entries.length; at += BLOCK) {
    const members = entries.slice(at, at + BLOCK);
    const position = base + at;
    const digest = NodeCrypto.createHash("sha256")
      .update(encode([position, members]))
      .digest("hex");
    groups.push([digest, position, members]);
  }
  // Keep the digest check for offline unpack. A matching parent span already owns
  // its members and source edges. Insert only the reference, subject to the same
  // full comparison below before the enclosing transaction can commit.
  let pending = groups;
  if (parent !== undefined) {
    const inherited = yield* sql<{
      base: number;
    }>`INSERT INTO scient_fork_spans(thread_id,base,block)
 SELECT ${thread},s.base,s.block FROM json_each(${encode(groups.map(([digest]) => digest))}) AS g
 CROSS JOIN scient_fork_spans s ON s.thread_id=${parent} AND s.base=${base}+g.key*${BLOCK}
 JOIN scient_fork_blocks b ON b.block=s.block AND b.digest=unhex(g.value)
 RETURNING base`;
    pending = groups.filter(([, position]) => !inherited.some((s) => s.base === position));
  }
  if (pending.length > 0) {
    const batch = encode(pending);
    yield* sql`INSERT INTO scient_fork_blocks(digest)
 SELECT unhex(json_extract(value,'$[0]')) FROM json_each(${batch}) WHERE true
 ON CONFLICT(digest) DO NOTHING`;
    yield* sql`INSERT INTO scient_fork_members
 (block,position,source_thread_id,source_item_id,item_type,message_id,turn_start,user_turn)
 SELECT b.block, json_extract(g.value,'$[1]')+m.key, json_extract(m.value,'$[0]'),
   json_extract(m.value,'$[1]'),json_extract(m.value,'$[2]'),json_extract(m.value,'$[3]'),
   json_extract(m.value,'$[4]'),json_extract(m.value,'$[5]')
 FROM json_each(${batch}) g JOIN scient_fork_blocks b ON b.digest=unhex(json_extract(g.value,'$[0]'))
 CROSS JOIN json_each(g.value,'$[2]') m
 WHERE NOT EXISTS (SELECT 1 FROM scient_fork_members WHERE block=b.block)`;
    yield* sql`INSERT INTO scient_fork_spans(thread_id,base,block)
 SELECT ${thread},json_extract(g.value,'$[1]'),b.block
 FROM json_each(${batch}) g JOIN scient_fork_blocks b ON b.digest=unhex(json_extract(g.value,'$[0]'))`;
  }
  // Hash matches are never sufficient. Check every field including nulls and the row count.
  const actual = yield* sql`
 SELECT s.base,m.position,m.source_thread_id,m.source_item_id,m.item_type,m.message_id,m.turn_start,m.user_turn
 FROM scient_fork_spans s JOIN scient_fork_members m ON m.block=s.block
 WHERE s.thread_id=${thread} AND s.base BETWEEN ${base} AND ${base + entries.length - 1}
 ORDER BY s.base,m.position`.values;
  if (
    actual.length !== entries.length ||
    actual.some(
      (row, i) =>
        row[0] !== base + i - (i % BLOCK) ||
        row[1] !== base + i ||
        entries[i]!.some((field, j) => field !== row[j + 2]),
    )
  )
    return yield* new MembershipMismatch();
});

type Row = {
  position: number;
  source_thread_id: string;
  source_item_id: string;
  item_type: string;
  message_id: string | null;
  turn_start: number;
  user_turn: number;
};
const tuple = (r: Row): Member => [
  r.source_thread_id,
  r.source_item_id,
  r.item_type,
  r.message_id,
  r.turn_start,
  r.user_turn,
];

// The enclosing event transaction owns publication. Keep a short tail in the original format.
export const writeMembership = Effect.fn("ForkBlocks.write")(function* (
  sql: SqlClient.SqlClient,
  thread: string,
  entries: readonly Member[],
  parent?: { readonly id: string; readonly lastBase: number | null },
) {
  const end = entries.length - (entries.length % BLOCK);
  for (let base = 0; base < end; base += PAGE)
    yield* storeBlocks(
      sql,
      thread,
      base,
      entries.slice(base, Math.min(end, base + PAGE)),
      parent?.lastBase != null && base <= parent.lastBase ? parent.id : undefined,
    );
  if (end < entries.length)
    yield* sql`INSERT INTO scient_fork_history
 (thread_id,position,source_thread_id,source_item_id,item_type,message_id,turn_start,user_turn)
 SELECT ${thread}, ${end}+key, json_extract(value,'$[0]'),json_extract(value,'$[1]'),
 json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]')
 FROM json_each(${encode(entries.slice(end))})`;
});

// Old membership is WITHOUT ROWID. Seek by its primary key, never OFFSET through converted rows.
// Re-read and compare inside the same transaction as the switch. A failed check rolls it all back.
export const shareForkPage = (sql: SqlClient.SqlClient, attempt?: Attempt, small = false) =>
  sql.withTransaction(
    Effect.gen(function* () {
      const [cursor] = yield* sql<{
        owner: string;
        cursor: number;
      }>`SELECT owner,cursor FROM scient_storage_progress WHERE job='forks'`;
      const rows = yield* sql<Row & { thread_id: string }>`SELECT * FROM scient_fork_history
 WHERE (thread_id,position)>(${cursor?.owner ?? ""},${cursor?.cursor ?? -1})
 ORDER BY thread_id,position LIMIT ${small ? BLOCK * 2 : PAGE}`;
      const first = rows[0];
      if (!first) return false;
      let length = 0;
      while (length < rows.length && rows[length]!.thread_id === first.thread_id) length++;
      const n = length - (length % BLOCK);
      const base = first.position;
      const valid =
        n > 0 &&
        base >= 0 &&
        base % BLOCK === 0 &&
        rows.slice(0, n).every((row, i) => row.position === base + i);
      const thread = first.thread_id;
      attempt?.(rows[length - 1]!.position, length, thread);
      if (valid) {
        yield* storeBlocks(sql, thread, base, rows.slice(0, n).map(tuple));
        const removed = yield* sql<Row>`DELETE FROM scient_fork_history WHERE thread_id=${thread}
   AND position BETWEEN ${base} AND ${base + n - 1} RETURNING *`;
        if (
          removed.length !== n ||
          removed.some((row) => {
            const old = rows[row.position - base];
            return !old || tuple(row).some((field, j) => field !== tuple(old)[j]);
          })
        )
          return yield* new MembershipMismatch();
      }
      yield* recordProgress(
        sql,
        "forks",
        rows[length - 1]!.position,
        valid ? n : 0,
        0,
        valid ? length - n : length,
      );
      yield* sql`UPDATE scient_storage_progress SET owner=${thread} WHERE job='forks'`;
      return true;
    }),
  );

// Offline recovery, under the exclusive database lock. Restore one span atomically,
// validating the same identity as the original writer before releasing the block.
export const unpackForkSpan = (sql: SqlClient.SqlClient) =>
  sql.withTransaction(
    Effect.gen(function* () {
      const [span] = yield* sql<{
        thread_id: string;
        base: number;
        block: number;
        digest: Uint8Array | null;
      }>`
      SELECT s.thread_id,s.base,s.block,b.digest FROM scient_fork_spans s
      LEFT JOIN scient_fork_blocks b ON b.block=s.block LIMIT 1`;
      if (!span) return false;
      const restored = yield* sql<Row>`INSERT INTO scient_fork_history
      SELECT ${span.thread_id},position,source_thread_id,source_item_id,item_type,message_id,turn_start,user_turn
      FROM scient_fork_members WHERE block=${span.block} RETURNING *`;
      const members = [...restored].sort((a, b) => a.position - b.position);
      if (
        members.length !== BLOCK ||
        members.some((row, i) => row.position !== span.base + i) ||
        !span.digest ||
        !NodeCrypto.createHash("sha256")
          .update(encode([span.base, members.map(tuple)]))
          .digest()
          .equals(span.digest)
      )
        return yield* new MembershipMismatch();
      yield* sql`DELETE FROM scient_fork_spans WHERE thread_id=${span.thread_id} AND base=${span.base}`;
      return true;
    }),
  );
