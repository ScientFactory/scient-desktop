import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as CliError from "effect/cli/CliError";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import {
  BUILD_MIGRATION_HEAD,
  checkMigrations,
  checkDatabaseFile,
  isDatabaseBusy,
  runMigrations,
} from "./Migrations.ts";
import { missingDatabaseError } from "./databaseMigrationHead.ts";
import {
  cleanupRetiredThreadFilesystem,
  type RetiredThreadFilesystemPaths,
} from "./RetiredThreadAttachmentCleanup.ts";
import { initializeV2Database } from "./initializeV2Database.ts";
import { refreshLegacyV1Snapshot } from "./refreshLegacyV1Snapshot.ts";
// SCIENT-FORK:START — interrupted-repair recovery, apart from DatabaseMaintenance so CLI
// commands that only open the database do not load the maintenance module.
import * as ScientSearchRebuildRecovery from "./ScientSearchRebuildRecovery.ts";
// SCIENT-FORK:END
import * as ServerConfig from "../config.ts";
import * as ServerOwnership from "../serverOwnership.ts";

// SCIENT-FORK:START — the launcher compares desktop releases, not server package versions.
const migrationGuardJson = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    writtenByAppVersion: Schema.String,
    highestAppliedMigration: Schema.Int,
    incompatibleBelowVersion: Schema.String,
  }),
);
const encodeMigrationGuard = Schema.encodeSync(migrationGuardJson);
const decodeMigrationGuard = Schema.decodeUnknownOption(migrationGuardJson);
// SCIENT-FORK:END

export const WAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024;

export const SqliteClientLayer = Context.Reference<typeof NodeSqliteClient.layer>(
  "t3/persistence/Sqlite/SqliteClientLayer",
  { defaultValue: () => NodeSqliteClient.layer },
);

export class ServerOwnsDatabaseError extends Schema.TaggedError<ServerOwnsDatabaseError>()(
  "ServerOwnsDatabaseError",
  { stateDir: Schema.String },
) {
  override get message(): string {
    return `Another Scient process, usually a running server, owns ${this.stateDir}, and this CLI would change its database schema. Use the \`scient\` that matches the running server, or stop that server, then retry. The database was not changed.`;
  }

  override get [CliError.userMessage]() {
    return this.message;
  }
}

// SQLITE_CORRUPT and SQLITE_NOTADB; node:sqlite reports extended codes whose low byte is the primary code.
const DAMAGED_SQLITE_CODES = new Set([11, 26]);

const causeHasSqliteCode = (error: unknown, matches: (code: number) => boolean): boolean => {
  const seen = new Set<unknown>();
  let cause = error;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.errcode === "number" && matches(cause.errcode)) return true;
    cause = cause.cause;
  }
  return false;
};

const isDamagedDatabase = (error: SqlError.SqlError): boolean =>
  causeHasSqliteCode(error.cause, (code) => DAMAGED_SQLITE_CODES.has(code & 0xff));

// SQLITE_CORRUPT_INDEX: an index lost the entry of a row that is being deleted. The row itself is intact.
export const isMissingIndexEntry = (error: unknown): boolean =>
  causeHasSqliteCode(error, (code) => code === 779);

// Keeps the SqlError type so callers' error channels do not change; the original stays as the cause.
const damagedDatabaseError = (dbPath: string, cause: SqlError.SqlError) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause,
      operation: "open",
      // SCIENT-FORK: user-visible recovery text names Scient.
      message: `The Scient database at ${dbPath} is damaged or is not a SQLite database, so Scient cannot start. To recover, quit Scient, then move that file and any -wal and -shm files next to it out of the folder, or replace them with a backup. Scient creates a new database on the next start.`,
    }),
  });

