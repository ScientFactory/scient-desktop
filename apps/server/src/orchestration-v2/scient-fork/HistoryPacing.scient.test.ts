import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import type { BackgroundPolicySnapshot } from "@t3tools/contracts/background";
import { HistoryPacing, historySpeed } from "./HistoryPacing.ts";

const updatedAt = DateTime.makeUnsafe(0);
const host: BackgroundPolicySnapshot = {
  updatedAt,
  leases: [],
  activeScopeKeys: [],
  activeForegroundLeaseCount: 0,
  shouldRunOpportunisticWork: true,
  hostPower: {
    updatedAt,
    source: "electron-main",
    onBattery: "false",
    thermalState: "nominal",
    idle: "true",
    idleSeconds: 180,
    locked: "false",
    suspended: false,
    lowPowerMode: "false",
    stale: false,
  },
};

it("requires a quiet host for automatic speed and limits manual boosts on constrained hosts", () => {
  assert.equal(historySpeed(host, false, false), "idle");
  assert.equal(
    historySpeed({ ...host, activeForegroundLeaseCount: 1 }, false, false),
    "background",
  );
  assert.equal(historySpeed(host, true, false), "background");
  assert.equal(historySpeed(undefined, false, false), "background");
  assert.equal(historySpeed(undefined, false, true), "idle");
  assert.equal(historySpeed(host, false, true), "boost");
  assert.equal(historySpeed(host, true, true), "idle");
  for (const change of [
    { onBattery: "true" },
    { lowPowerMode: "true" },
    { thermalState: "fair" },
  ] as const) {
    assert.equal(
      historySpeed({ ...host, hostPower: { ...host.hostPower, ...change } }, false, true),
      "background",
    );
  }
  assert.equal(
    historySpeed({ ...host, hostPower: { ...host.hostPower, stale: true } }, false, false),
    "background",
  );
});

it("yields in proportion to expensive work even with adaptive speeds disabled", () => {
  for (const adaptive of [true, false]) {
    const pace = new HistoryPacing(adaptive);
    pace.timing.writerMs = 19;
    assert.equal(pace.delay(19, false), 171);
    assert.equal(pace.delay(95, true), 4655);
    assert.equal(pace.delay(150, true), 7350);
    assert.isTrue(pace.cooling);
  }
});
