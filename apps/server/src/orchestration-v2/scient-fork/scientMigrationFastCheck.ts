// SCIENT-OWNED: fast-path Scient schema verification with per-client memoization and lazy
// fallback to the full 33-migration loader when any migration, reconciliation, or validation
// error needs to run.
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { SCIENT_MIGRATION_MANIFEST } from "./scientMigrationManifest.ts";

interface LedgerRow {
  readonly migration_id: number;
  readonly name: string;
}

interface TableColumn {
  readonly name: string;
  readonly notnull: number;
}

// Each SqlClient instance whose schema has already been verified/migrated in this process
// avoids re-running ledger checks across AnalysisRunIndex, WorkspaceBindingStore, and Sqlite.
const verifiedClients = new WeakSet<object>();

/**
 * Verifies that `scient_schema_migrations` exists, has no legacy NOT NULL `applied_at` column
 * needing rebuild, and matches `SCIENT_MIGRATION_MANIFEST` row-for-row with zero gaps, renames,
 * or future entries. Returns `true` only when the ledger is 100% current and valid.
 */
export const isScientLedgerCurrentAndValid = Effect.fn("isScientLedgerCurrentAndValid")(function* (
  sql: SqlClient.SqlClient,
) {
  const ledger = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'scient_schema_migrations'
  `;
  if (ledger.length === 0) return false;

  const columns = yield* sql<TableColumn>`PRAGMA table_info(scient_schema_migrations)`;
  const appliedAt = columns.find((column) => column.name === "applied_at");
  if (appliedAt && appliedAt.notnull !== 0) return false;

  const rows = yield* sql<LedgerRow>`
    SELECT migration_id, name FROM scient_schema_migrations ORDER BY migration_id
  `;
  if (rows.length !== SCIENT_MIGRATION_MANIFEST.length) return false;
  for (let index = 0; index < SCIENT_MIGRATION_MANIFEST.length; index += 1) {
    const expected = SCIENT_MIGRATION_MANIFEST[index]!;
    const actual = rows[index]!;
    if (actual.migration_id !== expected.id || actual.name !== expected.name) {
      return false;
    }
  }
  return true;
});

/** Ensures Scient's SQLite schema is current; skips importing 33 migrations on verified ledgers. */
export const ensureScientSchemaReady = Effect.fn("ensureScientSchemaReady")(function* (
  sql: SqlClient.SqlClient,
) {
  if (verifiedClients.has(sql)) {
    return [] as ReadonlyArray<readonly [number, string]>;
  }
  const current = yield* isScientLedgerCurrentAndValid(sql);
  if (current) {
    verifiedClients.add(sql);
    yield* Effect.logDebug("Scient schema is current");
    return [] as ReadonlyArray<readonly [number, string]>;
  }
  const { runScientMigrations } = yield* Effect.promise(() => import("./scientMigrator.ts"));
  const executed = yield* runScientMigrations(sql);
  verifiedClients.add(sql);
  return executed;
});
