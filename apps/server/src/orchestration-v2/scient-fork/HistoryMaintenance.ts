import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import { HistoryPacing } from "./HistoryPacing.ts";
import { MaintenanceTiming, readOnly } from "@t3tools/shared/nodeSqliteClient";
import { readVolume } from "../../persistence/DatabaseMaintenance.ts";
import { shareForkPage } from "./ForkBlocks.ts";
import { packProjectionPage, recordProgress, type Attempt } from "./PackedHistory.ts";
import { packSummaryPage } from "./SummaryFrames.ts";
import { packActivityPage, hasActivityPage } from "./PackedActivities.ts";
import { retireImportPage } from "./RetireImportDuplicates.ts";

const MiB = 1024 * 1024;
const WEEK = 7 * 86400000;

export const hasActiveRun = (sql: SqlClient.SqlClient) =>
  sql`SELECT 1 FROM orchestration_v2_projection_runs
   WHERE status IN ('preparing','starting','running') LIMIT 1`.pipe(
    readOnly,
    Effect.map((rows) => rows.length > 0),
  );

export const storagePressure = Effect.fn("HistoryMaintenance.pressure")(
  function* (sql: SqlClient.SqlClient, dbPath: string, runs?: Effect.Effect<boolean>) {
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
      type Checkpoint = { busy: number; log: number; checkpointed: number };
      const [state] = yield* sql<Checkpoint>`PRAGMA wal_checkpoint(NOOP)`.pipe(readOnly);
      if (!state || state.busy) return "checkpoint" as const;
      const [page] = yield* sql<{ page_size: number }>`PRAGMA page_size`.pipe(readOnly);
      if ((state.log - state.checkpointed) * (page?.page_size ?? 4096) > 256 * MiB) {
        // Once the last pinned reader exits, checkpoint even if no user wrote anything.
        const [checkpoint] = yield* sql<Checkpoint>`PRAGMA wal_checkpoint(PASSIVE)`;
        if (!checkpoint || checkpoint.busy || checkpoint.log > checkpoint.checkpointed)
          return "checkpoint" as const;
      }
    }
    const active = yield* runs ?? hasActiveRun(sql);
    return active ? ("active" as const) : ("idle" as const);
  },
  Effect.orElseSucceed(() => "unavailable" as const),
);

export type Pressure = Effect.Success<ReturnType<typeof storagePressure>> | "paused";
export type Activity = Pressure | "working" | "complete" | "retry";

