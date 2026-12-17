import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

// Published V2 previews used ids 53/54; Scient's immutable sequence places V2 at 59.
// Run missing prerequisites and relabel preview entries to their Scient ids.
// Only exact 53/54 OrchestrationV2 ledgers qualify; current Scient ledgers stay untouched.
const COMPOSED_PULL_REQUEST_FILES_VIEWED = 56;
const COMPOSED_AUTO_SETTLE_DISABLED_AT = 57;
const COMPOSED_ORCHESTRATION_V2 = 59;
const COMPOSED_REMOVE_REDUNDANT_INDEXES = 60;

type MigrationRow = { readonly id: number; readonly name: string };

// A preview ledger holds nothing but the migrations it actually ran. Any other row at these ids
// means this is not a ledger we know how to lift, and rewriting it would guess.
function v2PreviewId(history: ReadonlyArray<MigrationRow>): number | "invalid" | undefined {
  const later = history.filter((row) => row.id >= 53);
  const legacy = later.find(
    (row) => row.name === "OrchestrationV2" && (row.id === 53 || row.id === 54),
  );
  if (!legacy) return undefined;
  const valid = later.every(
    (row) =>
      row === legacy ||
      (legacy.id === 54 &&
        ((row.id === 53 && row.name === "PullRequestFilesViewed") ||
          (row.id === 55 && row.name === "RemoveRedundantProjectionIndexes"))),
  );
  return valid ? legacy.id : "invalid";
}

/** The history as startup's preview reconciliation leaves it, or null when startup rejects it. */
export function reconciledV2PreviewHistory(
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> | null {
  const previewId = v2PreviewId(history);
  if (previewId === undefined) return history;
  if (previewId === "invalid") return null;
  // SCIENT-FORK:START — the lift below lands on Scient's immutable ids 53-60.
  return [
    ...history.filter((row) => row.id < 53),
    { id: 53, name: "ProjectionThreadPullRequests" },
    { id: 54, name: "ProjectionThreadMessageContext" },
    { id: 55, name: "ProjectionThreadTitleState" },
    { id: COMPOSED_PULL_REQUEST_FILES_VIEWED, name: "PullRequestFilesViewed" },
    { id: COMPOSED_AUTO_SETTLE_DISABLED_AT, name: "ProjectionThreadsAutoSettleDisabledAt" },
    { id: 58, name: "ProjectionThreadSections" },
    { id: COMPOSED_ORCHESTRATION_V2, name: "OrchestrationV2" },
    ...(history.some((row) => row.id === 55)
      ? [{ id: COMPOSED_REMOVE_REDUNDANT_INDEXES, name: "RemoveRedundantProjectionIndexes" }]
      : []),
  ];
  // SCIENT-FORK:END
}

export const reconcileV2PreviewMigration = Effect.fn("reconcileV2PreviewMigration")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return [];

      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53
        ORDER BY migration_id
      `;
      const previewId = v2PreviewId(
        history.map((row) => ({ id: row.migration_id, name: row.name })),
      );
      if (previewId === undefined) return [];
      if (previewId === "invalid") {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message:
            "Cannot upgrade a V2 preview database: it records migrations at ids 53-55 that this " +
            "build does not recognise as a published preview shape. Refusing to rewrite the ledger.",
        });
      }

      const executed: Array<readonly [number, string]> = [];

      // Relabel first. These ids are free in a preview ledger (its maximum is
      // 55) and every write below inserts rather than overwrites, so there is no
      // primary-key collision to step around.
      if (previewId === 54) {
        yield* sql`UPDATE effect_sql_migrations SET migration_id = ${COMPOSED_PULL_REQUEST_FILES_VIEWED}
          WHERE migration_id = 53 AND name = 'PullRequestFilesViewed'`;
        yield* sql`UPDATE effect_sql_migrations SET migration_id = ${COMPOSED_REMOVE_REDUNDANT_INDEXES}
          WHERE migration_id = 55 AND name = 'RemoveRedundantProjectionIndexes'`;
      }
      yield* sql`UPDATE effect_sql_migrations SET migration_id = ${COMPOSED_ORCHESTRATION_V2}
        WHERE migration_id = ${previewId} AND name = 'OrchestrationV2'`;

      // The migrator only runs above the latest recorded id. Apply every
      // prerequisite inside this transaction before publishing the lifted 59,
      // so a rejected upgrade leaves a recognizable preview that can retry.
      const threadPullRequests = yield* Effect.promise(
        () => import("./Migrations/053_ProjectionThreadPullRequests.ts"),
      );
      yield* threadPullRequests.default;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (53, 'ProjectionThreadPullRequests')`;
      executed.push([53, "ProjectionThreadPullRequests"]);
      const messageContext = yield* Effect.promise(
        () => import("./Migrations/054_ProjectionThreadMessageContext.ts"),
      );
      yield* messageContext.default;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (54, 'ProjectionThreadMessageContext')`;
      executed.push([54, "ProjectionThreadMessageContext"]);

      // Some previews already carried title state. The shipped migration is
      // immutable and unguarded; retain an existing compatible column rather
      // than replaying its ALTER TABLE.
      const threadColumns = yield* sql<{
        readonly name: string;
        readonly type: string;
        readonly notnull: number;
      }>`PRAGMA table_info(projection_threads)`;
      const titleState = threadColumns.find((column) => column.name === "title_state_json");
      if (
        titleState !== undefined &&
        (titleState.type.toUpperCase() !== "TEXT" || titleState.notnull !== 0)
      ) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: "Cannot upgrade a V2 preview database: its title state column is incompatible.",
        });
      }
      if (titleState === undefined) {
        const titleStateMigration = yield* Effect.promise(
          () => import("./Migrations/055_ProjectionThreadTitleState.ts"),
        );
        yield* titleStateMigration.default;
      }
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (55, 'ProjectionThreadTitleState')`;
      executed.push([55, "ProjectionThreadTitleState"]);

      if (previewId === 53) {
        const pullRequestFilesViewed = yield* Effect.promise(
          () => import("./Migrations/056_PullRequestFilesViewed.ts"),
        );
        yield* pullRequestFilesViewed.default;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${COMPOSED_PULL_REQUEST_FILES_VIEWED}, 'PullRequestFilesViewed')`;
        executed.push([COMPOSED_PULL_REQUEST_FILES_VIEWED, "PullRequestFilesViewed"]);
      }
      const autoSettleDisabledAt = yield* Effect.promise(
        () => import("./Migrations/057_ProjectionThreadsAutoSettleDisabledAt.ts"),
      );
      yield* autoSettleDisabledAt.default;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${COMPOSED_AUTO_SETTLE_DISABLED_AT}, 'ProjectionThreadsAutoSettleDisabledAt')`;
      executed.push([COMPOSED_AUTO_SETTLE_DISABLED_AT, "ProjectionThreadsAutoSettleDisabledAt"]);

      const threadSections = yield* Effect.promise(
        () => import("./Migrations/058_ProjectionThreadSections.ts"),
      );
      yield* threadSections.default;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (58, 'ProjectionThreadSections')`;
      executed.push([58, "ProjectionThreadSections"]);

      return executed;
    }),
  );
});
