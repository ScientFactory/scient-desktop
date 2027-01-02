import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeSqlStatementCounter } from "../../benchmarks/SqlStatementCounter.integration.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ServerConfig from "../config.ts";
import * as DatabaseStorage from "./DatabaseStorage.ts";
import * as Sqlite from "./Sqlite.ts";

const storageLayer = (database: "file" | "memory") =>
  DatabaseStorage.layer.pipe(
    Layer.provide(ProjectionMaintenance.layer),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(database === "memory" ? Sqlite.layerMemory : Sqlite.layerConfig),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "history-pause-" })),
    Layer.provide(NodeServices.layer),
  );
const layer = storageLayer("file");

// Real time, without the rests between small batches, which HistoryPacing.scient.test.ts covers.
let resting = true;
const withoutRests = Effect.updateService(Clock.Clock, (clock) => ({
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
  currentTimeMillis: clock.currentTimeMillis,
  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
  currentTimeNanos: clock.currentTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  sleep: (duration) => {
    const ms = Duration.toMillis(duration);
    // Its look for a cooler host runs every five seconds.
    return clock.sleep(Duration.millis(ms === 5_000 ? 50 : !resting && ms < 1_000 ? 1 : ms));
  },
}));

it.live("honors a persisted pause and resumes cleanup through the existing storage service", () =>
  Effect.gen(function* () {
    const storage = yield* DatabaseStorage.DatabaseStorage;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
 VALUES ('a','t',1,'command_execution','completed','now',${JSON.stringify({ type: "command_execution", input: "ls", output: "abc".repeat(5000) })},0)`;
    yield* storage.optimizeHistory("pause");
    const paused = yield* storage.status.pipe(Stream.runHead);
    assert.isTrue(paused._tag === "Some" && paused.value?.history?.activity === "paused");
    assert.deepEqual(yield* sql`SELECT cursor FROM scient_storage_progress WHERE job='paused'`, [
      { cursor: 1 },
    ]);
    assert.deepEqual(yield* sql`SELECT scient_packed FROM orchestration_v2_projection_turn_items`, [
      { scient_packed: null },
    ]);
    yield* storage.optimizeHistory("optimize");

    const status = yield* storage.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.equal(status._tag, "Some");
    assert.deepEqual(
      yield* sql`SELECT converted FROM scient_storage_progress WHERE job='turn_items'`,
      [{ converted: 1 }],
    );
    // Simulate an offline repair moving new work behind the scan cursor.
    yield* sql`DELETE FROM orchestration_v2_projection_turn_items`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json,inline_work_output)
      VALUES ('moved','t',2,'command_execution','completed','now',${JSON.stringify({ type: "command_execution", output: "x".repeat(20000) })},0)`;
    yield* storage.optimizeHistory("optimize");
    yield* storage.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.deepEqual(
      yield* sql`SELECT converted FROM scient_storage_progress WHERE job='turn_items'`,
      [{ converted: 2 }],
    );
  }).pipe(Effect.provide(layer)),
);

