import { DatabaseReclaimError, type DatabaseStorageStatus } from "@t3tools/contracts/settings";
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
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

// SCIENT-FORK:START — the notice names this installation, never a bare `t3` on PATH
import type { BackgroundPolicySnapshot } from "@t3tools/contracts/background";
import * as Config from "effect/Config";
import { BackgroundPolicy } from "../background/BackgroundPolicy.ts";
import { HistoryPacing, historySpeed } from "../orchestration-v2/scient-fork/HistoryPacing.ts";
import * as Semaphore from "effect/Semaphore";
import { MaintenanceTiming, readOnly } from "@t3tools/shared/nodeSqliteClient";
import { resolveCliCommand } from "../cli/invocation.ts";
// SCIENT-FORK:END
import * as ServerConfig from "../config.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ServerSettings from "../serverSettings.ts";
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
import { DATABASE_COMPACTION_RECOMMENDED_BYTES } from "@t3tools/contracts/settings";
import { WAL_SIZE_LIMIT_BYTES } from "./Sqlite.ts";
// SCIENT-FORK:END

// Without a backlog, new writes soon reuse free pages, so return only a few each minute.
const RECLAIM_PAGES_PER_PASS = 1024;
// Returning a page from the end of the file can walk the whole freelist, and a backlog's list does not fit
// SQLite's default 2 MB cache, so every batch would read it again. This much holds the list of about 16 GiB free.
const BACKLOG_CACHE_KIB = 16 * 1024;
// Every batch is a commit and a rest, and Windows rounds a short rest up to about 15 ms. Freeing a page can
// take 0.02 ms or over 1 ms, so batches grow only while they hold the writer briefly.
const RECLAIM_MIN_BATCH_SIZE = 4;
const RECLAIM_MAX_BATCH_SIZE = 64;
const RECLAIM_BATCH_TARGET_MS = 4;
// Bounds a pass on a slow disk. A backlog has no bound: it has to drain.
const RECLAIM_PASS_BUDGET_NANOS = 1_000_000_000n;
// Resting 3x as long as a batch took holds the writer 25% of the time.
const RECLAIM_REST_FACTOR = 3;
const COMPACTION_INTERVAL = Duration.hours(6);
// Below this, old steps cost too little to delete.
const MIN_BYTES_TO_PRUNE_STEPS = 1024 ** 3;
const NO_STEPS_PRUNED = { deletedStepCount: 0, expiredOutputCount: 0, deletedNodeCount: 0 };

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
  const settings = yield* ServerSettings.ServerSettingsService;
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
  // SCIENT-FORK:START — status reads do not need the writer.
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
  ).pipe(readOnly);
  const readPages = Effect.gen(function* () {
    const { pageSize, incrementalVacuum } = yield* readLayout;
    const pages = yield* sql<{ readonly page_count: number }>`PRAGMA page_count`;
    const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
    return {
      databaseBytes: (pages[0]?.page_count ?? 0) * pageSize,
      reclaimableBytes: (free[0]?.freelist_count ?? 0) * pageSize,
      incrementalVacuum,
    };
  }).pipe(readOnly);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — conversion statistics are cumulative, separate from actual free pages.
  const wake = yield* Queue.sliding<void>(1);
  let paused =
    (yield* sql`SELECT 1 FROM scient_storage_progress WHERE job='paused' AND cursor=1`.pipe(
      readOnly,
    )).length > 0;
  let activity: Activity = paused ? "paused" : "idle";
  const policy = Option.getOrUndefined(yield* Effect.serviceOption(BackgroundPolicy));
  const hostAllowed = policy?.shouldRunHostWork ?? Effect.succeed(true);
  const adaptive = yield* Config.Boolean("SCIENT_ADAPTIVE_HISTORY").pipe(
    Config.withDefault(true),
    Effect.orElseSucceed(() => false),
  );
  const pacing = new HistoryPacing(adaptive);
  // Fast incremental vacuum calls cannot erase backoff from slow compression.
  const vacuum = new HistoryPacing(adaptive);
  vacuum.phase = "reclaim";
  const currentPace = () => (pacing.phase === "reclaim" ? vacuum : pacing);
  let reclaimedBytes = 0;
  let nextSample = 0;
  let snapshot: BackgroundPolicySnapshot | undefined;
  let active = false;
  const selectSpeed = () => {
    const speed = historySpeed(snapshot, active, pacing.requested);
    pacing.select(speed);
    vacuum.select(speed);
  };
  const backOff = () => {
    pacing.backOff();
    vacuum.backOff();
  };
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
      pacing.blocked = !(yield* hostAllowed);
      nextSample = now + 500;
    }
    selectSpeed();
    if (pacing.blocked) {
      backOff();
      return "unavailable" as const;
    }
    const state = yield* disk;
    if (state !== "idle" && state !== "active") backOff();
    return paused ? ("paused" as const) : state;
  });
  const historyStatus = sql<{ packed: number; removed: number; avoided: number; skipped: number }>`
   SELECT coalesce(sum(CASE WHEN job<>'imports' THEN converted ELSE 0 END),0) AS packed,
   coalesce(sum(CASE WHEN job='imports' THEN converted ELSE 0 END),0) AS removed,
   coalesce(sum(saved_bytes),0) AS avoided,coalesce(sum(skipped),0) AS skipped FROM scient_storage_progress`.pipe(
    readOnly,
  );
  // SCIENT-FORK:END
  const publishStatus = Effect.gen(function* () {
    if (!doctorTargetsThisDatabase) return;
    const { databaseBytes, reclaimableBytes, incrementalVacuum } = yield* readPages;
    // SCIENT-FORK:START — snapshot control state after all asynchronous reads.
    const counts = (yield* historyStatus)[0]!;
    const current = currentPace();
    // SCIENT-FORK:END
    const next: DatabaseStorageStatus = {
      databaseBytes,
      reclaimableBytes,
      // SCIENT-FORK:START
      history: {
        activity: paused ? "paused" : activity,
        ...counts,
        ...(!adaptive && pacing.blocked && { powerBlocked: true }),
        ...(adaptive && {
          pacing: {
            requested: pacing.requested,
            blocked: pacing.blocked,
            speed: current.speed,
            limited: current.limited,
            phase: pacing.phase,
            reclaimed: reclaimedBytes,
            ...(current.minutes === undefined ? {} : { minutes: current.minutes }),
          },
        }),
      },
      // SCIENT-FORK:END
      incrementalVacuumEnabled: incrementalVacuum,
      compactCommand,
      canReclaim: openedFile !== null,
      canReclaimIncremental: openedFile !== null,
      ...(reclaimFailure === undefined ? {} : { reclaimFailure }),
    };
    // Every set reaches each open Storage page; most passes change nothing.
    if (!Equal.equals(yield* SubscriptionRef.get(statusRef), next)) {
      yield* SubscriptionRef.set(statusRef, next);
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Database storage inspection failed", { cause })),
  );

  // SCIENT-FORK:START — direct maintenance and the online worker share one bounded write.
  const reclaimBatch = Effect.fnUntraced(function* (
    pages: number,
    record: (count: number) => void,
  ) {
    const writer = yield* sql.reserve;
    return yield* writer.execute(`PRAGMA incremental_vacuum(${pages})`, [], undefined).pipe(
      Effect.map((rows) => {
        record(rows.length);
        return rows.length;
      }),
      Effect.uninterruptible,
    );
  }, Effect.scoped);
  const freePages = sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`.pipe(
    readOnly,
    Effect.map((rows) => rows[0]?.freelist_count ?? 0),
  );
  // SCIENT-FORK:END
  // SQLite keeps the WAL beside the resolved file, not beside a symlink to it.
  const walPath = `${yield* fs.realPath(config.dbPath).pipe(Effect.orElseSucceed(() => config.dbPath))}-wal`;
  const walOverLimit = fs.stat(walPath).pipe(
    Effect.map((wal) => Number(wal.size) > WAL_SIZE_LIMIT_BYTES),
    Effect.orElseSucceed(() => false),
  );

  const reclaim = Effect.suspend(() => {
    let reclaimed = 0;
    let heldMs = 0;
    let batchSize = RECLAIM_MIN_BATCH_SIZE;
    // Untraced like the rest of the pass, which owns the span.
    const growWriterCache = Effect.fnUntraced(function* (pageSize: number) {
      const passScope = yield* Effect.scope;
      yield* Effect.gen(function* () {
        const writer = yield* sql.reserve;
        const [row] = yield* writer.execute("PRAGMA cache_size", [], undefined);
        const previous = Number(row?.cache_size);
        if (!Number.isSafeInteger(previous)) return;
        // SQLite reports KiB as a negative number and pages as a positive one.
        const bytes = previous < 0 ? -previous * 1024 : previous * pageSize;
        if (bytes >= BACKLOG_CACHE_KIB * 1024) return;
        // Added before the change: a writer that dies while applying it hands the setting to its replacement.
        yield* Scope.addFinalizer(
          passScope,
          sql
            .unsafe(`PRAGMA cache_size = ${previous}`)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not restore the writer cache size", { cause }),
              ),
            ),
        );
        yield* writer.execute(`PRAGMA cache_size = -${BACKLOG_CACHE_KIB}`, [], undefined);
      }).pipe(Effect.scoped);
    });
    return Effect.gen(function* () {
      const { incrementalVacuum, pageSize } = yield* readLayout;
      if (!incrementalVacuum) return;
      const pages = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
      const free = pages[0]?.freelist_count ?? 0;
      const backlog = free * pageSize >= DATABASE_COMPACTION_RECOMMENDED_BYTES;
      if (backlog) yield* growWriterCache(pageSize);
      const limit = backlog ? free : Math.min(free, RECLAIM_PAGES_PER_PASS);
      const startedAt = yield* Clock.monotonicTimeNanos;
      let publishedAt = startedAt;
      let walCheckedAt: bigint | undefined;
      while (reclaimed < limit) {
        // Immediately rejoining the writer queue increases foreground write latency.
        if (reclaimed > 0) yield* Effect.sleep(Math.max(2, heldMs * RECLAIM_REST_FACTOR));
        const now = yield* Clock.monotonicTimeNanos;
        if (!backlog && now - startedAt >= RECLAIM_PASS_BUDGET_NANOS) break;
        // Giving back a backlog can take hours. Settings shows it shrink.
        if (now - publishedAt >= 60_000_000_000n) {
          yield* publishStatus;
          publishedAt = now;
        }
        const batch = Math.min(batchSize, limit - reclaimed);
        // A foreground write can reuse free pages between batches.
        const began = yield* Clock.monotonicTimeNanos;
        const count = yield* reclaimBatch(batch, (n) => {
          reclaimed += n;
        });
        heldMs = Number((yield* Clock.monotonicTimeNanos) - began) / 1_000_000;
        if (count < batch) break;
        // Draining a backlog faster hands one checkpoint more pages, and writes can wait seconds for its sync.
        // Doubling a batch about doubles its hold, so grow only from under half the target.
        if (!backlog && heldMs < RECLAIM_BATCH_TARGET_MS / 2) {
          batchSize = Math.min(RECLAIM_MAX_BATCH_SIZE, batchSize * 2);
        } else if (heldMs > RECLAIM_BATCH_TARGET_MS) {
          batchSize = Math.max(RECLAIM_MIN_BATCH_SIZE, batchSize / 2);
        }
        // While a reader holds a snapshot, as the launcher's backup before an update does, the WAL only
        // grows. Checked after a batch, because it takes a commit to shrink the file once the reader ends.
        if (walCheckedAt === undefined || now - walCheckedAt >= 1_000_000_000n) {
          walCheckedAt = now;
          if (yield* walOverLimit) break;
        }
      }
    }).pipe(
      Effect.scoped,
      Effect.ensuring(
        Effect.suspend(() => Effect.annotateCurrentSpan("db.reclaimed_pages", reclaimed)),
      ),
      Effect.catch((cause) => Effect.logWarning("Database space reclamation failed", { cause })),
      // The pass owns the span; tracing each batch floods the server trace.
      Effect.withTracerEnabled(false),
      Effect.withSpan("DatabaseStorage.reclaim"),
    );
  });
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
    const events = yield* maintenance.pruneEventStore(betweenPages);
    const { databaseBytes, reclaimableBytes } = yield* readPages;
    const steps = yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribed before the read, so a change between the two is not missed.
        const changes = yield* settings.subscribeChanges;
        const { deleteOldToolCalls } = yield* settings.getSettings;
        if (!deleteOldToolCalls || databaseBytes - reclaimableBytes < MIN_BYTES_TO_PRUNE_STEPS)
          return NO_STEPS_PRUNED;
        // A pass can take hours at this pace, so turning the setting off ends it.
        return yield* maintenance.pruneSteps({ betweenPages }).pipe(
          Effect.raceFirst(
            changes.pipe(
              Stream.filter((next) => !next.deleteOldToolCalls),
              Stream.concat(Stream.never),
              Stream.runHead,
              Effect.as(NO_STEPS_PRUNED),
            ),
          ),
        );
      }),
    );
    const result = { ...events, ...steps };
    const completedAt = yield* Clock.currentTimeMillis;
    yield* fs.writeFileString(compactedAtPath, String(completedAt)).pipe(Effect.ignore);
    if (
      result.deletedEventCount > 0 ||
      result.deletedReceiptCount > 0 ||
      result.purgedRowCount > 0 ||
      result.deletedStepCount > 0 ||
      result.expiredOutputCount > 0 ||
      result.deletedNodeCount > 0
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
  const controls = yield* Semaphore.make(1);
  let revision = 0;
  const optimizeHistory = Effect.fn("DatabaseStorage.optimizeHistory")(
    function* (action: "pause" | "optimize" | "boost" | "automatic") {
      if (action === "boost" || action === "automatic") {
        if (!adaptive || paused || pacing.requested === (action === "boost")) return;
        pacing.requested = action === "boost";
        if (pacing.requested && (activity === "idle" || activity === "complete")) {
          pacing.phase = "history";
          activity = "working";
        }
      } else {
        const stop = action === "pause";
        // Serialize the rescan decision with the durable pause and its in-memory mirror.
        yield* sql.withTransaction(
          Effect.gen(function* () {
            if (!stop && !paused)
              yield* sql`INSERT OR IGNORE INTO scient_storage_progress(job,cursor) VALUES('rescan',1)`;
            yield* sql`INSERT INTO scient_storage_progress (job,cursor) VALUES ('paused',${stop ? 1 : 0})
            ON CONFLICT(job) DO UPDATE SET cursor=excluded.cursor`;
          }),
        );
        if (paused && !stop) {
          // Power can change while paused. Refresh before publishing Resume,
          // even if the wake falls inside the previous sampling interval.
          pacing.blocked = !(yield* hostAllowed);
          nextSample = 0;
        }
        paused = stop;
        pacing.requested = false;
        activity = stop ? "paused" : "working";
        if (stop) backOff();
      }
      pacing.resetEstimate();
      vacuum.resetEstimate();
      selectSpeed();
      revision++;
      if (action === "boost" || action === "optimize") Queue.offerUnsafe(wake, undefined);
      yield* publishStatus;
    },
    Effect.uninterruptible,
    controls.withPermits(1),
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
      if (next !== "working") {
        pacing.resetEstimate();
        vacuum.resetEstimate();
      }
      Queue.offerUnsafe(activityChanges, undefined);
    }
  };
  let nextPublish = 0;
  let nextReclaim = 0;
  let publishedMode = "";
  const reserve = () => (pacing.requested ? 0 : 4 * 1024 * 1024);
  const progress = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const current = currentPace();
    const mode = [pacing.phase, current.speed, current.limited].join("/");
    if (now < nextPublish && nextPublish - now <= 10000) {
      if (mode === publishedMode || nextPublish - now > 9000) return;
    }
    publishedMode = mode;
    nextPublish = now + 10000;
    // Rowids are scan hints. Use them only for a rough time range over stable
    // intervals, never as an exact count or a whole-database percentage.
    const phase = pacing.phase;
    let left = 0;
    if (phase === "reclaim") left = (yield* readPages).reclaimableBytes - reserve();
    if (phase === "turn_items" || phase === "summaries") {
      const table = sql(
        phase === "turn_items" ? "orchestration_v2_projection_turn_items" : "scient_history_bodies",
      );
      const [row] = yield* sql<{
        remaining: number;
      }>`SELECT (SELECT max(rowid) FROM ${table})-cursor AS remaining
        FROM scient_storage_progress WHERE job=${phase}`.pipe(readOnly);
      left = row?.remaining ?? 0;
    }
    current.estimate(now, left);
    yield* publishStatus;
  }).pipe(Effect.ignore);

  // Re-read the reserve after every yield. A slice can stop for pressure or
  // to let new history through without declaring the database up to date.
  const reclaimOnline = Effect.fn("DatabaseStorage.online")(function* (drain: boolean) {
    const { pageSize, incrementalVacuum } = yield* readLayout;
    if (!incrementalVacuum || !pageSize) return true;
    const started = yield* Clock.monotonicTimeNanos;
    for (;;) {
      const state = yield* pressure;
      if (state !== "idle" && state !== "active") {
        report(state);
        return false;
      }
      const free = yield* freePages;
      const available = free - Math.ceil(reserve() / pageSize);
      if (available <= 0) return true;
      if (paused) return false;
      if (drain) {
        pacing.phase = "reclaim";
        report("working");
        yield* progress;
        if (paused) return false;
      }
      // A failed batch can exit before delay() consumes its measurements.
      vacuum.timing.waitMs = vacuum.timing.writerMs = 0;
      const begin = yield* Clock.monotonicTimeNanos;
      const count = yield* reclaimBatch(Math.min(available, vacuum.reclaimBatch), (n) => {
        reclaimedBytes += n * pageSize;
      }).pipe(Effect.provideService(MaintenanceTiming, vacuum.timing));
      const elapsed = Number((yield* Clock.monotonicTimeNanos) - begin) / 1e6;
      yield* Effect.sleep(vacuum.delay(elapsed, state === "active"));
      if (!drain) return false;
      if (count === 0) {
        // A foreground write may have used the remaining pages.
        if ((yield* freePages) * pageSize <= reserve()) return true;
        report("retry");
        return false;
      }
      if ((yield* Clock.monotonicTimeNanos) - started >= 60_000_000_000n) return false;
    }
  });
  const afterPage = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now >= nextReclaim && !pacing.cooling) {
      const backlog = (yield* readPages).reclaimableBytes > 32 * 1024 * 1024;
      nextReclaim = now + (backlog ? (pacing.speed === "background" ? 1000 : 100) : 5000);
      if (backlog) yield* reclaimOnline(false);
    }
    yield* progress;
  }).pipe(Effect.ignore);
  const failures = new Map<string, number>();
  const optimize = Effect.gen(function* () {
    const passRevision = revision;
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
      const drained = yield* reclaimOnline(true);
      if (drained && !paused && passRevision === revision) {
        pacing.requested = false;
        selectSpeed();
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
        // Keep checking host power promptly without querying SQLite on every blocked tick.
        // Refresh storage totals at the usual idle interval, or immediately on an explicit wake.
        if (activity === "unavailable" && pacing.blocked && !paused) {
          for (let tick = 0; tick < 60; tick++) {
            const requested = yield* Queue.take(wake).pipe(Effect.timeoutOption("5 seconds"));
            if (Option.isSome(requested) || paused || (yield* hostAllowed)) break;
          }
          nextSample = 0;
        } else {
          const delay = activity === "complete" || paused ? "5 minutes" : "5 seconds";
          yield* Queue.take(wake).pipe(Effect.timeoutOption(delay));
        }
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
    const { autoVacuum, databaseBytes, reclaimableBytes } =
      yield* DatabaseMaintenance.readStorage.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    // A stale dialog can ask after another client's repair, or after automatic shrinking caught up.
    if (autoVacuum !== 0 && reclaimableBytes < DATABASE_COMPACTION_RECOMMENDED_BYTES) {
      return yield* new DatabaseReclaimError({
        reason: "Less than 1 GiB is left to reclaim. This database shrinks on its own.",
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
    yield* Deferred.succeed(pending, { file: openedFile, autoVacuum, requestedAt, restart });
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
