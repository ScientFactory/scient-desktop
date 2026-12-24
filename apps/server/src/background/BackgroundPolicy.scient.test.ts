import { assert, describe, it } from "@effect/vitest";
import { AuthSessionId, RpcClientId } from "@t3tools/contracts/baseSchemas";
import type { ClientActivityReportInput, HostPowerSnapshot } from "@t3tools/contracts/background";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as BackgroundPolicy from "./BackgroundPolicy.ts";
import * as HostPowerMonitor from "./HostPowerMonitor.ts";

const NOW = DateTime.makeUnsafe("2026-12-16T00:00:00.000Z");
const SESSION = AuthSessionId.make("session-1");
const CONNECTION = RpcClientId.make(1);
const SCOPE = { type: "vcs-status", cwd: "/repo" } as const;

// The desktop app reports the host's lock and battery state, never its low power mode.
const desktopHost: HostPowerSnapshot = {
  source: "electron-main",
  idle: "false",
  idleSeconds: 0,
  locked: "false",
  suspended: false,
  onBattery: "false",
  lowPowerMode: "unknown",
  thermalState: "nominal",
  stale: false,
  updatedAt: NOW,
};

// A foreground client's report as every Scient client sends it: no low power mode, no battery.
const report: ClientActivityReportInput = {
  clientId: "client-1",
  clientKind: "web",
  visible: true,
  focused: true,
  recentlyInteracted: true,
  scopes: [SCOPE],
  ttlMs: 45_000,
  observedAt: NOW,
};

const policyWith = (
  hostPower: HostPowerSnapshot,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) =>
  BackgroundPolicy.BackgroundPolicy.pipe(
    Effect.provide(
      BackgroundPolicy.layer.pipe(
        Layer.provide(
          Layer.merge(
            Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make(hostPower)),
            ServerSettings.layerTest(settings),
          ),
        ),
      ),
    ),
  );

describe("BackgroundPolicy power signals (Scient)", () => {
  it.effect("still honors a client's low power report and the stored choice about it", () =>
    Effect.gen(function* () {
      const balanced = yield* policyWith(desktopHost);
      yield* balanced.reportClientActivity(SESSION, CONNECTION, report);
      assert.equal(yield* balanced.shouldRunScopeWork(SCOPE), true);
      yield* balanced.reportClientActivity(SESSION, CONNECTION, {
        ...report,
        lowPowerMode: "true",
      });
      assert.equal(yield* balanced.shouldRunScopeWork(SCOPE), false);

      const optedOut = yield* policyWith(desktopHost, {
        backgroundActivity: {
          profile: "custom",
          baseProfile: "balanced",
          overrides: { pauseWhenClientLowPower: false },
        },
      });
      yield* optedOut.reportClientActivity(SESSION, CONNECTION, {
        ...report,
        lowPowerMode: "true",
      });
      assert.equal(yield* optedOut.shouldRunScopeWork(SCOPE), true);
    }),
  );

  it.effect("battery saver pauses only for a host that reports running on battery", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [HostPowerSnapshot, boolean]> = [
        [desktopHost, true],
        [{ ...desktopHost, onBattery: "true" }, false],
        // A server running without the desktop app has no host power reading.
        [{ ...desktopHost, source: "unknown", onBattery: "unknown", stale: true }, true],
      ];
      for (const [hostPower, runs] of cases) {
        const policy = yield* policyWith(hostPower, {
          backgroundActivity: { profile: "battery-saver" },
        });
        yield* policy.reportClientActivity(SESSION, CONNECTION, report);
        assert.equal(yield* policy.shouldRunScopeWork(SCOPE), runs);
      }
    }),
  );
});