it.live("boosts a pass without restarting it and clears the request on pause or completion", () =>
  Effect.gen(function* () {
    const service = yield* DatabaseStorage.DatabaseStorage;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO scient_storage_progress(job,cursor) VALUES('turn_items',57)`;
    const requested = service.status.pipe(
      Stream.runHead,
      Effect.map((s) => s._tag === "Some" && s.value?.history?.pacing?.requested),
    );
    for (const action of ["boost", "boost", "automatic", "boost", "pause", "boost"] as const) {
      yield* service.optimizeHistory(action);
      assert.equal(
        yield* requested,
        action === "boost" &&
          (yield* sql`SELECT cursor FROM scient_storage_progress WHERE job='paused' AND cursor=1`)
            .length === 0,
      );
    }
    assert.deepEqual(
      yield* sql`SELECT job,cursor FROM scient_storage_progress WHERE job IN ('turn_items','rescan')`,
      [{ job: "turn_items", cursor: 57 }],
    );
    yield* service.optimizeHistory("optimize");
    yield* service.optimizeHistory("boost");
    yield* service.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.isFalse(yield* requested);
  }).pipe(Effect.provide(layer)),
);

it.live("keeps a reserve in automatic mode and returns the remaining pages on a boost", () =>
  Effect.gen(function* () {
    const service = yield* DatabaseStorage.DatabaseStorage;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE transient (bytes BLOB)`;
    yield* sql`INSERT INTO transient VALUES(zeroblob(5242880))`;
    yield* sql`DROP TABLE transient`;
    const complete = service.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    yield* service.optimizeHistory("optimize");
    const automatic = yield* complete;
    assert.isTrue(
      automatic._tag === "Some" && (automatic.value?.reclaimableBytes ?? 0) >= 4 * 1024 * 1024,
    );
    yield* service.optimizeHistory("boost");
    const boosted = yield* complete;
    assert.isTrue(
      boosted._tag === "Some" &&
        boosted.value?.reclaimableBytes === 0 &&
        (boosted.value.history?.pacing?.reclaimed ?? 0) >= 5 * 1024 * 1024,
    );
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(layer)),
);

const withPower = (thermalState: "fair" | "serious", storage = layer) => {
  const host = Layer.effect(
    HostPowerMonitor.HostPowerMonitor,
    HostPowerMonitor.make({
      source: "electron-main",
      idle: "true",
      idleSeconds: 180,
      onBattery: "false",
      locked: "false",
      lowPowerMode: "false",
      thermalState,
      suspended: false,
      stale: false,
      updatedAt: DateTime.makeUnsafe(0),
    }),
  );
  const policy = BackgroundPolicy.layer.pipe(
    Layer.provideMerge(host),
    Layer.provide(ServerSettings.layerTest({})),
  );
  return storage.pipe(Layer.provideMerge(policy));
};

it.effect("skips SQLite reads on blocked power checks and resumes on the next cool tick", () => {
  const counter = makeSqlStatementCounter();
  return Effect.gen(function* () {
    const service = yield* DatabaseStorage.DatabaseStorage;
    const monitor = yield* HostPowerMonitor.HostPowerMonitor;
    yield* service.optimizeHistory("boost");
    yield* service.status.pipe(
      Stream.filter((s) => s?.history?.pacing?.blocked === true),
      Stream.runHead,
    );
    // Allow the initial status publication to finish before counting idle ticks.
    yield* TestClock.adjust("1 second");
    const blocked = counter.count();
    assert.isAbove(blocked, 0);
    yield* TestClock.adjust("20 seconds");
    assert.equal(counter.count() - blocked, 0);
    yield* monitor.report({
      ...(yield* monitor.snapshot),
      thermalState: "nominal",
      updatedAt: yield* DateTime.now,
    });
    yield* TestClock.adjust("5 seconds");
    yield* service.status.pipe(
      Stream.filter((s) => s?.history?.pacing?.blocked === false),
      Stream.runHead,
    );
    assert.isAbove(counter.count(), blocked);
  }).pipe(
    Effect.provide(withPower("serious", storageLayer("memory"))),
    Effect.withTracer(counter.tracer),
    Effect.withTracerEnabled(true),
  );
});

it.live("blocks a boost on a hot host and refreshes power status on resume", () => {
  return Effect.gen(function* () {
    const service = yield* DatabaseStorage.DatabaseStorage;
    const sql = yield* SqlClient.SqlClient;
    yield* service.optimizeHistory("boost");
    const blocked = yield* service.status.pipe(
      Stream.filter((s) => s?.history?.pacing?.blocked === true),
      Stream.runHead,
      Effect.timeout("5 seconds"),
    );
    assert.isTrue(blocked._tag === "Some" && blocked.value?.history?.pacing?.requested);
    assert.isEmpty(
      yield* sql`SELECT job FROM scient_storage_progress WHERE job IN ('rescan','turn_items')`,
    );
    yield* service.optimizeHistory("pause");
    const monitor = yield* HostPowerMonitor.HostPowerMonitor;
    yield* monitor.report({
      ...(yield* monitor.snapshot),
      thermalState: "nominal",
      updatedAt: yield* DateTime.now,
    });
    yield* service.optimizeHistory("optimize");
    const resumed = yield* service.status.pipe(Stream.runHead);
    assert.isTrue(resumed._tag === "Some" && resumed.value?.history?.pacing?.blocked === false);
  }).pipe(Effect.provide(withPower("serious")));
});

it.live("retains a boost across thermal pressure and drains past the old 4 MiB limit", () =>
  Effect.gen(function* () {
    const service = yield* DatabaseStorage.DatabaseStorage;
    const monitor = yield* HostPowerMonitor.HostPowerMonitor;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE transient (bytes BLOB)`;
    yield* sql`INSERT INTO transient VALUES(zeroblob(8388608))`;
    yield* sql`DROP TABLE transient`;
    const power = yield* monitor.snapshot;
    yield* service.optimizeHistory("boost");
    yield* service.status.pipe(
      Stream.filter((s) => s?.history?.pacing?.phase === "reclaim"),
      Stream.runHead,
    );
    yield* monitor.report({ ...power, thermalState: "serious", updatedAt: yield* DateTime.now });
    const held = yield* service.status.pipe(
      Stream.filter((s) => s?.history?.activity === "unavailable"),
      Stream.runHead,
    );
    assert.isTrue(
      held._tag === "Some" &&
        held.value?.history?.pacing?.requested &&
        held.value.history.pacing.blocked &&
        held.value.reclaimableBytes > 4 * 1024 * 1024,
    );
    yield* service.optimizeHistory("automatic");
    yield* service.optimizeHistory("boost");
    const pending = yield* service.status.pipe(Stream.runHead);
    assert.isTrue(
      pending._tag === "Some" &&
        pending.value?.history?.activity === "unavailable" &&
        pending.value.history.pacing?.requested,
    );
    resting = false;
    yield* monitor.report({ ...power, updatedAt: yield* DateTime.now });
    const done = yield* service.status.pipe(
      Stream.filter((s) => s?.history?.activity === "complete"),
      Stream.runHead,
    );
    assert.isTrue(
      done._tag === "Some" &&
        done.value?.reclaimableBytes === 0 &&
        done.value.history?.pacing?.requested === false,
    );
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(withPower("fair")), withoutRests),
);