// CLI commands open the server's database from another process; migrating behind its owner changes the schema it runs on.
const runMigrationsAsOwner = Effect.fn("SqlitePersistence.runMigrationsAsOwner")(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  yield* ServerOwnership.holdServerOwnershipLock(serverRuntimeStatePath).pipe(
    Effect.catchTags({
      ServerAlreadyRunningError: ({ stateDir }) =>
        Effect.fail(new ServerOwnsDatabaseError({ stateDir })),
    }),
  );
  const sql = yield* SqlClient.SqlClient;
  // Existing databases need doctor's offline VACUUM to add pointer maps for this mode.
  const tables = yield* sql<{
    readonly count: number;
  }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
  if (tables[0]?.count === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
  yield* sql`PRAGMA journal_mode = WAL;`;
  yield* runMigrations();
}, Effect.scoped);

/**
 * The last database setup in this process: file check, open, pragmas and migrations. Full
 * telemetry reports it with the startup event.
 */
export const lastSetup: { durationMs?: number; migrated?: boolean } = {};
// Set when a database file starts to open, so the setup time includes the file check and the open.
let openStartedAtMs: number | undefined;

const makeLayerSetup = <E, R>(
  migrate: Effect.Effect<unknown, E, R>,
  // SCIENT-FORK: retired thread files are cleaned beside the database they belonged to.
  filesystemPaths?: RetiredThreadFilesystemPaths,
  options?: {
    readonly cli?: boolean;
    readonly writeMigrationGuard?: (input: {
      readonly highestAppliedMigration: number;
      readonly migrationsApplied: boolean;
    }) => Effect.Effect<void>;
  },
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const cli = options?.cli === true;
      const startedAtMs = openStartedAtMs ?? (yield* Clock.currentTimeMillis);
      openStartedAtMs = undefined;
      // CLI and server write from separate processes; wait rather than fail with SQLITE_BUSY.
      yield* sql`PRAGMA busy_timeout = 5000;`;
      const { latest } = yield* checkMigrations();
      yield* sql`PRAGMA foreign_keys = ON;`;
      // SCIENT-FORK:START — preserve committed scientific work across power loss.
      yield* sql`PRAGMA synchronous = FULL;`;
      // SCIENT-FORK:END
      if (cli) {
        if (latest < BUILD_MIGRATION_HEAD) {
          yield* sql`PRAGMA temp_store = FILE;`;
          yield* migrate;
        } else {
          // A running server owns WAL checkpointing; avoid synchronous checkpoints on a large WAL.
          yield* sql`PRAGMA wal_autocheckpoint = 0;`;
        }
        yield* sql`PRAGMA temp_store = MEMORY;`;
      } else {
        // Existing databases need doctor's offline VACUUM to add pointer maps for this mode.
        const tables = yield* sql<{
          readonly count: number;
        }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
        if (tables[0]?.count === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
        yield* sql`PRAGMA journal_mode = WAL;`;
        // macOS fsync misses drive caches; F_FULLFSYNC flushes them at checkpoints and is ignored elsewhere.
        yield* sql`PRAGMA checkpoint_fullfsync = ON;`;
        // PASSIVE checkpoints retain peak WAL size until the last connection closes.
        yield* sql.unsafe(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
        if (latest < BUILD_MIGRATION_HEAD) {
          // Index builds sort the entire history. Let SQLite spill to disk on the writer worker.
          yield* sql`PRAGMA temp_store = FILE;`;
          yield* migrate;
        }
        yield* sql`PRAGMA temp_store = MEMORY;`;
        // Collecting stats scans every page, and stale small-table stats cause scans after growth; use indexes by default.
        // Connections cache stats; reload after deleting them.
        const statTables = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'`;
        if (statTables.length > 0) {
          yield* sql`DELETE FROM sqlite_stat1;`;
          yield* sql`ANALYZE sqlite_schema;`;
        }
      }
      // SCIENT-FORK:START — fast-path exact ledger check skips loading all 33 migration modules on
      // current databases; falls back to full scientMigrator on pending/legacy/invalid ledgers.
      const { ensureScientSchemaReady } = yield* Effect.promise(
        () => import("../orchestration-v2/scient-fork/scientMigrationFastCheck.ts"),
      );
      const scientExecuted = yield* ensureScientSchemaReady(sql);
      // Record migration guard on every startup so Windows versioned-release rollback can
      // fail closed unless compatibility is proven, and never rolls back across applied migrations.
      if (options?.writeMigrationGuard !== undefined) {
        const { SCIENT_MIGRATION_HEAD } = yield* Effect.promise(
          () => import("../orchestration-v2/scient-fork/scientMigrationManifest.ts"),
        );
        yield* options.writeMigrationGuard({
          highestAppliedMigration: BUILD_MIGRATION_HEAD + SCIENT_MIGRATION_HEAD,
          migrationsApplied: latest < BUILD_MIGRATION_HEAD || scientExecuted.length > 0,
        });
      }
      // SCIENT-FORK:END
      if (filesystemPaths !== undefined) {
        yield* cleanupRetiredThreadFilesystem(filesystemPaths);
      }
      lastSetup.durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAtMs);
      lastSetup.migrated = latest < BUILD_MIGRATION_HEAD;
    }).pipe(Effect.withSpan("Sqlite.setup")),
  );

