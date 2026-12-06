import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeRestartTiming, type RestartTimingEvent } from "./DesktopRestartTiming.ts";

function fixture() {
  const state = { text: null as string | null, writable: true, sequence: 0 };
  const events: RestartTimingEvent[] = [];
  const io: string[] = [];
  const process = (version: string, launchId: string, processStartedAt = 1_100) => {
    const clock = { wall: processStartedAt + 20, monotonic: 20 };
    const make = makeRestartTiming({
      appVersion: version,
      launchId,
      processStartedAt,
      now: Effect.sync(() => ({ ...clock })),
      processId: launchId === "source" ? 100 : 200,
      randomId: Effect.sync(() => `attempt-${++state.sequence}`),
      read: Effect.sync(() => {
        io.push("read");
        return state.text;
      }),
      write: (text) =>
        Effect.sync(() => {
          io.push("write");
          if (!state.writable) return false;
          state.text = text;
          return true;
        }),
      remove: Effect.sync(() => {
        io.push("remove");
        state.text = null;
      }),
      emit: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    });
    return { make, clock };
  };
  const handoff = Effect.gen(function* () {
    const source = process("1.0.0", "source", 900);
    source.clock.wall = 1_000;
    source.clock.monotonic = 100;
    const timing = yield* source.make;
    yield* timing.begin("1.1.0");
    source.clock.wall = 1_010;
    source.clock.monotonic = 110;
    yield* timing.shutdownStarted;
    source.clock.wall = 1_040;
    source.clock.monotonic = 140;
    yield* timing.nativeHandoff;
    return timing;
  });
  return { state, events, io, process, handoff };
}

it.effect(
  "splits confirmation, safe stop, native handoff, target launch and usable workspace",
  () =>
    Effect.gen(function* () {
      const f = fixture();
      yield* f.handoff;
      const next = f.process("1.1.0", "target");
      const timing = yield* next.make;
      assert.isUndefined(yield* timing.confirmedAt);
      yield* timing.launch;
      assert.equal(yield* timing.confirmedAt, 1_000);
      const token = yield* timing.readinessToken;
      assert.deepEqual(token, { attemptId: "attempt-1", launchId: "target" });
      assert.isNotNull(token);
      const ack = { ...token!, projectRestored: true };
      assert.isFalse(yield* timing.workspaceReady(ack));
      yield* timing.backendReady;
      next.clock.wall = 1_180;
      next.clock.monotonic = 80;
      assert.isUndefined(yield* timing.confirmToReadyMs);
      // The quit's three phases, then this launch's read and claim: nothing else before readiness.
      assert.deepEqual(f.io.splice(0), ["write", "write", "write", "read", "write"]);
      assert.isTrue(yield* timing.workspaceReady(ack));
      assert.equal(yield* timing.confirmToReadyMs, 180);
      assert.deepEqual(f.io, ["remove"]);
      assert.deepEqual(
        f.events.map((event) => event.event),
        [
          "confirmed",
          "shutdown-started",
          "native-handoff",
          "launched",
          "backend-ready",
          "workspace-ready",
        ],
      );
      assert.equal(f.events[1]?.elapsedMs, 10);
      assert.equal(f.events[2]?.elapsedMs, 40);
      assert.equal(f.events[3]?.confirmToLaunchMs, 100);
      assert.equal(f.events[3]?.handoffToLaunchMs, 60);
      assert.deepInclude(f.events[5], {
        attemptId: "attempt-1",
        fromVersion: "1.0.0",
        targetVersion: "1.1.0",
        launchId: "target",
        processId: 200,
        confirmToReadyMs: 180,
        launchToBackendMs: 20,
        launchToReadyMs: 80,
        projectRestored: true,
      });
      assert.isNull(f.state.text);
      assert.isNull(yield* timing.readinessToken);
      assert.isFalse(yield* timing.workspaceReady(ack));
    }),
);

it.effect(
  "rejects wrong attempt and process acknowledgements and records readiness only once",
  () =>
    Effect.gen(function* () {
      const f = fixture();
      yield* f.handoff;
      const timing = yield* f.process("1.1.0", "target").make;
      yield* timing.launch;
      yield* timing.backendReady;
      yield* timing.backendReady;
      assert.isFalse(
        yield* timing.workspaceReady({
          attemptId: "other",
          launchId: "target",
          projectRestored: true,
        }),
      );
      assert.isFalse(
        yield* timing.workspaceReady({
          attemptId: "attempt-1",
          launchId: "old-process",
          projectRestored: true,
        }),
      );
      const ack = { attemptId: "attempt-1", launchId: "target", projectRestored: false };
      const outcomes = yield* Effect.all([timing.workspaceReady(ack), timing.workspaceReady(ack)], {
        concurrency: "unbounded",
      });
      assert.equal(outcomes.filter(Boolean).length, 1);
      assert.equal(f.events.filter((e) => e.event === "backend-ready").length, 1);
      assert.equal(f.events.filter((e) => e.event === "workspace-ready").length, 1);
    }),
);

it.effect.each([
  { version: "1.0.0", start: 1_100, reason: "version-mismatch" },
  { version: "1.1.0", start: 999, reason: "expired-or-clock-changed" },
])("never counts an unrelated or stale launch ($version, $start)", ({ version, start, reason }) =>
  Effect.gen(function* () {
    const f = fixture();
    yield* f.handoff;
    const timing = yield* f.process(version, "wrong", start).make;
    yield* timing.launch;
    yield* timing.backendReady;
    assert.isNull(yield* timing.readinessToken);
    assert.equal(f.events.at(-1)?.reason, reason);
    assert.isNull(f.state.text);
    assert.isFalse(f.events.some((e) => e.event === "workspace-ready" || e.event === "launched"));
  }),
);

it.effect("abandons interrupted confirmation, cancellation and a failed persistence write", () =>
  Effect.gen(function* () {
    const f = fixture();
    const source = yield* f.process("1.0.0", "source", 900).make;
    yield* source.begin("1.1.0");
    yield* source.nativeHandoff;
    const interrupted = yield* f.process("1.1.0", "interrupted").make;
    yield* interrupted.launch;
    assert.isNull(yield* interrupted.readinessToken);
    assert.equal(f.events.at(-1)?.reason, "not-handed-off-or-already-launched");
    yield* source.begin("1.1.0");
    yield* source.cancel("install-failed");
    assert.isNull(f.state.text);
    f.state.writable = false;
    yield* source.begin("1.1.0");
    assert.equal(f.events.at(-1)?.reason, "persistence-failed");
    assert.isNull(yield* source.readinessToken);
  }),
);

it.effect.each([
  '{"fromVersion":"1.0.0","targetVersion":"1.1.0","startedAt":1000}',
  '{"fromVersion":"1.0.0","targetVersion":"1.1.0"}',
  "not-json",
])("does not reinterpret legacy install-to-launch data as workspace readiness (%s)", (text) =>
  Effect.gen(function* () {
    const f = fixture();
    f.state.text = text;
    const timing = yield* f.process("1.1.0", "target").make;
    yield* timing.launch;
    assert.isNull(yield* timing.readinessToken);
    assert.deepEqual(f.events, []);
    assert.isNull(f.state.text);
  }),
);
