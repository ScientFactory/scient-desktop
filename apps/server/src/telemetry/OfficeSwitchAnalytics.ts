/**
 * Whether the Word, PowerPoint and Excel editors are switched on in Settings → Labs: at start,
 * once a day while the server runs, and at each change. The server records it, so a change counts
 * once whichever window made it, and an installation that never opens such a file counts too.
 *
 * @module OfficeSwitchAnalytics
 */
import type { OfficeApp } from "@scientfactory/analytics/office";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { ServerSettingsService } from "../serverSettings.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

type Switches = Readonly<Record<OfficeApp, boolean>>;
const switchesOf = (settings: ServerSettings): Switches => ({
  word: settings.wordEditingEnabled,
  powerpoint: settings.powerPointEditingEnabled,
  excel: settings.excelEditingEnabled,
});
const APPS = ["word", "powerpoint", "excel"] as const satisfies ReadonlyArray<OfficeApp>;

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!(yield* ScientAnalyticsAvailability).available) return;
    const analytics = yield* AnalyticsService;
    const settings = yield* ServerSettingsService;
    // From before the first reading, so a change made meanwhile is not missed.
    const changes = yield* settings.subscribeChanges;
    const known = yield* Ref.make(switchesOf(yield* settings.getSettings));
    const all = Ref.get(known).pipe(
      Effect.flatMap((switches) =>
        Effect.forEach(
          APPS,
          (app) =>
            analytics.record("office.switch.observed", {
              app,
              enabled: switches[app],
              change: "none",
            }),
          { discard: true },
        ),
      ),
      Effect.ignoreCause(),
    );
    yield* all.pipe(Effect.andThen(Effect.sleep("1 day")), Effect.forever, Effect.forkScoped);
    yield* changes.pipe(
      Stream.runForEach((next) =>
        Effect.gen(function* () {
          const switches = switchesOf(next);
          const before = yield* Ref.getAndSet(known, switches);
          for (const app of APPS)
            if (before[app] !== switches[app])
              yield* analytics.record("office.switch.observed", {
                app,
                enabled: switches[app],
                change: switches[app] ? "on" : "off",
              });
        }).pipe(Effect.ignoreCause()),
      ),
      Effect.forkScoped,
    );
  }).pipe(Effect.ignoreCause({ log: true })),
);