const layerSetup = makeLayerSetup(runMigrations());

const makeLayerFromPath = <E, R>(
  makeSetup: (
    dbPath: string,
    filesystemPaths: RetiredThreadFilesystemPaths,
    writeMigrationGuard: (input: {
      readonly highestAppliedMigration: number;
      readonly migrationsApplied: boolean;
    }) => Effect.Effect<void>,
  ) => Layer.Layer<never, E, R>,
  options?: { readonly workers?: boolean },
) =>
  Effect.fn("makeSqlitePersistenceLive")(function* (dbPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sqliteClientLayer = yield* SqliteClientLayer;
    const workers = options?.workers ?? true;
    openStartedAtMs = yield* Clock.currentTimeMillis;
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

    const stateDir = path.dirname(dbPath);
    const openError = <A>(error: A) =>
      SqlError.isSqlError(error) && isDamagedDatabase(error)
        ? damagedDatabaseError(dbPath, error)
        : error;
    const resolved = yield* fs.realPath(dbPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (resolved === undefined) {
      const error = missingDatabaseError(dbPath);
      if (error) return yield* error;
    } else if (yield* fs.exists(`${resolved}-wal`)) {
      yield* checkDatabaseFile(dbPath, { sqliteClientLayer }).pipe(
        // On contention the worker waits up to five seconds without blocking the event loop.
        Effect.catchIf(isDatabaseBusy, () =>
          checkDatabaseFile(dbPath, { writerWorker: true, sqliteClientLayer }),
        ),
        Effect.mapError(openError),
      );
    }
    // SCIENT-FORK:START — fail closed after a crash between migration and guard publication.
    const writeMigrationGuard = Effect.fn("Sqlite.writeMigrationGuard")(function* (input: {
      readonly highestAppliedMigration: number;
      readonly migrationsApplied: boolean;
    }) {
      const version = (yield* HostProcess.Environment).SCIENT_DESKTOP_RELEASE_VERSION;
      if (!version || !parseSemver(version)) return;
      const guardPath = path.join(stateDir, "database-migration-version.json");
      const guardTmp = `${guardPath}.tmp`;
      const existing = yield* fs.readFileString(guardPath).pipe(
        Effect.map((raw) => Option.getOrUndefined(decodeMigrationGuard(raw))),
        Effect.orElseSucceed(() => undefined),
      );
      let incompatibleBelowVersion = version;
      if (
        existing &&
        parseSemver(existing.incompatibleBelowVersion) &&
        parseSemver(existing.writtenByAppVersion)
      ) {
        if (
          compareSemverVersions(existing.incompatibleBelowVersion, version) > 0 ||
          (!input.migrationsApplied &&
            existing.highestAppliedMigration === input.highestAppliedMigration)
        ) {
          incompatibleBelowVersion = existing.incompatibleBelowVersion;
        }
      }
      const payload = `${encodeMigrationGuard({
        schemaVersion: 1,
        writtenByAppVersion: version,
        highestAppliedMigration: input.highestAppliedMigration,
        incompatibleBelowVersion,
      })}\n`;
      yield* fs.writeFileString(guardTmp, payload).pipe(
        Effect.andThen(fs.rename(guardTmp, guardPath)),
        Effect.catch(() => fs.remove(guardTmp, { force: true }).pipe(Effect.ignore)),
      );
    });
    // SCIENT-FORK:END
    return Layer.provideMerge(
      makeSetup(
        dbPath,
        {
          stateDir,
          attachmentsDir: path.join(stateDir, "attachments"),
          terminalLogsDir: path.join(stateDir, "logs", "terminals"),
          providerLogsDir: path.join(stateDir, "logs", "provider"),
        },
        writeMigrationGuard,
      ),
      sqliteClientLayer({
        filename: dbPath,
        ...(workers
          ? {
              readerWorker: true,
              // A slow disk then delays writes instead of freezing every client.
              writerWorker: true,
            }
          : {}),
        spanAttributes: {
          "db.name": path.basename(dbPath),
          "service.name": "t3code-server",
        },
      }),
    ).pipe(
      Layer.catchTag("SqlError", (error) =>
        Layer.effect(SqlClient.SqlClient, Effect.fail(openError(error))),
      ),
    );
  }, Layer.unwrap);

export const layerFromPath = makeLayerFromPath((_dbPath, filesystemPaths, writeMigrationGuard) =>
  makeLayerSetup(runMigrations(), filesystemPaths, { writeMigrationGuard }),
);

// SCIENT-FORK:START — in a test run the first database is migrated once for every process
// (testUtils/databaseImage.setup.ts). Tests of the migrations themselves use the second one.
// It has its own setup: a setup layer both used would run for one of two databases built together.
export const layerMemory = NodeSqliteClient.layerMemory(
  layerSetup,
  (globalThis as { [key: symbol]: NodeSqliteClient.SharedSnapshot | undefined })[
    Symbol.for("scient.test.databaseImage")
  ],
);
export const layerMemoryMigratedHere = NodeSqliteClient.layerMemory(
  makeLayerSetup(runMigrations()),
);
// SCIENT-FORK:END

const makeLayerConfig = <E, R>(
  fromPath: (dbPath: string) => Layer.Layer<SqlClient.SqlClient, E, R>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      yield* initializeV2Database(dbPath);
      // SCIENT-FORK:START — repair recovery and the V1 snapshot refresh run once the schema is current.
      return Layer.provideMerge(
        Layer.effectDiscard(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            // A repair that stopped after VACUUM left search pointing at renumbered rows.
            yield* ScientSearchRebuildRecovery.recoverInterruptedRepair(dbPath);
            yield* refreshLegacyV1Snapshot(dbPath).pipe(
              Effect.timed,
              Effect.tap(([duration, recoveredThreadCount]) =>
                recoveredThreadCount === 0
                  ? Effect.void
                  : Effect.logInfo("Recovered V1 conversations missing from the V2 snapshot", {
                      recoveredThreadCount,
                      durationMs: Duration.toMillis(duration),
                    }),
              ),
              Effect.catch((cause) =>
                Effect.gen(function* () {
                  yield* sql`UPDATE scient_legacy_reconciliation_state SET last_error = ${cause.message} WHERE id = 1`;
                  yield* Effect.logWarning(cause.message);
                }),
              ),
            );
          }),
        ),
        fromPath(dbPath),
      );
      // SCIENT-FORK:END
    }),
  );

export const layerConfig = makeLayerConfig(layerFromPath);

/** For CLI commands: pending migrations run only while no server owns the Scient home. */
export const layerCliConfig = makeLayerConfig(
  makeLayerFromPath(
    (_dbPath, filesystemPaths, writeMigrationGuard) =>
      makeLayerSetup(runMigrationsAsOwner(), filesystemPaths, { cli: true, writeMigrationGuard }),
    {
      workers: false,
    },
  ),
);