// A pass drains every class fairly. New tail rows are picked up on each wake. Occasionally rewind
// all scan hints to pick up edits, rows skipped during import, and rowids changed by offline repair.
export const maintainHistory = Effect.fn("HistoryMaintenance.run")(function* (
  sql: SqlClient.SqlClient,
  pressure: Effect.Effect<Pressure>,
  report: (activity: Activity) => void,
  failures = new Map<string, number>(),
  pacing = new HistoryPacing(),
  afterPage: Effect.Effect<void> = Effect.void,
) {
  const state = yield* pressure;
  if (state !== "idle" && state !== "active") {
    report(state);
    return;
  }
  const now = yield* Clock.currentTimeMillis;
  // Consume edits atomically. Any update racing a page commit remains queued for the next pass.
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`UPDATE scient_storage_progress SET cursor=0,owner='',next_sweep=0,skipped=0
      WHERE job IN ('turn_items','context_handoffs','forks','summaries','imports','activities') AND
        ((next_sweep>0 AND (next_sweep<=${now} OR next_sweep>${now + WEEK}))
          OR EXISTS(SELECT 1 FROM scient_storage_progress WHERE job='rescan'))`;
      yield* sql`UPDATE scient_storage_progress AS p SET cursor=min(p.cursor,r.cursor)
      FROM scient_storage_progress AS r WHERE r.job='revisit_'||p.job AND p.job IN ('turn_items','context_handoffs')`;
      yield* sql`DELETE FROM scient_storage_progress WHERE job IN ('rescan','revisit_turn_items','revisit_context_handoffs')`;
    }),
  );
  // Include bookkeeping writes after an empty or deferred page. They can queue
  // behind foreground work just like payload updates.
  const timed = Effect.provideService(MaintenanceTiming, pacing.timing);
  const startSlice = Effect.gen(function* () {
    pacing.timing.waitMs = pacing.timing.writerMs = 0;
    return yield* Clock.monotonicTimeNanos;
  });
  let started = yield* startSlice;
  let mode = state;
  const between = Effect.gen(function* () {
    const elapsed = Number((yield* Clock.monotonicTimeNanos) - started) / 1e6;
    yield* Effect.sleep(pacing.delay(elapsed, mode === "active"));
    yield* afterPage;
    for (;;) {
      const next = yield* pressure;
      if (next === "idle" || next === "active") {
        mode = next;
        report("working");
        break;
      }
      report(next);
      yield* Effect.sleep(next === "paused" ? "1 second" : "5 seconds");
    }
    started = yield* startSlice;
  }).pipe(Effect.provideService(MaintenanceTiming, undefined));
  // Record the actual selection before the first fallible write. A second query
  // after rollback could see different rows, or no rows at all.
  const current: { page?: { cursor: number; count: number; owner: string } } = {};
  const attempt: Attempt = (cursor, count, owner = "") => {
    current.page = { cursor, count, owner };
  };
  const resetAttempt = () => {
    delete current.page;
  };
  const jobs = [
    [
      "context_handoffs",
      Effect.suspend(() =>
        packProjectionPage(sql, "context_handoffs", attempt, undefined, pacing.smallBatches),
      ),
    ],
    [
      "turn_items",
      Effect.suspend(() =>
        packProjectionPage(sql, "turn_items", attempt, undefined, pacing.smallBatches),
      ),
    ],
    ["forks", Effect.suspend(() => shareForkPage(sql, attempt, pacing.smallBatches))],
    ["imports", retireImportPage(sql, attempt)],
    ["summaries", packSummaryPage(sql, between, attempt)],
    ["activities", Effect.suspend(() => packActivityPage(sql, attempt, pacing.smallBatches))],
  ] as const;
  const imports = yield* hasActivityPage(sql);
  const pending = new Set(jobs.filter(([name]) => name !== "activities" || imports));
  // A bounded, in-memory head start for newly settled tools. The regular scan
  // remains authoritative across crashes, edits and reused rowids.
  let tail: { cursor: number; end: number } | undefined;
  let refreshAt = 0;
  let lastEnd = 0;
  let revisitAt = 0;
  const recent = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (nowMs >= refreshAt && (!tail || tail.cursor >= tail.end)) {
      refreshAt = nowMs + 15_000;
      const [row] = yield* sql<{
        end: number;
        cursor: number;
      }>`SELECT coalesce(max(rowid),0) AS "end",
      coalesce((SELECT cursor FROM scient_storage_progress WHERE job='turn_items'),0) AS cursor
      FROM orchestration_v2_projection_turn_items`.pipe(readOnly);
      // A run can settle without appending a new item. Check unchanged tails less often.
      const revisit = nowMs >= revisitAt || (row && row.end < lastEnd);
      tail =
        row && (row.end !== lastEnd || revisit) && row.end - row.cursor > 512
          ? { cursor: revisit ? row.end - 256 : Math.max(lastEnd, row.end - 256), end: row.end }
          : undefined;
      if (tail && revisit) revisitAt = nowMs + 60_000;
      lastEnd = row?.end ?? 0;
    }
    if (!tail || tail.cursor >= tail.end) return false;
    const advanced = yield* packProjectionPage(
      sql,
      "turn_items",
      undefined,
      tail,
      pacing.smallBatches,
    );
    if (!advanced) tail = undefined;
    return advanced;
  });
  let failed = false;
  report("working");
  while (pending.size) {
    // Never let the optional fast path starve a historical batch or consume
    // the retry budget of a different record.
    if (pacing.adaptive) {
      const visited = yield* recent.pipe(
        timed,
        Effect.catch(() => {
          tail = undefined;
          return Effect.succeed(false);
        }),
      );
      if (visited) yield* between;
      else started = yield* startSlice;
    }
    for (const job of pending) {
      const [name, page] = job;
      pacing.phase = pending.size > 1 ? "history" : name === "activities" ? "imports" : name;
      const work: Effect.Effect<boolean, Effect.Error<typeof page>> = page;
      resetAttempt();
      const result = yield* work.pipe(
        timed,
        Effect.match({ onFailure: () => null, onSuccess: (value) => value }),
      );
      if (result !== null) failures.delete(name);
      if (!result) {
        pending.delete(job);
        if (result === null) {
          failed = true;
          const attempts = (failures.get(name) ?? 0) + 1;
          failures.set(name, attempts);
          if (attempts >= 3 && current.page) {
            const { cursor, count, owner } = current.page;
            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* recordProgress(sql, name, cursor, 0, 0, count);
                  if (name === "forks" || name === "activities")
                    yield* sql`UPDATE scient_storage_progress SET owner=${owner} WHERE job=${name}`;
                }),
              )
              .pipe(timed);
            failures.delete(name);
          }
          yield* Effect.logWarning("Database cleanup deferred a history batch", { job: name });
        } else {
          const done = yield* Clock.currentTimeMillis;
          yield* sql`UPDATE scient_storage_progress SET next_sweep=${done + WEEK} WHERE job=${name} AND next_sweep=0`.pipe(
            timed,
          );
        }
      }
      yield* between;
    }
  }
  report(failed ? "retry" : "complete");
});
