import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import { readVolume } from "../../persistence/DatabaseMaintenance.ts";
import { shareForkPage } from "./ForkBlocks.ts";
import { packProjectionPage } from "./PackedHistory.ts";
import { packSummaryPage } from "./SummaryFrames.ts";
import { retireImportPage } from "./RetireImportDuplicates.ts";

const MiB = 1024 * 1024;
const WEEK = 7 * 86400000;

export const storagePressure = Effect.fn("HistoryMaintenance.pressure")(
  function* (sql: SqlClient.SqlClient, dbPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const database = yield* fs.realPath(dbPath);
    const volume = yield* readVolume(path.dirname(database));
    if (volume.freeBytes < 512 * MiB) return "low-space" as const;
    const wal = yield* fs.stat(database + "-wal").pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    // A completed checkpoint can leave a large reusable WAL. Only uncheckpointed frames indicate
    // pressure. PASSIVE never waits for a reader or forces a truncation.
    if (wal && Number(wal.size) > 256 * MiB) {
      const [checkpoint] = yield* sql<{
        busy: number;
        log: number;
        checkpointed: number;
      }>`PRAGMA wal_checkpoint(PASSIVE)`;
      if (!checkpoint || checkpoint.busy || checkpoint.log > checkpoint.checkpointed)
        return "checkpoint" as const;
    }
    const active = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
   WHERE status IN ('preparing','starting','running') LIMIT 1`.pipe(readOnly);
    return active.length ? ("active" as const) : ("idle" as const);
  },
  Effect.orElseSucceed(() => "unavailable" as const),
);

export type Pressure = Effect.Success<ReturnType<typeof storagePressure>> | "paused";
export type Activity = Pressure | "working" | "complete" | "retry";

// On persistent page errors, leave source data alone and defer the smallest safe
// range until the next sweep. A transient disk error must not disable a whole job.
const deferPage = Effect.fn("HistoryMaintenance.deferPage")(function* (
  sql: SqlClient.SqlClient,
  name: string,
) {
  yield* sql`INSERT OR IGNORE INTO scient_storage_progress(job,cursor) VALUES (${name},0)`;
  if (name === "forks") {
    yield* sql`UPDATE scient_storage_progress SET (owner,cursor,skipped)=(
      SELECT thread_id,max(position),skipped+count(*) FROM (
        SELECT thread_id,position FROM scient_fork_history WHERE (thread_id,position)>(owner,cursor)
        ORDER BY thread_id,position LIMIT 32
      ) GROUP BY thread_id ORDER BY thread_id LIMIT 1
    ) WHERE job='forks'`;
    return;
  }
  const table =
    name === "imports"
      ? "scient_legacy_reconciliation_changes"
      : name === "summaries"
        ? "scient_history_bodies"
        : "orchestration_v2_projection_" + name;
  yield* sql`UPDATE scient_storage_progress SET (cursor,skipped)=(
    SELECT coalesce(max(pos),cursor),skipped+count(*) FROM (
      SELECT rowid AS pos FROM ${sql(table)} WHERE rowid>cursor ORDER BY rowid LIMIT ${name === "summaries" ? 1 : 128}
    )
  ) WHERE job=${name}`;
});

// A pass drains every class fairly. New tail rows are picked up on each wake. Occasionally rewind
// all scan hints to pick up edits, rows skipped during import, and rowids changed by offline repair.
export const maintainHistory = Effect.fn("HistoryMaintenance.run")(function* (
  sql: SqlClient.SqlClient,
  pressure: Effect.Effect<Pressure>,
  report: (activity: Activity) => void,
  failures = new Map<string, number>(),
) {
  const state = yield* pressure;
  if (state !== "idle" && state !== "active") {
    report(state);
    return;
  }
  const now = yield* Clock.currentTimeMillis;
  yield* sql`UPDATE scient_storage_progress SET cursor=0,owner='',next_sweep=0,skipped=0
  WHERE next_sweep>0 AND (next_sweep<=${now} OR next_sweep>${now + WEEK})`;
  let started = yield* Clock.monotonicTimeNanos;
  let mode = state;
  const between = Effect.gen(function* () {
    const elapsed = Number((yield* Clock.monotonicTimeNanos) - started) / 1e6;
    // Keep the writer available. Reduce the duty cycle from 10% to 2% during provider runs.
    yield* Effect.sleep(Math.max(10, elapsed * (mode === "idle" ? 9 : 49)));
    for (;;) {
      const next = yield* pressure;
      if (next === "idle" || next === "active") {
        mode = next;
        report("working");
        break;
      }
      report(next);
      yield* Effect.sleep(next === "paused" ? "5 seconds" : "1 minute");
    }
    started = yield* Clock.monotonicTimeNanos;
  });
  const jobs = [
    ["context_handoffs", packProjectionPage(sql, "context_handoffs")],
    ["turn_items", packProjectionPage(sql, "turn_items")],
    ["forks", shareForkPage(sql)],
    ["imports", retireImportPage(sql)],
    ["summaries", packSummaryPage(sql, between)],
  ] as const;
  const pending = new Set(jobs);
  let failed = false;
  report("working");
  while (pending.size) {
    for (const job of pending) {
      const [name, page] = job;
      const work: Effect.Effect<boolean, Effect.Error<typeof page>> = page;
      const result = yield* work.pipe(
        Effect.match({ onFailure: () => null, onSuccess: (value) => value }),
      );
      if (result !== null) failures.delete(name);
      if (!result) {
        pending.delete(job);
        if (result === null) {
          failed = true;
          const attempts = (failures.get(name) ?? 0) + 1;
          failures.set(name, attempts);
          if (attempts >= 3) {
            yield* sql.withTransaction(deferPage(sql, name));
            failures.delete(name);
          }
          yield* Effect.logWarning("Database cleanup deferred a history batch", { job: name });
        } else {
          const done = yield* Clock.currentTimeMillis;
          yield* sql`UPDATE scient_storage_progress SET next_sweep=${done + WEEK} WHERE job=${name} AND next_sweep=0`;
        }
      }
      yield* between;
    }
  }
  report(failed ? "retry" : "complete");
});
