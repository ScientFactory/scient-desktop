import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "../../telemetry/ScientAnalytics.ts";
import { KeepAwakeService, KeepAwakeWorkError } from "../keepAwake/KeepAwakeService.ts";
import * as HighCpuReport from "./HighCpuReport.ts";

const MINUTE = 60_000;

/** Runs the report over a server whose load and agents the test sets. */
const withServer = <A, E, R>(
  use: (server: {
    /** Lets time pass at this share of one core. */
    readonly run: (percent: number, minutes: number) => Effect.Effect<void>;
    working: boolean | "unknown";
    asked: number;
    readonly reports: Array<readonly [string, unknown]>;
  }) => Effect.Effect<A, E, R>,
  analytics = true,
) =>
  Effect.gen(function* () {
    const reading = { cpuMs: 0, mainThreadMs: 0, atMs: 0 };
    const server = {
      run: (percent: number, minutes: number) =>
        Effect.gen(function* () {
          for (let minute = 0; minute < minutes; minute++) {
            reading.atMs += MINUTE;
            reading.cpuMs += (MINUTE * percent) / 100;
            reading.mainThreadMs += (MINUTE * Math.min(percent, 100)) / 100;
            yield* TestClock.adjust("1 minute");
          }
        }),
      working: false as boolean | "unknown",
      asked: 0,
      reports: [] as Array<readonly [string, unknown]>,
    };
    const layer = HighCpuReport.layer.pipe(
      Layer.provide(
        Layer.succeed(KeepAwakeService, {
          anyWorking: Effect.suspend(() => {
            server.asked++;
            return server.working === "unknown"
              ? Effect.fail(new KeepAwakeWorkError({ cause: "no database" }))
              : Effect.succeed(server.working);
          }),
        } as KeepAwakeService["Service"]),
      ),
      Layer.provide(
        Layer.succeed(AnalyticsService.AnalyticsService, {
          record: (event, properties) =>
            Effect.sync(() => {
              server.reports.push([event, properties]);
              return true;
            }),
        } as AnalyticsService.AnalyticsService["Service"]),
      ),
    );
    return yield* use(server).pipe(
      Effect.provide(layer),
      Effect.provideService(ScientAnalyticsAvailability, { available: analytics }),
      Effect.provideService(HighCpuReport.ReadCpu, () => ({ ...reading })),
    );
  });

it.effect("reports a server that stays busy with no agent working, then stays quiet", () =>
  withServer((server) =>
    Effect.gen(function* () {
      yield* server.run(110, 5);
      expect(server.reports).toEqual([]);
      yield* server.run(110, 5);
      const report = { cpuPercent: 110, mainThreadPercent: 100, busyMinutes: 5 };
      expect(server.reports).toEqual([["app.cpu.high", report]]);
      yield* server.run(110, 355);
      expect(server.reports).toHaveLength(1);
      yield* server.run(110, 5);
      expect(server.reports[1]).toEqual(["app.cpu.high", { ...report, busyMinutes: 365 }]);
    }),
  ),
);

it.effect("asks nothing and reports nothing while the server is quiet or its load is brief", () =>
  withServer((server) =>
    Effect.gen(function* () {
      yield* server.run(49.6, 60);
      expect(server.asked).toBe(0);
      for (let again = 0; again < 5; again++) {
        yield* server.run(100, 5);
        yield* server.run(5, 5);
      }
      expect(server.asked).toBe(5);
      expect(server.reports).toEqual([]);
    }),
  ),
);

it.effect("reports the next busy stretch after a quiet one", () =>
  withServer((server) =>
    Effect.gen(function* () {
      yield* server.run(100, 10);
      yield* server.run(1, 5);
      yield* server.run(100, 10);
      expect(server.reports).toHaveLength(2);
      expect(server.reports[1]).toEqual(server.reports[0]);
    }),
  ),
);

it.effect("does nothing when analytics is off", () =>
  withServer(
    (server) =>
      Effect.gen(function* () {
        yield* server.run(100, 30);
        expect(server.asked).toBe(0);
        expect(server.reports).toEqual([]);
      }),
    false,
  ),
);

it.effect("reports nothing while an agent works, or when that cannot be told", () =>
  withServer((server) =>
    Effect.gen(function* () {
      server.working = true;
      yield* server.run(100, 30);
      server.working = "unknown";
      yield* server.run(100, 30);
      // The first check without work still covers minutes in which an agent worked.
      server.working = false;
      yield* server.run(100, 5);
      expect(server.reports).toEqual([]);
      yield* server.run(100, 5);
      expect(server.reports).toHaveLength(1);
    }),
  ),
);

it.effect("reads this process at a cost no one can notice", () =>
  Effect.gen(function* () {
    const read = yield* HighCpuReport.ReadCpu;
    const before = read();
    for (let index = 0; index < 1_000; index++) read();
    const after = read();
    expect(after.cpuMs).toBeGreaterThanOrEqual(before.cpuMs);
    expect(after.mainThreadMs).toBeGreaterThanOrEqual(before.mainThreadMs);
    // A thousand checks are three and a half days of them.
    expect(after.atMs - before.atMs).toBeLessThan(1_000);
  }),
);
