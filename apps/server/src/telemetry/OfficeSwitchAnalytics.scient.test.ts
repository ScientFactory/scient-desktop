import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import * as OfficeSwitchAnalytics from "./OfficeSwitchAnalytics.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

const observing = (available: boolean) => {
  const seen: Array<string> = [];
  const waiting: Array<{ count: number; done: Deferred.Deferred<void> }> = [];
  const analytics = Layer.succeed(AnalyticsService, {
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.gen(function* () {
        const { app, enabled, change } = properties ?? {};
        seen.push(`${name} ${app} ${enabled} ${change}`);
        for (const { count, done } of waiting)
          if (seen.length >= count) yield* Deferred.succeed(done, undefined);
        return true;
      }),
  });
  const until = (count: number) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      waiting.push({ count, done });
      if (seen.length < count) yield* Deferred.await(done);
    });
  const layer = OfficeSwitchAnalytics.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        analytics,
        ServerSettings.layerTest({ excelEditingEnabled: false }),
        Layer.succeed(ScientAnalyticsAvailability, { available }),
      ),
    ),
  );
  return { seen, until, layer };
};

it.effect("reports the switches at start, each change once, and again a day later", () => {
  const { seen, until, layer } = observing(true);
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* until(3);
    expect(seen).toEqual([
      "office.switch.observed word true none",
      "office.switch.observed powerpoint true none",
      "office.switch.observed excel false none",
    ]);
    yield* settings.updateSettings({ excelEditingEnabled: true });
    yield* until(4);
    // Another setting is not a change of these.
    yield* settings.updateSettings({ hideTaggedThreads: true });
    yield* settings.updateSettings({ excelEditingEnabled: false });
    yield* until(5);
    expect(seen.slice(3)).toEqual([
      "office.switch.observed excel true on",
      "office.switch.observed excel false off",
    ]);
    yield* TestClock.adjust("1 day");
    yield* until(8);
    expect(seen).toHaveLength(8);
  }).pipe(Effect.provide(layer));
});

it.effect("records nothing where analytics is off", () => {
  const { seen, layer } = observing(false);
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ excelEditingEnabled: true });
    yield* TestClock.adjust("2 days");
    expect(seen).toEqual([]);
  }).pipe(Effect.provide(layer));
});
