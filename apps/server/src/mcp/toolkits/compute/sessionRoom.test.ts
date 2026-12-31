import { ComputeOperationError } from "@scientfactory/compute";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  type ComputeCapacityMark,
  markComputeFailure,
} from "../../../telemetry/ComputeFailures.ts";
import { startWhenRoom } from "./sessionRoom.ts";

const full = (capacity: ComputeCapacityMark) =>
  markComputeFailure(
    new ComputeOperationError({ operation: "start", reason: "capacity-reached", message: "Full." }),
    { capacity },
  );
const working = { limit: 1, idle: 0, kept: 0, roomInMs: null };

/** A host that refuses with each of these in turn, and then has room. */
const host = (...refusals: ReadonlyArray<ComputeCapacityMark>) => {
  const asked: Array<boolean> = [];
  const start = (waits: boolean) =>
    Effect.suspend(() => {
      const refusal = refusals[asked.push(waits) - 1];
      return refusal === undefined ? Effect.succeed("session") : Effect.fail(full(refusal));
    });
  return { asked, start };
};
const always = (capacity: ComputeCapacityMark) =>
  host(...Array.from({ length: 500 }, () => capacity));

it.effect("starts at once when there is room", () =>
  Effect.gen(function* () {
    const { asked, start } = host();
    expect(yield* startWhenRoom(start, 120_000)).toEqual({ session: "session", waitedMs: 0 });
    expect(asked).toEqual([true]);
  }),
);

it.effect("takes the slot that frees while other work ends, and says how long that took", () =>
  Effect.gen(function* () {
    const { asked, start } = host(working, working);
    const run = yield* startWhenRoom(start, 120_000).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(run)).toEqual({ session: "session", waitedMs: 2_000 });
    // Refusals while it waits are not the start's outcome.
    expect(asked).toEqual([true, true, true]);
  }),
);

it.effect("gives up when the wait is over, and only that refusal counts", () =>
  Effect.gen(function* () {
    const { asked, start } = always(working);
    const run = yield* startWhenRoom(start, 3_000).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    expect((yield* Fiber.join(run)).reason).toBe("capacity-reached");
    expect(asked).toEqual([true, true, true, false]);
  }),
);

it.effect.each([
  {
    caseTitle: "only a Console or notebook holds the slots",
    held: { limit: 1, idle: 0, kept: 1, roomInMs: null },
  },
  {
    caseTitle: "an idle session gives way only after the wait",
    held: { limit: 1, idle: 1, kept: 0, roomInMs: 480_000 },
  },
])("does not wait when $caseTitle", ({ held }) =>
  Effect.gen(function* () {
    const { asked, start } = always(held);
    expect((yield* Effect.flip(startWhenRoom(start, 120_000))).reason).toBe("capacity-reached");
    expect(asked).toEqual([true, false]);
  }),
);

it.effect("waits for an idle session that gives way in time", () =>
  Effect.gen(function* () {
    const recent = { limit: 1, idle: 1, kept: 0, roomInMs: 1_500 };
    const { start } = host(recent, { ...recent, roomInMs: 500 });
    const run = yield* startWhenRoom(start, 120_000).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    expect((yield* Fiber.join(run)).session).toBe("session");
  }),
);

it.effect("does not wait at all when the call asked for no wait", () =>
  Effect.gen(function* () {
    const { asked, start } = always(working);
    yield* Effect.flip(startWhenRoom(start, 0));
    expect(asked).toEqual([false]);
  }),
);
