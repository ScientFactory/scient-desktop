import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import {
  HANDOFF_WAIT_MS,
  ROUTE_DEADLINE_MS,
  paperHandoffShown,
  withRouteDeadline,
} from "./paperRouteDeadline.ts";

/** A route that shows its sign-in's handoff `afterMs` in, then the person takes `personMs`. */
const signInRoute = (afterMs: number, personMs: number) =>
  Effect.gen(function* () {
    yield* Effect.sleep(afterMs);
    const granted = yield* paperHandoffShown();
    yield* Effect.sleep(personMs);
    return granted;
  });

const run = <A>(route: Effect.Effect<A>, mayWait: boolean) =>
  Effect.gen(function* () {
    const fiber = yield* withRouteDeadline(route, mayWait).pipe(Effect.forkChild);
    yield* TestClock.adjust(ROUTE_DEADLINE_MS + HANDOFF_WAIT_MS + ROUTE_DEADLINE_MS + 60_000);
    return { result: yield* Fiber.join(fiber) };
  });

it.effect("a person shown a handoff gets their time before the route deadline ends it", () =>
  Effect.gen(function* () {
    // regression: the 90-second route deadline cut a 3-minute private sign-in handoff short.
    const { result } = yield* run(signInRoute(10_000, 170_000), true);
    expect(result).toEqual(Option.some(HANDOFF_WAIT_MS));
  }),
);

it.effect("a route that may not hand a sign-in over keeps its deadline", () =>
  Effect.gen(function* () {
    const { result } = yield* run(signInRoute(10_000, 170_000), false);
    expect(result).toEqual(Option.none());
  }),
);

it.effect("a stalled route still ends at its deadline", () =>
  Effect.gen(function* () {
    const fiber = yield* withRouteDeadline(Effect.never, true).pipe(Effect.forkChild);
    yield* TestClock.adjust(ROUTE_DEADLINE_MS - 1);
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(fiber)).toEqual(Option.none());
  }),
);

it.effect("repeated handoffs never keep a route past one absolute bound", () =>
  Effect.gen(function* () {
    const greedy = Effect.gen(function* () {
      while (true) {
        yield* paperHandoffShown(10 * HANDOFF_WAIT_MS);
        yield* Effect.sleep(30_000);
      }
    });
    const fiber = yield* withRouteDeadline(greedy, true).pipe(Effect.forkChild);
    const bound = ROUTE_DEADLINE_MS + HANDOFF_WAIT_MS + ROUTE_DEADLINE_MS;
    yield* TestClock.adjust(bound - 1);
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(fiber)).toEqual(Option.none());
  }),
);

it.effect("a handoff outside a paper route gets no more than the person's cap", () =>
  Effect.gen(function* () {
    expect(yield* paperHandoffShown(10 * HANDOFF_WAIT_MS)).toBe(HANDOFF_WAIT_MS);
  }),
);
