import { DatabaseReclaimError, type DatabaseStorageStatus } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

// SCIENT-FORK:START — the notice names this installation, never a bare `t3` on PATH
import type { BackgroundPolicySnapshot } from "@t3tools/contracts";
import * as Config from "effect/Config";
import { BackgroundPolicy } from "../background/BackgroundPolicy.ts";
import { HistoryPacing, historySpeed } from "../orchestration-v2/scient-fork/HistoryPacing.ts";
import { MaintenanceTiming } from "@t3tools/shared/nodeSqliteClient";
import { resolveCliCommand } from "../cli/invocation.ts";
// SCIENT-FORK:END
import * as ServerConfig from "../config.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as DatabaseMaintenance from "./DatabaseMaintenance.ts";
import { forkParked } from "../serverActivation.ts";
// SCIENT-FORK:START — archived handoff history moves to shared bodies, and fork handoff
// history to ranges, in the background.
import {
  hasActiveRun,
  maintainHistory,
  storagePressure,
  type Activity,
} from "../orchestration-v2/scient-fork/HistoryMaintenance.ts";
import { shareLegacyContextHistories } from "../orchestration-v2/scient-fork/ContextHistorySource.ts";
import { convertForkHandoffHistory } from "../orchestration-v2/scient-fork/ForkHandoffRanges.ts";
// SCIENT-FORK:END

// Bound each reclaim pass to one minute of churn.
const RECLAIM_PAGES_PER_PASS = 1024;
const RECLAIM_BATCH_SIZE = 4;
const COMPACTION_INTERVAL = Duration.hours(6);

export class DatabaseStorage extends Context.Service<
  DatabaseStorage,
  {
    /** Return free pages to the filesystem on databases with incremental auto_vacuum. */
    readonly reclaim: Effect.Effect<void>;
    // SCIENT-FORK: online optimization is independent of the offline restart action.
    readonly optimizeHistory: (
      action: "pause" | "optimize" | "boost" | "automatic",
    ) => Effect.Effect<void, DatabaseReclaimError>;
    /** Current file accounting, re-published after each maintenance pass. Null until first read. */
    readonly status: Stream.Stream<DatabaseStorageStatus | null>;
    /** Checks free space, then stops the server; its shutdown runs the offline repair. */
    readonly requestReclaim: Effect.Effect<void, DatabaseReclaimError>;
  }
>()("t3/persistence/DatabaseStorage") {}

/** Stops this server so its desktop app or background service starts it again; null when run by hand. */
export const ServerRestart = Context.Reference<Effect.Effect<void> | null>(
  "t3/persistence/DatabaseStorage/ServerRestart",
  { defaultValue: () => null },
);

