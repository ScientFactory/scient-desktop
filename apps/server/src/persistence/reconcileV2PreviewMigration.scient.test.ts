import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "./Migrations.ts";
import OrchestrationV2 from "./Migrations/059_OrchestrationV2.ts";

// A preview ledger records the V2 schema at 53; Scient lifts it onto its own id, 59.
const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52 });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade (Scient)", () => {
  it.effect("preserves title state already carried by a preview", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`ALTER TABLE projection_threads ADD COLUMN title_state_json TEXT`;
      yield* sql`INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        created_at, updated_at, title_state_json
      ) VALUES (
        'preview-with-title', 'preview-project', 'Authored title',
        '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default',
        '2026-09-15', '2026-09-15', '{"source":"user"}'
      )`;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT title, title_state_json FROM projection_threads
          WHERE thread_id = 'preview-with-title'`,
        [{ title: "Authored title", title_state_json: '{"source":"user"}' }],
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 59`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect("refuses an incompatible preview title column without changing schema or history", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`ALTER TABLE projection_threads ADD COLUMN title_state_json INTEGER`;
      const history = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      const schema = yield* sql`SELECT name, type, sql FROM sqlite_master ORDER BY name`;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        history,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name, type, sql FROM sqlite_master ORDER BY name`,
        schema,
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect("leaves an ordinary Scient ledger untouched", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const before = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        before,
      );
      // The lift must never write over a migration Scient already recorded.
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations
          WHERE migration_id IN (53, 54, 55)`,
        [
          { migration_id: 53, name: "ProjectionThreadPullRequests" },
          { migration_id: 54, name: "ProjectionThreadMessageContext" },
          { migration_id: 55, name: "ProjectionThreadTitleState" },
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
