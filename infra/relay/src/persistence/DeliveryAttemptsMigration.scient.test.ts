import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const jobKey = "20261228095028_delivery_attempts_job_key";

it.effect("keeps existing claims and rejects missing job IDs without losing the previous key", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* path.fromFileUrl(new URL("../../migrations/postgres/", import.meta.url));
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create()),
      (db) => Effect.promise(() => db.close()),
    );
    for (const name of (yield* fs.readDirectory(dir)).toSorted()) {
      if (name >= jobKey) break;
      const sql = yield* fs.readFileString(path.join(dir, name, "migration.sql"));
      yield* Effect.promise(() => pg.exec(sql));
    }
    const migration = yield* fs.readFileString(path.join(dir, jobKey, "migration.sql"));
    yield* Effect.promise(async () => {
      const migrate = () => pg.transaction((tx) => tx.exec(migration));
      await pg.exec(`INSERT INTO relay_delivery_attempts (id, source_job_id, created_at, kind)
        VALUES ('old', 'job-1', '2026-12-27T00:00:00Z', 'alert'),
               ('legacy', NULL, '2026-12-27T00:01:00Z', 'alert')`);
      await expect(migrate()).rejects.toMatchObject({ code: "23502" });
      const primaryKey = () =>
        pg.query(`SELECT pg_get_constraintdef(oid) AS key
        FROM pg_constraint WHERE conrelid = 'relay_delivery_attempts'::regclass AND contype = 'p'`);
      expect((await primaryKey()).rows).toEqual([{ key: "PRIMARY KEY (id)" }]);
      // Only this fixture has a known job for the old row.
      await pg.exec(
        "UPDATE relay_delivery_attempts SET source_job_id = 'job-2' WHERE id = 'legacy'",
      );
      await migrate();
      expect((await primaryKey()).rows).toEqual([{ key: "PRIMARY KEY (source_job_id)" }]);
      const retry =
        await pg.query(`INSERT INTO relay_delivery_attempts (id, source_job_id, created_at, kind)
        VALUES ('retry', 'job-1', '2026-12-27T00:02:00Z', 'alert')
        ON CONFLICT (source_job_id) DO NOTHING RETURNING id`);
      expect(retry.rows).toEqual([]);
      const kept = await pg.query(
        "SELECT id, source_job_id FROM relay_delivery_attempts ORDER BY source_job_id",
      );
      expect(kept.rows).toEqual([
        { id: "old", source_job_id: "job-1" },
        { id: "legacy", source_job_id: "job-2" },
      ]);
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);
