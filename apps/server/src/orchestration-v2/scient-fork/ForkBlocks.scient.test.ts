import { ThreadId, TurnItemId } from "@t3tools/contracts";
import { readForkHistoryWindow } from "./ForkHistory.ts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { shareForkPage, writeMembership, type Member } from "./ForkBlocks.ts";

const members = Array.from({ length: 289 }, (_, i): Member => [
  "parent",
  "tool:" + i,
  "dynamic_tool",
  i % 5 === 0 ? "msg:" + i : null,
  i % 5 === 0 ? 1 : 0,
  0,
]);
it.effect("shares new and upgraded prefixes, preserving tails, edits and reverse ownership", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scient_fork_history
 SELECT 'a',key,json_extract(value,'$[0]'), json_extract(value,'$[1]'),json_extract(value,'$[2]'),
 json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]') FROM json_each(${JSON.stringify(members)})`;
    const window = readForkHistoryWindow(sql, ThreadId.make("a"), {
      rowLimit: 120,
      userTurnLimit: 3,
      maxRawTurns: 10,
      anchorItemId: TurnItemId.make("tool:274"),
    });
    const expected = yield* window;
    assert.equal(expected.at(-1)?.position, 274);
    const before =
      yield* sql`SELECT * FROM scient_read_fork_history WHERE thread_id='a' ORDER BY position`;
    yield* sql`INSERT INTO scient_fork_frozen_items VALUES ('a',1,'old',NULL)`;
    yield* sql.withTransaction(writeMembership(sql, "b", members));
    assert.isTrue(yield* shareForkPage(sql));
    assert.deepEqual(yield* window, expected);
    assert.deepEqual(
      yield* sql`SELECT * FROM scient_read_fork_history WHERE thread_id='a' ORDER BY position`,
      before,
    );
    assert.isTrue(yield* shareForkPage(sql));
    assert.deepEqual(yield* window, expected);
    assert.deepEqual(
      yield* sql`SELECT * FROM scient_read_fork_history WHERE thread_id='a' ORDER BY position`,
      before,
    );
    assert.deepStrictEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_members`, [{ n: 288 }]);
    assert.deepStrictEqual(
      yield* sql`SELECT h.thread_id,f.item_json FROM scient_read_fork_history h
 LEFT JOIN scient_fork_frozen_items f ON f.thread_id=h.thread_id AND f.position=h.position
 WHERE h.source_item_id='tool:1' AND h.source_thread_id='parent' ORDER BY h.thread_id`,
      [
        { thread_id: "a", item_json: "old" },
        { thread_id: "b", item_json: null },
      ],
    );
    const edges = sql`SELECT source_thread_id,count(*) AS n FROM scient_fork_block_sources GROUP BY source_thread_id`;
    assert.deepEqual(yield* edges, [{ source_thread_id: "parent", n: 9 }]);
    yield* sql`DELETE FROM scient_fork_spans WHERE thread_id='a'`;
    assert.deepEqual(yield* edges, [{ source_thread_id: "parent", n: 9 }]);
    assert.deepStrictEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_members`, [{ n: 288 }]);
    yield* sql`DELETE FROM scient_fork_spans WHERE thread_id='b'`;
    assert.deepEqual(yield* edges, []);
    assert.deepStrictEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_members`, [{ n: 0 }]);
  }).pipe(Effect.provide(layerMemory)),
);
it.effect("rolls back a mismatching block before deleting original membership", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scient_fork_history SELECT 'old',key,'p','i'||key,'dynamic_tool',NULL,0,0 FROM json_each(${JSON.stringify(members)})`;
    yield* sql`CREATE TRIGGER tamper AFTER INSERT ON scient_fork_spans BEGIN
 UPDATE scient_fork_members SET source_item_id='incorrect' WHERE block=NEW.block; END`;
    const result = yield* Effect.flip(shareForkPage(sql));
    assert.equal(result._tag, "MembershipMismatch");
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_history`, [{ n: 289 }]);
    assert.deepEqual(yield* sql`SELECT count(*) AS n FROM scient_fork_spans`, [{ n: 0 }]);
  }).pipe(Effect.provide(layerMemory)),
);
