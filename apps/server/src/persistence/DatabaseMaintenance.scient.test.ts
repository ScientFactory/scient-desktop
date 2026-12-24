import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerOwnership from "../serverOwnership.ts";
import * as DatabaseMaintenance from "./DatabaseMaintenance.ts";
import * as ScientSearchRebuildRecovery from "./ScientSearchRebuildRecovery.ts";
import * as Sqlite from "./Sqlite.ts";

// A server run that accepts a Settings repair request, then waits to be stopped for it.
const requestRepair = (request: {
  readonly file: FileSystem.File.Info;
  readonly requestedAt: number;
  readonly restart: Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const pending = yield* DatabaseMaintenance.ReclaimOnExit;
    if (!pending) return yield* Effect.die("Missing restart handler");
    yield* Deferred.succeed(pending, { ...request, autoVacuum: 0 });
    return yield* Effect.never;
  });

// A repair interrupted part-way, or raced by another server, must not lose or corrupt data.
it.layer(DatabaseMaintenance.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "DatabaseMaintenance (Scient)",
  (it) => {
    it.effect("rebuilds message search when a repair stopped after its VACUUM", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-marker-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        const searchRows = Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM orchestration_v2_message_search
            WHERE orchestration_v2_message_search MATCH 'needle'`;
        });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES ('message-1', 'thread-1', NULL, NULL, 'user', 0,
              '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z', '{"text":"needle"}')`;
          // The state a repair leaves if it stops between VACUUM and the rebuild.
          yield* sql`INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search)
            VALUES ('delete-all')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        const marker = ScientSearchRebuildRecovery.searchRebuildMarker(path, dbPath);
        yield* fs.writeFileString(marker, "");
        // Opening the database through the server path recovers it before anything reads search.
        const found = yield* Effect.gen(function* () {
          yield* ScientSearchRebuildRecovery.recoverInterruptedRepair(dbPath);
          return yield* searchRows;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        assert.equal(found[0]!.count, 1);
        assert.isFalse(yield* fs.exists(marker));
      }).pipe(Effect.scoped),
    );
    it.effect("serves an empty search, never a stale one, when the rebuild fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-failed-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        const marker = ScientSearchRebuildRecovery.searchRebuildMarker(path, dbPath);
        const indexed = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          // A stale entry, as a renumbering VACUUM leaves it, and a rebuild that cannot read.
          yield* sql`INSERT INTO orchestration_v2_message_search (rowid, text) VALUES (1, 'needle')`;
          yield* sql`ALTER TABLE orchestration_v2_projection_messages RENAME TO unreadable_messages`;
          yield* fs.writeFileString(marker, "");
          yield* ScientSearchRebuildRecovery.recoverInterruptedRepair(dbPath);
          return yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM orchestration_v2_message_search
            WHERE orchestration_v2_message_search MATCH 'needle'`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        assert.equal(indexed[0]!.count, 0);
        assert.isTrue(yield* fs.exists(marker), "the next start retries the rebuild");
      }).pipe(Effect.scoped),
    );
    it.effect("does not repair a database another server has started on meanwhile", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-reclaim-owner-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        const statePath = path.join(baseDir, "userdata", "server-runtime.json");
        const failure = DatabaseMaintenance.reclaimFailurePath(path, dbPath);
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA auto_vacuum = NONE`;
          yield* sql`VACUUM`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        const restarted = yield* Deferred.make<void>();
        const clock = yield* Clock.Clock;
        const file = yield* fs.stat(dbPath);
        const requestedAt = yield* Clock.currentTimeMillis;
        yield* Effect.gen(function* () {
          // A successor server owns the home before the repair starts.
          yield* ServerOwnership.holdServerOwnershipForMaintenance(statePath);
          yield* DatabaseMaintenance.withReclaimOnExit(
            { dbPath, serverRuntimeStatePath: statePath },
            requestRepair({
              file,
              requestedAt,
              restart: Deferred.succeed(restarted, undefined).pipe(Effect.asVoid),
            }),
          ).pipe(Effect.provideService(Clock.Clock, { ...clock, sleep: () => Effect.void }));
        }).pipe(Effect.scoped);
        assert.include(yield* fs.readFileString(failure), "kept the database open");
        assert.isTrue(yield* Deferred.isDone(restarted), "the restart still follows");
        const mode = yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`,
        ).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));
        assert.equal(mode[0]?.auto_vacuum, 0);
      }).pipe(Effect.scoped),
    );
    it.effect("holds the maintenance lock while the requested repair runs", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-reclaim-lock-" });
        const dbPath = path.join(baseDir, "userdata", "statev2.sqlite");
        const statePath = path.join(baseDir, "userdata", "server-runtime.json");
        // A server launched meanwhile sees this and waits for the repair instead of failing.
        const maintenanceMarker = path.join(path.dirname(statePath), "maintenance-in-progress");
        yield* Effect.void.pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA auto_vacuum = NONE`;
          yield* sql`VACUUM`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        const file = yield* fs.stat(dbPath);
        const requestedAt = yield* Clock.currentTimeMillis;
        const clock = yield* Clock.Clock;
        const markerSeen: boolean[] = [];
        yield* DatabaseMaintenance.withReclaimOnExit(
          { dbPath, serverRuntimeStatePath: statePath },
          requestRepair({ file, requestedAt, restart: Effect.void }),
        ).pipe(
          Effect.provideService(Clock.Clock, { ...clock, sleep: () => Effect.void }),
          Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            stat: (target) =>
              (path.basename(target) === "statev2.sqlite"
                ? fs
                    .exists(maintenanceMarker)
                    .pipe(Effect.tap((seen) => Effect.sync(() => markerSeen.push(seen))))
                : Effect.void
              ).pipe(Effect.andThen(fs.stat(target))),
          }),
        );
        assert.isTrue(markerSeen.length > 0 && markerSeen.every(Boolean));
        assert.isFalse(yield* fs.exists(maintenanceMarker), "released once the repair ends");
        assert.isFalse(yield* fs.exists(DatabaseMaintenance.reclaimFailurePath(path, dbPath)));
        const mode = yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`,
        ).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));
        assert.equal(mode[0]?.auto_vacuum, 2);
      }).pipe(Effect.scoped),
    );
  },
);
