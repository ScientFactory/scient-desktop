import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { makeSharedSshPreparation } from "./scientSshPreparation.ts";

const KEY = "user@host:22";
const BOUNDED = true;
const FULL = false;

// Counts how often a preparation job actually starts.
const harness = Effect.gen(function* () {
  const scope = yield* Scope.Scope;
  const preparations = makeSharedSshPreparation<string>(scope, () => "still preparing");
  const starts = yield* Queue.unbounded<number>();
  let runs = 0;
  const job = Effect.fn("test.prepareHost")(function* (outcome: Effect.Effect<void, string>) {
    runs += 1;
    yield* Queue.offer(starts, runs);
    yield* outcome;
  });
  return { await: preparations.await, job, started: Queue.take(starts), runs: () => runs };
});

const failAfter = (duration: Duration.Input, error: string) =>
  Effect.sleep(duration).pipe(Effect.andThen(Effect.fail(error)));

describe("shared SSH preparation", () => {
  it.effect("keeps the preparation running when its caller is interrupted", () =>
    Effect.gen(function* () {
      const prep = yield* harness;
      const caller = yield* Effect.forkChild(
        prep.await(KEY, prep.job(failAfter("30 seconds", "disk full")), FULL),
      );
      yield* prep.started;
      yield* Fiber.interrupt(caller);
      yield* TestClock.adjust("30 seconds");
      assert.equal(
        yield* Effect.flip(prep.await(KEY, prep.job(Effect.void), BOUNDED)),
        "disk full",
      );
      assert.equal(prep.runs(), 1);
    }).pipe(Effect.scoped),
  );

  it.effect("starts one preparation per host for concurrent callers, and a newer one after", () =>
    Effect.gen(function* () {
      const prep = yield* harness;
      const callers = yield* Effect.forkChild(
        Effect.forEach(
          [1, 2, 3],
          () => Effect.flip(prep.await(KEY, prep.job(failAfter("2 seconds", "refused")), BOUNDED)),
          { concurrency: "unbounded" },
        ),
      );
      yield* prep.started;
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(yield* Fiber.join(callers), ["refused", "refused", "refused"]);
      assert.equal(prep.runs(), 1);
      // The delivered outcome retires that job: the next caller starts a new one,
      // and a caller after it joins the new one rather than starting a third.
      const next = yield* Effect.forkChild(
        prep.await(KEY, prep.job(Effect.sleep("5 seconds")), BOUNDED),
      );
      yield* prep.started;
      const joiner = yield* Effect.forkChild(prep.await(KEY, prep.job(Effect.void), BOUNDED));
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(next);
      yield* Fiber.join(joiner);
      assert.equal(prep.runs(), 2);
    }).pipe(Effect.scoped),
  );

  it.effect("releases a waiting caller when the manager closes before its job starts", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const preparations = makeSharedSshPreparation<string>(scope, () => "still preparing");
      const caller = yield* Effect.forkChild(
        preparations.await(KEY, Effect.sleep("1 minute"), FULL),
      );
      yield* Scope.close(scope, Exit.void);
      const exit = yield* Fiber.await(caller);
      assert.isTrue(Exit.hasInterrupts(exit));
    }),
  );
});
