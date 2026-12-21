import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { layerFromPath, layerMemory } from "../../persistence/Sqlite.ts";
import { shareLegacyContextHistories } from "./ContextHistorySource.ts";
import { convertForkHandoffHistory } from "./ForkHandoffRanges.ts";

it.live("both discovery passes can finish while an interactive transaction owns the writer", () =>
  Effect.gen(function* () {
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const filename = (yield* Path.Path).join(directory, "history.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO scient_handoff_history
        (source_id, position, view_thread_id, source_thread_id, source_item_id, fork_position, run_status, body_id)
        VALUES ('old', 0, 'fork', 'fork', 'own', NULL, 'completed', NULL)`;
      const acquired = yield* Deferred.make<void>();
      const read = yield* Deferred.make<void>();
      const writer = Effect.gen(function* () {
        yield* sql`UPDATE scient_handoff_history SET source_item_id='updated' WHERE source_id='old'`;
        yield* Deferred.succeed(acquired, undefined);
        yield* Deferred.await(read).pipe(Effect.timeout("3 seconds"));
      }).pipe(sql.withTransaction);
      const discovery = Effect.gen(function* () {
        yield* Deferred.await(acquired);
        assert.equal((yield* shareLegacyContextHistories(sql, Effect.void)).items, 0);
        assert.equal((yield* convertForkHandoffHistory(sql, Effect.void)).rows, 0);
        yield* Deferred.succeed(read, undefined);
      });
      yield* Effect.all([writer, discovery], { concurrency: 2 });
    }).pipe(Effect.provide(layerFromPath(filename)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("the overlap check yields between pages of ranges when it finds no overlap", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scient_handoff_history
      (source_id, position, view_thread_id, source_thread_id, source_item_id, fork_position, run_status, body_id)
      VALUES ('partly', 5000, 'fork', 'fork', 'own', NULL, 'completed', NULL)`;
    yield* sql`WITH RECURSIVE n(position) AS (SELECT 0 UNION ALL SELECT position + 1 FROM n WHERE position < 299)
      INSERT INTO scient_handoff_history_ranges (source_id, position, item_count, view_thread_id, fork_position)
      SELECT 'partly', position, 1, 'fork', position FROM n`;
    let yields = 0;
    const counts = yield* convertForkHandoffHistory(
      sql,
      Effect.sync(() => {
        yields++;
      }),
    );
    assert.deepEqual(counts, { ranges: 0, rows: 0, skippedSources: 0 });
    // Two full pages of 128 ranges, then the one page of rows.
    assert.equal(yields, 3);
  }).pipe(Effect.provide(layerMemory)),
);