const formatGiB = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const statusRef = yield* SubscriptionRef.make<DatabaseStorageStatus | null>(null);
  const restart = yield* ServerRestart;
  const pending = yield* DatabaseMaintenance.ReclaimOnExit;
  const failure = DatabaseMaintenance.reclaimFailurePath(path, config.dbPath);
  let reclaimFailure = Option.getOrUndefined(yield* fs.readFileString(failure).pipe(Effect.option));

  // The notice shows this verbatim; quote for the host's shell.
  // SCIENT-FORK:START — absolute invocation of this installation (desktop shim, binary, or runtime + entry)
  const compactCommand = yield* resolveCliCommand(["doctor", "--base-dir", config.baseDir]);
  // SCIENT-FORK:END
  // doctor --base-dir targets userdata, not implicit dev homes; suppress status to avoid touching the live install.
  const doctorTargetsThisDatabase =
    path.resolve(config.dbPath) ===
    path.resolve(config.baseDir, "userdata", path.basename(config.dbPath));
  const openedFile =
    restart && pending && doctorTargetsThisDatabase
      ? yield* fs.stat(config.dbPath).pipe(Effect.orElseSucceed(() => null))
      : null;
  // Only VACUUM changes these, and doctor refuses to VACUUM while a server has the database open.
  let layout:
    | {
        readonly pageSize: number;
        readonly autoVacuum: number;
        readonly incrementalVacuum: boolean;
      }
    | undefined;
  const readLayout = Effect.suspend(() =>
    layout !== undefined
      ? Effect.succeed(layout)
      : Effect.gen(function* () {
          const size = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
          const mode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
          const autoVacuum = mode[0]?.auto_vacuum ?? 0;
          layout = {
            pageSize: size[0]?.page_size ?? 0,
            autoVacuum,
            incrementalVacuum: autoVacuum === 2,
          };
          return layout;
        }),
  );
  const readPages = Effect.gen(function* () {
    const { pageSize, incrementalVacuum } = yield* readLayout;
    const pages = yield* sql<{ readonly page_count: number }>`PRAGMA page_count`;
    const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
    return {
      databaseBytes: (pages[0]?.page_count ?? 0) * pageSize,
      reclaimableBytes: (free[0]?.freelist_count ?? 0) * pageSize,
      incrementalVacuum,
    };
  });
  // SCIENT-FORK:START — conversion statistics are cumulative, separate from actual free pages.
  const wake = yield* Queue.sliding<void>(1);
  let paused =
    (yield* sql`SELECT 1 FROM scient_storage_progress WHERE job='paused' AND cursor=1`).length > 0;
  let activity: Activity = paused ? "paused" : "idle";
  const policy = Option.getOrUndefined(yield* Effect.serviceOption(BackgroundPolicy));
  const adaptive = yield* Config.Boolean("SCIENT_ADAPTIVE_HISTORY").pipe(
    Config.withDefault(true),
    Effect.orElseSucceed(() => false),
  );
  const pacing = new HistoryPacing(adaptive);
  let reclaimedBytes = 0;
  let nextSample = 0;
  let snapshot: BackgroundPolicySnapshot | undefined;
  let active = false;
  // Sample activity separately from the per-slice disk and WAL guards.
  const disk = storagePressure(
    sql,
    config.dbPath,
    Effect.sync(() => active),
  ).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
  const pressure = Effect.gen(function* () {
    if (paused) return "paused" as const;
    const now = yield* Clock.currentTimeMillis;
    if (now >= nextSample || nextSample - now > 500) {
      const run = yield* hasActiveRun(sql).pipe(Effect.option);
      if (Option.isNone(run)) return "unavailable" as const;
      active = run.value;
      snapshot = policy ? yield* policy.snapshot : undefined;
      pacing.blocked = policy ? !(yield* policy.shouldRunHostWork) : false;
      nextSample = now + 500;
    }
    pacing.select(historySpeed(snapshot, active, pacing.requested));
    if (pacing.blocked) {
      pacing.backOff();
      return "unavailable" as const;
    }
    const state = yield* disk;
    if (state !== "idle" && state !== "active") pacing.backOff();
    return paused ? ("paused" as const) : state;
  });
  const historyStatus = sql<{ packed: number; removed: number; avoided: number; skipped: number }>`
   SELECT coalesce(sum(CASE WHEN job<>'imports' THEN converted ELSE 0 END),0) AS packed,
   coalesce(sum(CASE WHEN job='imports' THEN converted ELSE 0 END),0) AS removed,
   coalesce(sum(saved_bytes),0) AS avoided,coalesce(sum(skipped),0) AS skipped FROM scient_storage_progress`;
  // SCIENT-FORK:END
  const publishStatus = Effect.gen(function* () {
    if (!doctorTargetsThisDatabase) return;
    const { databaseBytes, reclaimableBytes, incrementalVacuum } = yield* readPages;
    const next: DatabaseStorageStatus = {
      databaseBytes,
      reclaimableBytes,
      // SCIENT-FORK:START
      history: {
        activity: paused ? "paused" : activity,
        ...(yield* historyStatus)[0]!,
        ...(adaptive && {
          pacing: {
            requested: pacing.requested,
            blocked: pacing.blocked,
            speed: pacing.speed,
            phase: pacing.phase,
            reclaimed: reclaimedBytes,
            ...(pacing.minutes === undefined ? {} : { minutes: pacing.minutes }),
          },
        }),
      },
      // SCIENT-FORK:END
      incrementalVacuumEnabled: incrementalVacuum,
      compactCommand,
      canReclaim: openedFile !== null,
      ...(reclaimFailure === undefined ? {} : { reclaimFailure }),
    };
    // Every set reaches each open Storage page; most passes change nothing.
    if (!Equal.equals(yield* SubscriptionRef.get(statusRef), next)) {
      yield* SubscriptionRef.set(statusRef, next);
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Database storage inspection failed", { cause })),
  );

  // SCIENT-FORK:START — adapt the online worker only. Direct callers keep the fixed pass.
  const reclaimPass = (online: boolean) =>
    Effect.suspend(() => {
      const timing = { waitMs: 0, writerMs: 0 };
      // SCIENT-FORK:END
      let reclaimed = 0;
      let nextPressure = 64; // SCIENT-FORK
      // Waiting for the writer is interruptible. Once posted, count the completed write before stopping.
      const reclaimBatch = Effect.fnUntraced(function* (pages: number) {
        const writer = yield* sql.reserve;
        return yield* writer.execute(`PRAGMA incremental_vacuum(${pages})`, [], undefined).pipe(
          Effect.map((rows) => {
            reclaimed += rows.length;
            return rows.length;
          }),
          Effect.uninterruptible,
        );
      }, Effect.scoped);
      return Effect.gen(function* () {
        if (!(yield* readLayout).incrementalVacuum) return;
        const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        // SCIENT-FORK:START — leave room for new writes during automatic cleanup.
        const reserve =
          online && !pacing.requested
            ? Math.ceil((4 * 1024 * 1024) / (yield* readLayout).pageSize)
            : 0;
        const limit = Math.min((free[0]?.freelist_count ?? 0) - reserve, RECLAIM_PAGES_PER_PASS);
        // SCIENT-FORK:END
        for (;;) {
          if (reclaimed >= limit) break; // SCIENT-FORK
          // Immediately rejoining the writer queue increases foreground write latency.
          if (reclaimed > 0) yield* Effect.sleep(2);
          // SCIENT-FORK:START
          if (online) {
            if (paused || pacing.blocked) break;
            if (reclaimed >= nextPressure) {
              nextPressure = reclaimed + 64;
              const state = yield* pressure;
              if (state !== "idle" && state !== "active") break;
            }
          }
          const batch = Math.min(
            online ? pacing.reclaimBatch : RECLAIM_BATCH_SIZE,
            limit - reclaimed,
          );
          const count = yield* reclaimBatch(batch).pipe(
            Effect.provideService(MaintenanceTiming, timing),
          );
          if (online) {
            reclaimedBytes += count * (yield* readLayout).pageSize;
            pacing.observe(timing, timing.writerMs);
            if (pacing.cooling) break;
          }
          if (count < batch) break;
          // SCIENT-FORK:END
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => Effect.annotateCurrentSpan("db.reclaimed_pages", reclaimed)),
        ),
        // SCIENT-FORK:START
        Effect.tapError((cause) =>
          Effect.logWarning("Database space reclamation failed", { cause }),
        ),
        // SCIENT-FORK:END
        // The pass owns the span; tracing each batch floods the server trace.
        Effect.withTracerEnabled(false),
        Effect.withSpan("DatabaseStorage.reclaim"),
      );
    });

  // SCIENT-FORK:START
  const reclaim = reclaimPass(false).pipe(Effect.ignore);
  // SCIENT-FORK:END
  // Even a pass that deletes nothing scans the event store. Persist completion
  // so restarting does not trigger another scan before the six-hour interval.
  // Versioned: a stamp from before passes purged deleted threads must not delay the first purge.
  const compactedAtPath = path.join(path.dirname(config.dbPath), "compacted-at-v2");
  const compact = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    const betweenPages = Effect.gen(function* () {
      const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
      if (elapsed < 25_000_000n) return;
      // Keep background maintenance at 10% duty, including pages that exceed the budget.
      yield* Effect.sleep((Number(elapsed) / 1_000_000) * 9);
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    const result = yield* maintenance.pruneEventStore(betweenPages);
    const completedAt = yield* Clock.currentTimeMillis;
    yield* fs.writeFileString(compactedAtPath, String(completedAt)).pipe(Effect.ignore);
    if (
      result.deletedEventCount > 0 ||
      result.deletedReceiptCount > 0 ||
      result.purgedRowCount > 0
    ) {
      yield* Effect.logInfo("Compacted orchestration history", result);
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Orchestration history compaction failed", { cause }),
    ),
  );
  const lastCompactedAt = yield* fs.readFileString(compactedAtPath).pipe(
    Effect.map(Number),
    Effect.orElseSucceed(() => Number.NaN),
  );
  const intervalMs = Duration.toMillis(COMPACTION_INTERVAL);
  const untilDueMs = Number.isFinite(lastCompactedAt)
    ? lastCompactedAt + intervalMs - (yield* Clock.currentTimeMillis)
    : 0;
  const firstCompactionDelay = Duration.millis(
    Math.min(intervalMs, Math.max(Duration.toMillis(Duration.minutes(1)), untilDueMs)),
  );

  yield* forkParked(
    Effect.sleep(firstCompactionDelay).pipe(
      Effect.andThen(
        compact.pipe(
          Effect.andThen(publishStatus),
          Effect.repeat(Schedule.spaced(COMPACTION_INTERVAL)),
        ),
      ),
    ),
  );
  // SCIENT-FORK:START — share archived handoff bodies at 10% duty, once soon after start and
  // then with each compaction interval (new legacy-path handoffs keep arriving).
  const shareArchivedHistory = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    const between = Effect.gen(function* () {
      const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
      yield* Effect.sleep(Math.max(50, (Number(elapsed) / 1_000_000) * 9));
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    yield* shareLegacyContextHistories(sql, between).pipe(
      Effect.flatMap((result) =>
        result.converted > 0 || result.failed > 0
          ? Effect.logInfo("Shared archived context history bodies", result)
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Sharing archived context history failed", { cause }),
      ),
    );
    // Fork handoffs written before history ranges point at the fork's own list instead.
    yield* convertForkHandoffHistory(sql, between).pipe(
      Effect.flatMap((ranged) =>
        ranged.rows > 0 || ranged.skippedSources > 0
          ? Effect.logInfo("Converted fork handoff history to ranges", ranged)
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Converting fork handoff history failed", { cause }),
      ),
    );
  });
  yield* forkParked(
    Effect.sleep("2 minutes").pipe(
      Effect.andThen(
        shareArchivedHistory.pipe(Effect.repeat(Schedule.spaced(COMPACTION_INTERVAL))),
      ),
    ),
  );
  const optimizeHistory = Effect.fn("DatabaseStorage.optimizeHistory")(
    function* (action: "pause" | "optimize" | "boost" | "automatic") {
      if (action === "boost" || action === "automatic") {
        if (!adaptive || paused || pacing.requested === (action === "boost")) return;
        pacing.requested = action === "boost";
        pacing.resetEstimate();
        if (pacing.requested && activity !== "working") {
          pacing.phase = "history";
          activity = "working";
          yield* Queue.offer(wake, undefined);
        }
      } else {
        const stop = action === "pause";
        // Preserve legacy resume/rescan semantics. A boost never rewinds the scan.
        if (!stop && !paused)
          yield* sql`INSERT OR IGNORE INTO scient_storage_progress(job,cursor) VALUES('rescan',1)`;
        yield* sql`INSERT INTO scient_storage_progress (job,cursor) VALUES ('paused',${stop ? 1 : 0})
          ON CONFLICT(job) DO UPDATE SET cursor=excluded.cursor`;
        paused = stop;
        pacing.requested = false;
        pacing.resetEstimate();
        activity = stop ? "paused" : "working";
        if (stop) pacing.backOff();
        else yield* Queue.offer(wake, undefined);
      }
      yield* publishStatus;
    },
    Effect.mapError(
      () => new DatabaseReclaimError({ reason: "Could not update database optimization." }),
    ),
  );
  const activityChanges = yield* Queue.sliding<void>(1);
  yield* forkParked(
    Effect.forever(Queue.take(activityChanges).pipe(Effect.andThen(publishStatus))),
  );
  const report = (next: Activity) => {
    if (activity !== next) {
      activity = next;
      if (next !== "working") pacing.resetEstimate();
      Queue.offerUnsafe(activityChanges, undefined);
    }
  };
  let nextPublish = 0;
  let nextReclaim = 0;
  const progress = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now < nextPublish && nextPublish - now <= 10000) return;
    nextPublish = now + 10000;
    // Rowids are scan hints. Use them only for a rough time range over stable
    // intervals, never as an exact count or a whole-database percentage.
    const phase = pacing.phase;
    let left = 0;
    if (phase === "reclaim") left = (yield* readPages).reclaimableBytes;
    if (phase === "turn_items" || phase === "summaries") {
      const table = sql(
        phase === "turn_items" ? "orchestration_v2_projection_turn_items" : "scient_history_bodies",
      );
      const [row] = yield* sql<{
        remaining: number;
      }>`SELECT (SELECT max(rowid) FROM ${table})-cursor AS remaining
        FROM scient_storage_progress WHERE job=${phase}`;
      left = row?.remaining ?? 0;
    }
    pacing.estimate(now, left);
    yield* publishStatus;
  }).pipe(Effect.ignore);

  // Share the same scheduling loop. Release the writer after every call, allow
  // foreground writes to reuse free pages, and stop when a pass makes no progress.
  const reclaimOnline = Effect.fn("DatabaseStorage.online")(function* (drain: boolean) {
    if (!(yield* readLayout).incrementalVacuum) return;
    for (;;) {
      const state = yield* pressure;
      if (state !== "idle" && state !== "active") {
        report(state);
        return;
      }
      const reserve = pacing.requested ? 0 : 4 * 1024 * 1024;
      if ((yield* readPages).reclaimableBytes <= reserve) return;
      if (drain) {
        pacing.phase = "reclaim";
        report("working");
        yield* progress;
      }
      const before = reclaimedBytes;
      yield* reclaimPass(true);
      if (!drain) return;
      if (before === reclaimedBytes) {
        const check = yield* pressure;
        if (check !== "idle" && check !== "active") report(check);
        return;
      }
      if (pacing.limited) return;
      yield* Effect.sleep(pacing.cooling ? 250 : 10);
    }
  });
  const afterPage = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now >= nextReclaim) {
      nextReclaim = now + (pacing.speed === "background" ? 60000 : 5000);
      if ((yield* readPages).reclaimableBytes > 32 * 1024 * 1024) yield* reclaimOnline(false);
    }
    yield* progress;
  }).pipe(Effect.ignore);
  const failures = new Map<string, number>();
  const optimize = Effect.gen(function* () {
    pacing.phase = "history";
    let finished = false;
    yield* maintainHistory(
      sql,
      pressure,
      (next) => {
        if (next === "complete") finished = true;
        else report(next);
      },
      failures,
      pacing,
      afterPage,
    );
    if (finished && !paused) {
      yield* reclaimOnline(true);
      if (!paused && activity === "working") {
        pacing.requested = false;
        report("complete");
      }
    }
  }).pipe(
    Effect.catchCause(() => Effect.sync(() => report("retry"))),
    Effect.withTracerEnabled(false),
    Effect.andThen(publishStatus),
  );
  yield* forkParked(
    Effect.gen(function* () {
      yield* publishStatus;
      yield* Queue.take(wake).pipe(Effect.timeoutOption("30 seconds"));
      for (;;) {
        yield* optimize;
        const delay = activity === "complete" || paused ? "1 minute" : "5 seconds";
        yield* Queue.take(wake).pipe(Effect.timeoutOption(delay));
      }
    }),
  );
  // SCIENT-FORK:END
  const requestReclaim = Effect.gen(function* () {
    if (restart === null || pending === null || openedFile === null) {
      return yield* new DatabaseReclaimError({
        reason: `Stop Scient on this machine, then run: ${compactCommand}`,
      });
    }
    // Only databases without automatic shrinking need it; a stale dialog can ask after another client's repair.
    const { autoVacuum, databaseBytes, reclaimableBytes } =
      yield* DatabaseMaintenance.readStorage.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    if (autoVacuum !== 0) {
      return yield* new DatabaseReclaimError({
        reason: "This database already shrinks on its own. Nothing to reclaim.",
      });
    }
    yield* DatabaseMaintenance.checkReclaimSpace(
      config.dbPath,
      databaseBytes - reclaimableBytes,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    if (!DatabaseMaintenance.sameDatabase(openedFile, yield* fs.stat(config.dbPath))) {
      return yield* new DatabaseReclaimError({
        // SCIENT-FORK:START — Scient product name.
        reason: "The database changed. Restart Scient and try again.",
        // SCIENT-FORK:END
      });
    }
    yield* fs.remove(failure, { force: true });
    reclaimFailure = undefined;
    yield* publishStatus;
    const requestedAt = yield* Clock.currentTimeMillis;
    yield* Deferred.succeed(pending, { file: openedFile, requestedAt, restart });
    yield* Effect.logInfo("Restarting to reclaim database space");
  }).pipe(
    Effect.mapError((cause) => {
      if (cause._tag === "DatabaseReclaimError") return cause;
      if (cause._tag === "DiskSpaceCheckError") {
        return new DatabaseReclaimError({ reason: cause.message });
      }
      if (cause._tag === "DatabaseInsufficientSpaceError") {
        return new DatabaseReclaimError({
          reason: `Reclaiming needs ${formatGiB(cause.neededBytes)} of free disk space on this machine. ${formatGiB(cause.freeBytes)} is free.`,
        });
      }
      return new DatabaseReclaimError({ reason: "Could not prepare the repair. Try again." });
    }),
    Effect.withSpan("DatabaseStorage.requestReclaim"),
  );

  return DatabaseStorage.of({
    reclaim,
    optimizeHistory,
    status: SubscriptionRef.changes(statusRef),
    requestReclaim,
  });
});

export const layer = Layer.effect(DatabaseStorage, make);
