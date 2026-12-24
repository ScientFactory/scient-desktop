/**
 * Reports a server that keeps a processor busy while no agent works, as a loop that never ends
 * does. See "App health" in docs/internals/scient-product-analytics.md.
 */
import * as NodePerfHooks from "node:perf_hooks";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "../../telemetry/ScientAnalytics.ts";
import { KeepAwakeService } from "../keepAwake/KeepAwakeService.ts";

/** The app must not pay for this report, so it looks rarely and lets the system do the counting. */
const CHECK_INTERVAL = "5 minutes";
/** Of one core, averaged between two checks. An idle server uses well under 1%. */
const BUSY_PERCENT = 50;
const REPORT_INTERVAL_MS = 6 * 60 * 60_000;

export interface CpuReading {
  /** Used by the whole process, worker threads included, since it started. */
  readonly cpuMs: number;
  /** Time the main thread was not idle. */
  readonly mainThreadMs: number;
  readonly atMs: number;
}

/** Tests replace it. */
export const ReadCpu = Context.Reference<() => CpuReading>("t3/scient/highCpu/ReadCpu", {
  defaultValue: () => () => {
    const { user, system } = process.cpuUsage();
    return {
      cpuMs: (user + system) / 1000,
      mainThreadMs: NodePerfHooks.performance.eventLoopUtilization().active,
      atMs: NodePerfHooks.performance.now(),
    };
  },
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!(yield* ScientAnalyticsAvailability).available) return;
    const analytics = yield* AnalyticsService.AnalyticsService;
    const { anyWorking } = yield* KeepAwakeService;
    const read = yield* ReadCpu;

    yield* Effect.gen(function* () {
      let before = read();
      /** When the server was last found busy with no agent working, for as long as it stays so. */
      let busySince: number | undefined;
      let reportedAt: number | undefined;
      while (true) {
        yield* Effect.sleep(CHECK_INTERVAL);
        const now = read();
        const percent = (ms: number) => (100 * ms) / (now.atMs - before.atMs);
        const cpuPercent = percent(now.cpuMs - before.cpuMs);
        const mainThreadPercent = percent(now.mainThreadMs - before.mainThreadMs);
        before = now;
        // Asking reads the active threads, so only a busy server is asked. No answer counts as working.
        const suspect =
          cpuPercent >= BUSY_PERCENT &&
          !(yield* anyWorking.pipe(Effect.catchCause(() => Effect.succeed(true))));
        if (!suspect) {
          busySince = undefined;
          reportedAt = undefined;
          continue;
        }
        if (busySince === undefined) {
          // An agent may have worked until a moment ago; the next check covers only time without one.
          busySince = now.atMs;
          continue;
        }
        if (reportedAt !== undefined && now.atMs - reportedAt < REPORT_INTERVAL_MS) continue;
        reportedAt = now.atMs;
        const report = {
          cpuPercent: Math.round(cpuPercent),
          mainThreadPercent: Math.round(mainThreadPercent),
          busyMinutes: Math.round((now.atMs - busySince) / 60_000),
        };
        yield* Effect.logWarning("the server is busy while no agent works", report);
        yield* analytics.record("app.cpu.high", report);
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logError("high CPU reports stopped", cause)),
      Effect.forkScoped,
    );
  }),
);
