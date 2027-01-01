import { ComputeOperationError } from "@scientfactory/compute";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  type ComputeCapacityMark,
  markComputeFailure,
} from "../../../telemetry/ComputeFailures.ts";
import { callWait, startWhenRoom } from "./sessionRoom.ts";

const full = (capacity: ComputeCapacityMark) =>
  markComputeFailure(
    new ComputeOperationError({ operation: "start", reason: "capacity-reached", message: "Full." }),
    { capacity },
  );
const working = { limit: 1, working: 1, idle: 0, kept: 0, roomInMs: null };

/** A host that refuses with each of these in turn, taking time over each, and then has room. */
const host = (refusals: ReadonlyArray<ComputeCapacityMark>, tookMs = 0) => {
  const asked: Array<number> = [];
  const start = (waitsForRoomMs: number) =>
    Effect.suspend(() => {
      const refusal = refusals[asked.push(waitsForRoomMs) - 1];
      return refusal === undefined
        ? Effect.succeed("session")
        : Effect.sleep(tookMs).pipe(Effect.andThen(Effect.fail(full(refusal))));
    });
  return { asked, start };
};
const always = (capacity: ComputeCapacityMark) => Array.from({ length: 500 }, () => capacity);

it.effect("starts at once when there is room", () =>
  Effect.gen(function* () {
    const { asked, start } = host([]);
    const wait = callWait(120);
    expect(yield* startWhenRoom(start, wait)).toBe("session");
    expect([asked, wait.leftMs]).toEqual([[120_000], 120_000]);
  }),
);

it.effect("takes the slot that frees while other work ends, and leaves its run the rest", () =>
  Effect.gen(function* () {
    const { asked, start } = host([working, working]);
    const wait = callWait(120);
    const run = yield* startWhenRoom(start, wait).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(run)).toBe("session");
    expect([asked, wait.leftMs]).toEqual([[120_000, 119_000, 118_000], 118_000]);
  }),
);

// regression: each check slept a full second and its own time was not counted.
it.effect("gives up when the wait is over, counting the time each check takes", () =>
  Effect.gen(function* () {
    const { asked, start } = host(always(working), 200);
    const run = yield* startWhenRoom(start, callWait(3)).pipe(Effect.flip, Effect.forkChild);
    // The wait itself, and the last check that decides.
    yield* TestClock.adjust("3200 millis");
    expect((yield* Fiber.join(run)).reason).toBe("capacity-reached");
    expect(asked).toEqual([3_000, 1_800, 600, 0]);
  }),
);

// regression: a clock set back during the wait gave the time back to it.
it.effect("ends on time when the computer's clock is set back", () =>
  Effect.gen(function* () {
    const { asked, start } = host(always(working));
    const clock = yield* Clock.Clock;
    let wall = 0;
    const setBack = Effect.sync(() => (wall -= 300_000));
    const run = yield* startWhenRoom(start, callWait(3)).pipe(
      Effect.provideService(Clock.Clock, { ...clock, currentTimeMillis: setBack }),
      Effect.flip,
      Effect.forkChild,
    );
    yield* TestClock.adjust("3 seconds");
    expect((yield* Fiber.join(run)).reason).toBe("capacity-reached");
    expect(asked).toEqual([3_000, 2_000, 1_000, 0]);
  }),
);

it.effect.each([
  {
    caseTitle: "only a Console or notebook holds the slots",
    held: { limit: 1, working: 0, idle: 0, kept: 1, roomInMs: null },
  },
  {
    caseTitle: "an idle session gives way only after the wait",
    held: { limit: 1, working: 0, idle: 1, kept: 0, roomInMs: 480_000 },
  },
])("does not wait when $caseTitle", ({ held }) =>
  Effect.gen(function* () {
    const { asked, start } = host(always(held));
    expect((yield* Effect.flip(startWhenRoom(start, callWait(120)))).reason).toBe(
      "capacity-reached",
    );
    expect(asked).toEqual([120_000]);
  }),
);

it.effect("waits for an idle session that gives way in time", () =>
  Effect.gen(function* () {
    const recent = { limit: 1, working: 0, idle: 1, kept: 0, roomInMs: 1_500 };
    const { start } = host([recent, { ...recent, roomInMs: 500 }]);
    const run = yield* startWhenRoom(start, callWait(120)).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    expect(yield* Fiber.join(run)).toBe("session");
  }),
);

it.effect("does not wait at all when the call asked for no wait", () =>
  Effect.gen(function* () {
    const { asked, start } = host(always(working));
    yield* Effect.flip(startWhenRoom(start, callWait(0)));
    expect(asked).toEqual([0]);
  }),
);
