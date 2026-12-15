import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import type { BackgroundPolicySnapshot } from "@t3tools/contracts";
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

it("accounts for queueing separately, ramps up gradually and drops speed on contention", () => {
  const pace = new HistoryPacing();
  pace.timing.waitMs = 7;
  assert.equal(pace.delay(10, true), 147);
  pace.select("boost");
  assert.equal(pace.speed, "background");
  for (let i = 0; i < 4; i++) pace.delay(10, false);
  assert.equal(pace.speed, "idle");
  for (let i = 0; i < 8; i++) pace.delay(10, false);
  assert.equal(pace.speed, "boost");
  pace.timing.waitMs = 250;
  assert.equal(pace.delay(280, true), 1470);
  pace.timing.waitMs = 7000;
  assert.equal(pace.delay(7002, true), 250);
  assert.equal(pace.speed, "background");
  assert.isTrue(pace.smallBatches);
  for (let i = 0; i < 32; i++) pace.delay(3, false);
  assert.equal(pace.reclaimBatch, 32);
  assert.isFalse(pace.smallBatches);
  pace.observe({ waitMs: 0, writerMs: 22 }, 22);
  assert.equal(pace.reclaimBatch, 4);
  assert.isTrue(pace.cooling);
  const disabled = new HistoryPacing(false);
  disabled.select("boost");
  for (let i = 0; i < 32; i++) disabled.delay(3, false);
  assert.equal(disabled.speed, "background");
});

it("withdraws a phase estimate after a slowdown, interruption or change of work", () => {
  const pace = new HistoryPacing();
  pace.phase = "turn_items";
  pace.estimate(0, 1400);
  pace.estimate(10000, 1300);
  assert.isUndefined(pace.minutes);
  pace.estimate(20000, 1200);
  assert.equal(pace.minutes, 2);
  pace.estimate(30000, 1199);
  assert.isUndefined(pace.minutes);
  pace.phase = "reclaim";
  pace.estimate(40000, 1198);
  assert.isUndefined(pace.minutes);
  pace.estimate(90000, 1193);
  assert.isUndefined(pace.minutes);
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
