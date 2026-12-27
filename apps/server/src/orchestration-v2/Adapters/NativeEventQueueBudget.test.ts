import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import {
  makeNativeEventQueueBudget,
  type NativeEventQueueCharge,
} from "./NativeEventQueueBudget.ts";

it.effect("waits for charged receipt publication before another owner's reclamation", () =>
  Effect.gen(function* () {
    const budget = makeNativeEventQueueBudget({ maxBytes: 100, maxItems: 10, globalFactor: 1 });
    const entered = yield* Deferred.make<void>();
    const publish = yield* Deferred.make<void>();
    const attempted = yield* Deferred.make<void>();
    const stored: NativeEventQueueCharge[] = [];
    const closed: string[] = [];
    const first = budget.open(
      Effect.sync(() => {
        closed.push("first");
      }),
      Effect.sync(() => {
        expect(stored).toHaveLength(1);
        stored[0]!.release();
        return true;
      }),
    );
    const other = budget.open(
      Effect.sync(() => {
        closed.push("other");
      }),
      Effect.succeed(true),
    );
    const retaining = yield* first
      .admit("x".repeat(88), false, 1, (charge) =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(publish)),
          Effect.andThen(
            Effect.sync(() => {
              stored.push(charge);
            }),
          ),
        ),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    const admitting = yield* Deferred.succeed(attempted, undefined).pipe(
      Effect.andThen(other.admit("x".repeat(18), false)),
      Effect.forkChild,
    );
    yield* Deferred.await(attempted);
    expect(closed).toEqual([]);
    yield* Deferred.succeed(publish, undefined);
    expect((yield* Fiber.join(retaining)).admitted).toBe(true);
    const result = yield* Fiber.join(admitting);
    expect(result.admitted).toBe(true);
    expect(closed).toEqual(["first"]);
    expect(budget.usage).toEqual({ bytes: 20, items: 1 });
    first.release();
    other.release();
    result.charge?.release();
    stored[0]!.release();
    expect(budget.usage).toEqual({ bytes: 0, items: 0 });
  }),
);

it.effect("retires transferred debt once across dequeue, release and repeated byte pressure", () =>
  Effect.gen(function* () {
    const budget = makeNativeEventQueueBudget({ maxBytes: 100, maxItems: 10, globalFactor: 4 });
    const charges: NativeEventQueueCharge[][] = [];
    const closed: number[] = [];
    const owners = Array.from({ length: 6 }, (_, index) => {
      const receipts: NativeEventQueueCharge[] = [];
      charges.push(receipts);
      return budget.open(
        Effect.sync(() => {
          closed.push(index);
        }),
        Effect.sync(() => {
          receipts.forEach((charge) => charge.release());
          return true;
        }),
      );
    });
    for (let index = 0; index < 5; index++) {
      const result = yield* owners[index]!.admit("x".repeat(98), false);
      expect(result.admitted).toBe(true); // Exactly 100 encoded bytes is allowed.
      if (result.charge) charges[index]!.push(result.charge);
    }
    expect(closed).toEqual([0]);
    expect(budget.usage).toEqual({ bytes: 400, items: 4 });
    charges[0]!.forEach((charge) => {
      charge.release();
      charge.release();
    });
    owners[0]!.release();
    owners[0]!.release();
    expect(budget.usage).toEqual({ bytes: 400, items: 4 });
    const next = yield* owners[5]!.admit("x".repeat(98), false);
    if (next.charge) charges[5]!.push(next.charge);
    expect(closed).toEqual([0, 1]);
    expect(budget.usage).toEqual({ bytes: 400, items: 4 });
    owners.forEach((owner) => owner.release());
    charges.flat().forEach((charge) => charge.release());
    expect(budget.usage).toEqual({ bytes: 0, items: 0 });
  }),
);
