/**
 * Durable repair phase: rebuild message search after a repair interrupted past VACUUM.
 *
 * Kept apart from DatabaseMaintenance so opening the database does not load the maintenance
 * module, which CLI commands that only open the database must not pay for.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { rebuildMessageSearch } from "../orchestration-v2/messageSearchIndex.ts";

/** Present while a repair has renumbered rows but not yet rebuilt message search. */
export const searchRebuildMarker = (path: Path.Path, databasePath: string) =>
  path.join(path.dirname(databasePath), "search-rebuild-required");

/** Rebuilds message search left stale by a repair that stopped after its VACUUM.
 * Runs when the database opens, before anything reads search. */
export const recoverInterruptedRepair = Effect.fn("DatabaseMaintenance.recoverInterruptedRepair")(
  function* (databasePath: string) {
    const fs = yield* FileSystem.FileSystem;
    const marker = searchRebuildMarker(yield* Path.Path, databasePath);
    if (!(yield* fs.exists(marker))) return;
    yield* Effect.logWarning("A database repair stopped before search was rebuilt; rebuilding it.");
    const sql = yield* SqlClient.SqlClient;
    const rebuilt = yield* rebuildMessageSearch(sql).pipe(Effect.exit);
    if (rebuilt._tag === "Success") return yield* fs.remove(marker, { force: true });
    // Stale row ids would match the wrong messages. An empty index matches none, so the app
    // can still open; the marker stays and the next start rebuilds. If even emptying it
    // fails, opening is refused rather than serving wrong results.
    yield* Effect.logError(
      "Could not rebuild message search; it stays empty until the next start",
      {
        cause: rebuilt.cause,
      },
    );
    yield* sql`INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search)
      VALUES ('delete-all')`;
  },
);
