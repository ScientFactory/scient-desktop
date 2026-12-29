import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "@effect/vitest";
import { generate } from "drizzle-kit/cli";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makePgliteRelayDb } from "../../testkit/PGliteRelayDb.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";

const jobKey = "20261228095028_delivery_attempts_job_key";

it.effect("the relay deploy has no pending schema changes to generate", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));
    const result = yield* Effect.promise(() =>
      generate({
        dialect: "postgresql",
        schema: path.join(root, "src/persistence/schema.ts"),
        out: path.join(root, "migrations/postgres"),
        explain: true,
      }),
    );
    expect(result.status).toBe("no_changes");
  }).pipe(Effect.provide(NodeServices.layer)),
);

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
      // Model the Alchemy Postgres batch. Only the migration name is needed to observe commit.
      await pg.exec("CREATE TABLE relay_migrations (name text PRIMARY KEY)");
      const statements = migration
        .split("--> statement-breakpoint")
        .map((sql) => sql.trim())
        .filter(Boolean);
      const timeouts = `SELECT current_setting('lock_timeout') AS lock_wait,
        current_setting('statement_timeout') AS statement_limit`;
      const defaults = (await pg.query(timeouts)).rows;
      const migrate = () =>
        pg.transaction(async (tx) => {
          for (const statement of statements) {
            if (statement.startsWith("ALTER TABLE")) {
              expect((await tx.query(timeouts)).rows).toEqual([
                { lock_wait: "3s", statement_limit: "5s" },
              ]);
            }
            await tx.exec(statement);
          }
          await tx.query("INSERT INTO relay_migrations (name) VALUES ($1)", [jobKey]);
        });
      const ledger = () => pg.query("SELECT name FROM relay_migrations");
      const indexes = async () => {
        const result = await pg.query<{ name: string; oid: number; file: number }>(`
          SELECT c.relname AS name, c.oid, c.relfilenode AS file
          FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = 'relay_delivery_attempts'::regclass AND i.indisvalid AND i.indisready`);
        return Object.fromEntries(result.rows.map(({ name, oid, file }) => [name, { oid, file }]));
      };
      await pg.exec(`INSERT INTO relay_delivery_attempts (id, source_job_id, created_at, kind)
        VALUES ('old', 'job-1', '2026-12-27T00:00:00Z', 'alert'),
               ('legacy', NULL, '2026-12-27T00:01:00Z', 'alert')`);
      const originalIndexes = await indexes();
      expect(Object.keys(originalIndexes).sort()).toEqual([
        "idx_relay_delivery_attempts_created",
        "idx_relay_delivery_attempts_source_job",
        "idx_relay_delivery_attempts_user",
        "relay_delivery_attempts_pkey",
      ]);
      await expect(migrate()).rejects.toMatchObject({ code: "23502" });
      expect((await pg.query(timeouts)).rows).toEqual(defaults);
      expect(await indexes()).toEqual(originalIndexes);
      expect((await ledger()).rows).toEqual([]);
      const primaryKey = () =>
        pg.query(`SELECT pg_get_constraintdef(oid) AS key
        FROM pg_constraint WHERE conrelid = 'relay_delivery_attempts'::regclass AND contype = 'p'`);
      expect((await primaryKey()).rows).toEqual([{ key: "PRIMARY KEY (id)" }]);
      // Only this fixture has a known job for the old row.
      await pg.exec(
        "UPDATE relay_delivery_attempts SET source_job_id = 'job-2' WHERE id = 'legacy'",
      );
      await migrate();
      expect((await ledger()).rows).toEqual([{ name: jobKey }]);
      expect((await pg.query(timeouts)).rows).toEqual(defaults);
      // The names alone cannot distinguish reuse from a rebuild under the exclusive lock.
      expect(await indexes()).toEqual({
        idx_relay_delivery_attempts_created: originalIndexes.idx_relay_delivery_attempts_created,
        idx_relay_delivery_attempts_user: originalIndexes.idx_relay_delivery_attempts_user,
        relay_delivery_attempts_pkey: originalIndexes.idx_relay_delivery_attempts_source_job,
      });
      expect((await primaryKey()).rows).toEqual([{ key: "PRIMARY KEY (source_job_id)" }]);
      for (const ids of [
        ["missing-job", null],
        [null, "missing-id"],
      ]) {
        await expect(
          pg.query(
            `INSERT INTO relay_delivery_attempts (id, source_job_id, created_at, kind)
             VALUES ($1, $2, '2026-12-27T00:02:00Z', 'alert')`,
            ids,
          ),
        ).rejects.toMatchObject({ code: "23502" });
      }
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

it.effect("prunes by job only after 24 hours, retaining the boundary and recent history", () =>
  Effect.gen(function* () {
    const { pg, layer } = yield* makePgliteRelayDb;
    const now = yield* DateTime.now;
    // The old row id is no longer unique. A delete keyed by id would lose the newer claim too.
    for (const [job, minutes] of [
      ["old", 24 * 60 + 1],
      ["boundary", 24 * 60],
      ["within-day", 24 * 60 - 1],
      ["over-30-minutes", 31],
      ["new", 29],
    ] as const) {
      const createdAt = DateTime.formatIso(DateTime.subtract(now, { minutes }));
      yield* Effect.promise(() =>
        pg.query(
          "INSERT INTO relay_delivery_attempts (id, source_job_id, created_at, kind) VALUES ('shared', $1, $2, 'alert')",
          [job, createdAt],
        ),
      );
    }
    const attempts = yield* DeliveryAttempts.DeliveryAttempts.pipe(
      Effect.provide(
        DeliveryAttempts.layer.pipe(Layer.provide([layer, SecureRandom.layerWebCrypto])),
      ),
    );
    expect(yield* attempts.pruneExpired).toBe(1);
    expect(yield* attempts.pruneExpired).toBe(0);
    const kept = yield* Effect.promise(() =>
      pg.query("SELECT source_job_id FROM relay_delivery_attempts ORDER BY source_job_id"),
    );
    expect(kept.rows).toEqual([
      { source_job_id: "boundary" },
      { source_job_id: "new" },
      { source_job_id: "over-30-minutes" },
      { source_job_id: "within-day" },
    ]);
  }),
);
