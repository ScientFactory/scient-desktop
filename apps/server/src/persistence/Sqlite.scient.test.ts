// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { layerFromMigratedPath } from "../testUtils/migratedDatabaseFile.ts";
import * as SqlitePersistence from "./Sqlite.ts";

it.effect("preserves full WAL commit durability", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-sync-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly synchronous: number }>`PRAGMA synchronous`;
    // 2 is FULL; alignment must preserve the owned durability policy.
    assert.equal(rows[0]?.synchronous, 2);
  }).pipe(
    Effect.provide(SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("tests open a copy of a migrated database that equals one migrated here", () =>
  Effect.gen(function* () {
    const read = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const counts: Record<string, unknown> = {};
      for (const { name } of yield* sql<{
        readonly name: string;
      }>`SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name`)
        counts[name] = yield* sql`SELECT count(*) AS n FROM ${sql(name)}`;
      return {
        counts,
        schema: yield* sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`,
        migrations:
          yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
        scientMigrations:
          yield* sql`SELECT migration_id, name FROM scient_schema_migrations ORDER BY migration_id`,
        vacuum: yield* sql`PRAGMA auto_vacuum`,
      };
    });
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-sqlite-image-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
    );
    const at = (name: string) => NodePath.join(directory, `${name}.sqlite`);
    const migrated = yield* read.pipe(Effect.provide(SqlitePersistence.layerMemoryMigratedHere));
    expect(migrated.migrations.length).toBeGreaterThan(0);
    expect(yield* read.pipe(Effect.provide(SqlitePersistence.layerMemory))).toEqual(migrated);

    const first = layerFromMigratedPath(at("first"));
    const write = Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`INSERT INTO scient_storage_progress(job, cursor) VALUES ('mine', 1)`,
    );
    expect(yield* read.pipe(Effect.tap(write), Effect.provide(first))).toEqual(migrated);
    // Each test writes to its own copy, and opening the same file again keeps what it wrote.
    expect(yield* read.pipe(Effect.provide(layerFromMigratedPath(at("second"))))).toEqual(migrated);
    expect(yield* read.pipe(Effect.provide(first))).not.toEqual(migrated);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
