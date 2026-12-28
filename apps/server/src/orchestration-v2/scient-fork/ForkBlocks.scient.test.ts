import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  readForkHistoryIndex,
  readForkHistoryWindow,
  writeForkHistory,
  type ForkHistoryEntry,
} from "./ForkHistory.ts";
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

const history = members.map(([source, item, , messageId, start]): ForkHistoryEntry => ({
  sourceThreadId: ThreadId.make(source),
  sourceItemId: TurnItemId.make(item),
  type: messageId === null ? "dynamic_tool" : "user_message",
  messageId,
  turnStart: start === 1,
  userTurn: start === 1,
}));

const fork = (
  sql: SqlClient.SqlClient,
  parent: string,
  id: string,
  rows: readonly ForkHistoryEntry[],
) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
       created_at, updated_at, payload_json)
      VALUES (${id}, 'p', 'Child', 'codex', 'full-access', 'default', 'now', 'now',
        json_object('lineage', json_object('parentThreadId',${parent})))`;
      yield* writeForkHistory(sql, ThreadId.make(id), rows);
    }),
  );

it.effect(
  "links only complete parent blocks, carrying frozen versions through cuts and deletion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* fork(sql, "parent", "a", history);
      yield* sql`INSERT INTO scient_fork_frozen_items VALUES
      ('a', 0, 'first', 'message'), ('a', 32, 'tail', NULL), ('a', 288, 'last', NULL)`;
      // A conflict-safe reinsert would leave the same spans but still do the work.
      yield* sql`CREATE TRIGGER no_reinsert BEFORE INSERT ON scient_fork_blocks
      BEGIN SELECT RAISE(ABORT,'expected a direct reference'); END`;
      for (const n of [31, 32, 33, 289]) {
        const id = "cut" + n;
        yield* fork(sql, "a", id, history.slice(0, n));
        assert.deepEqual(
          yield* sql`SELECT COUNT(*) AS n FROM scient_fork_spans WHERE thread_id=${id}`,
          [{ n: Math.floor(n / 32) }],
        );
        assert.deepEqual(
          yield* sql`SELECT COUNT(*) AS n FROM scient_fork_history WHERE thread_id=${id}`,
          [{ n: n % 32 }],
        );
        assert.deepEqual(
          yield* sql`SELECT position,item_json,message_json FROM scient_fork_frozen_items
        WHERE thread_id=${id} ORDER BY position`,
          yield* sql`SELECT position,item_json,message_json FROM scient_fork_frozen_items
        WHERE thread_id='a' AND position<${n} ORDER BY position`,
        );
      }
      yield* fork(sql, "cut289", "grandchild", history);
      yield* sql`DELETE FROM scient_fork_spans WHERE thread_id <> 'grandchild'`;
      yield* sql`DELETE FROM scient_fork_frozen_items WHERE thread_id <> 'grandchild'`;
      assert.deepEqual(
        yield* readForkHistoryIndex(sql, ThreadId.make("grandchild")),
        history.map((entry, position) => ({ ...entry, position })),
      );
      assert.deepEqual(
        yield* sql`SELECT position,item_json,message_json FROM scient_fork_frozen_items ORDER BY position`,
        [
          { position: 0, item_json: "first", message_json: "message" },
          { position: 32, item_json: "tail", message_json: null },
          { position: 288, item_json: "last", message_json: null },
        ],
      );
      assert.deepEqual(
        yield* sql`SELECT DISTINCT source_thread_id FROM scient_fork_block_sources`,
        [{ source_thread_id: "parent" }],
      );
      yield* sql`DELETE FROM scient_fork_spans WHERE thread_id='grandchild'`;
      assert.deepEqual(yield* sql`SELECT * FROM scient_fork_block_sources`, []);
      assert.deepEqual(yield* sql`SELECT * FROM scient_fork_blocks`, []);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "inherits each distinct frozen version of a repeated identity at its original position",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repeated = history.slice(0, 33);
      repeated[32] = repeated[0]!;
      yield* fork(sql, "parent", "a", repeated);
      yield* sql`INSERT INTO scient_fork_frozen_items VALUES
      ('a',0,'early','first'),('a',32,'late','last')`;
      yield* fork(sql, "a", "child", repeated);
      assert.deepEqual(
        yield* sql`SELECT position,item_json,message_json FROM scient_fork_frozen_items
      WHERE thread_id='child' ORDER BY position`,
        [
          { position: 0, item_json: "early", message_json: "first" },
          { position: 32, item_json: "late", message_json: "last" },
        ],
      );
      yield* fork(sql, "a", "shifted", [{ ...repeated[32]!, parentPosition: 32 }]);
      assert.deepEqual(
        yield* sql`SELECT position,item_json FROM scient_fork_frozen_items WHERE thread_id='shifted'`,
        [{ position: 0, item_json: "late" }],
      );
      yield* sql`DELETE FROM scient_fork_frozen_items WHERE thread_id='a' AND position=32`;
      yield* fork(sql, "a", "shifted-unfrozen", [{ ...repeated[32]!, parentPosition: 32 }]);
      assert.deepEqual(
        yield* sql`SELECT position FROM scient_fork_frozen_items WHERE thread_id='shifted-unfrozen'`,
        [],
      );
      yield* fork(sql, "a", "one-frozen", repeated);
      assert.deepEqual(
        yield* sql`SELECT position FROM scient_fork_frozen_items WHERE thread_id='one-frozen'`,
        [{ position: 0 }],
      );
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "rebuilds changed blocks, retaining moved versions by source identity and excluding new copies",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* fork(sql, "parent", "a", history);
      yield* sql`INSERT INTO scient_fork_frozen_items VALUES
      ('a', 1, 'shared', NULL), ('a', 33, 'moved', NULL), ('a', 66, 'copied', NULL)`;
      const child = history.slice();
      [child[33], child[34]] = [history[34]!, history[33]!];
      child[66] = {
        ...history[66]!,
        sourceThreadId: ThreadId.make("child"),
        sourceItemId: TurnItemId.make("copy"),
      };
      child[99] = { ...history[99]!, type: "command_execution" };
      child[130] = { ...history[130]!, messageId: null };
      child[165] = { ...history[165]!, turnStart: false, userTurn: false };
      child[195] = { ...history[195]!, userTurn: false };
      yield* fork(sql, "a", "child", child);
      assert.deepEqual(
        yield* readForkHistoryIndex(sql, ThreadId.make("child")),
        child.map((entry, position) => ({ ...entry, position })),
      );
      assert.deepEqual(
        yield* sql`SELECT a.base FROM scient_fork_spans a JOIN scient_fork_spans c USING(block,base)
      WHERE a.thread_id='a' AND c.thread_id='child' ORDER BY a.base`,
        [{ base: 0 }, { base: 224 }, { base: 256 }],
      );
      assert.deepEqual(
        yield* sql`SELECT position,item_json FROM scient_fork_frozen_items WHERE thread_id='child' ORDER BY position`,
        [
          { position: 1, item_json: "shared" },
          { position: 34, item_json: "moved" },
        ],
      );
      assert.deepEqual(
        yield* sql`SELECT COUNT(*) AS n FROM scient_fork_block_sources WHERE source_thread_id='child'`,
        [{ n: 1 }],
      );
    }).pipe(Effect.provide(layerMemory)),
);

it.effect("rejects a matching digest with a damaged member and rolls back earlier pages", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* fork(sql, "parent", "a", history);
    yield* sql`UPDATE scient_fork_members SET message_id='unexpected' WHERE position=287`;
    const failure = yield* Effect.flip(fork(sql, "a", "b", history));
    assert.equal(failure._tag, "MembershipMismatch");
    assert.deepEqual(yield* sql`SELECT * FROM scient_fork_spans WHERE thread_id='b'`, []);
    assert.deepEqual(
      yield* sql`SELECT * FROM orchestration_v2_projection_threads WHERE thread_id='b'`,
      [],
    );
  }).pipe(Effect.provide(layerMemory)),
);
