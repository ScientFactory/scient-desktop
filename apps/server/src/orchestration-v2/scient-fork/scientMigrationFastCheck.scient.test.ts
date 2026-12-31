// SCIENT-OWNED: ensures scientMigrationManifest never drifts from SCIENT_MIGRATIONS and
// verifies fast-check memoization + fail-closed fallback on gaps/future/pending migrations.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import {
  ensureScientSchemaReady,
  isScientLedgerCurrentAndValid,
} from "./scientMigrationFastCheck.ts";
import { SCIENT_MIGRATION_MANIFEST } from "./scientMigrationManifest.ts";
import { SCIENT_MIGRATIONS } from "./scientMigrator.ts";

describe("scientMigrationFastCheck", () => {
  it("keeps SCIENT_MIGRATION_MANIFEST identically aligned with SCIENT_MIGRATIONS", () => {
    assert.deepEqual(
      SCIENT_MIGRATION_MANIFEST,
      SCIENT_MIGRATIONS.map(({ id, name }) => ({ id, name })),
    );
  });

  it.effect("migrates a fresh database, validates current ledger, and memoizes repeat checks", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isFalse(yield* isScientLedgerCurrentAndValid(sql));

      const first = yield* ensureScientSchemaReady(sql);
      assert.equal(first.length, SCIENT_MIGRATIONS.length);
      assert.isTrue(yield* isScientLedgerCurrentAndValid(sql));

      const second = yield* ensureScientSchemaReady(sql);
      assert.deepEqual(second, []);
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory(Layer.empty))),
  );

  it.effect("rejects future unknown migration rows via full fail-closed validator", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE scient_schema_migrations (
          migration_id integer PRIMARY KEY NOT NULL,
          created_at datetime NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )
      `;
      for (const entry of SCIENT_MIGRATION_MANIFEST) {
        yield* sql`
          INSERT INTO scient_schema_migrations (migration_id, name)
          VALUES (${entry.id}, ${entry.name})
        `;
      }
      yield* sql`
        INSERT INTO scient_schema_migrations (migration_id, name)
        VALUES (999, 'future-incompatible')
      `;
      assert.isFalse(yield* isScientLedgerCurrentAndValid(sql));
      const exit = yield* Effect.exit(ensureScientSchemaReady(sql));
      assert.equal(exit._tag, "Failure");
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory(Layer.empty))),
  );
});
