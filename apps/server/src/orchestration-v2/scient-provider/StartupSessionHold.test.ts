import { assert, it } from "@effect/vitest";
import { ProviderSessionId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";

import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import { makeStartupSessionReservations } from "./StartupSessionHold.ts";

const providerSessionId = ProviderSessionId.make("provider-session:startup-hold");
const key = String(providerSessionId);
const runtimeA = { label: "A" } as unknown as ProviderAdapterSessionRuntime;
const runtimeB = { label: "B" } as unknown as ProviderAdapterSessionRuntime;

type Entry = {
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly idleGeneration: number;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<unknown, unknown> | null;
};

const entry = (
  runtime: ProviderAdapterSessionRuntime,
  idleFiber: Fiber.Fiber<void, never> | null,
): Entry => ({
  runtime,
  idleGeneration: 1,
  busyTurns: new Set<string>(),
  idleFiber,
});

/** A runtime A whose idle retirement was declined while one start held its reservation. */
const makeScenario = () =>
  Effect.gen(function* () {
    const sessions = yield* Ref.make(new Map([[key, entry(runtimeA, null)]]));
    const cancelled: Array<Fiber.Fiber<unknown, unknown>> = [];
    const forked: Array<{
      readonly generation: number;
      readonly expectedRuntime: ProviderAdapterSessionRuntime;
      readonly fiber: Fiber.Fiber<void, never>;
    }> = [];
    const reservations = makeStartupSessionReservations({
      sessions,
      sessionKey: String,
      isReleasing: () => false,
      cancelIdleFiber: (fiber) => {
        if (fiber === null) return Effect.void;
        cancelled.push(fiber);
        return Fiber.interrupt(fiber).pipe(Effect.ignore);
      },
      forkIdleTimer: (input) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkDetach(Effect.never);
          forked.push({ ...input, fiber });
          return fiber;
        }),
    });
    const timerB = yield* Effect.forkDetach(Effect.never);
    return { sessions, cancelled, forked, reservations, timerB };
  });

it.effect("re-arms the exact declined runtime when its start ends", () =>
  Effect.gen(function* () {
    const { sessions, cancelled, forked, reservations } = yield* makeScenario();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* reservations.reserve(providerSessionId);
        assert.isTrue(
          reservations.declinesIdleRetirement(providerSessionId, entry(runtimeA, null)),
        );
      }),
    );
    assert.equal(forked.length, 1);
    assert.equal(forked[0]!.generation, 2);
    assert.strictEqual(forked[0]!.expectedRuntime, runtimeA);
    const current = (yield* Ref.get(sessions)).get(key)!;
    assert.strictEqual(current.runtime, runtimeA);
    assert.equal(current.idleGeneration, 2);
    assert.strictEqual(current.idleFiber, forked[0]!.fiber);
    assert.deepEqual(cancelled, []);
    assert.isFalse(reservations.declinesIdleRetirement(providerSessionId, current));
  }),
);

it.effect("does not touch a replacement that took the id before the start ended", () =>
  Effect.gen(function* () {
    const { sessions, cancelled, forked, reservations, timerB } = yield* makeScenario();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* reservations.reserve(providerSessionId);
        assert.isTrue(
          reservations.declinesIdleRetirement(providerSessionId, entry(runtimeA, null)),
        );
        // Explicit close of A, then B opens under the same id with its own timer.
        yield* Ref.set(sessions, new Map([[key, entry(runtimeB, timerB)]]));
      }),
    );
    assert.deepEqual(forked, []);
    assert.deepEqual(cancelled, []);
    const current = (yield* Ref.get(sessions)).get(key)!;
    assert.strictEqual(current.runtime, runtimeB);
    assert.strictEqual(current.idleFiber, timerB);
  }),
);
