import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

/**
 * One holder per key at a time. A key is forgotten once no one holds or waits for it; `whenBusy`
 * runs before a wait, so a caller can log what it waits for.
 */
export const makeKeyedLock = () => {
  const locks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();
  return <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
    whenBusy: Effect.Effect<void> = Effect.void,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = locks.get(key) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
        entry.users += 1;
        locks.set(key, entry);
        return entry;
      }),
      (entry) =>
        entry.lock
          .withPermitsIfAvailable(1)(effect)
          .pipe(
            Effect.flatMap((held) =>
              Option.isSome(held)
                ? Effect.succeed(held.value)
                : whenBusy.pipe(Effect.andThen(entry.lock.withPermits(1)(effect))),
            ),
          ),
      (entry) =>
        Effect.sync(() => {
          entry.users -= 1;
          if (entry.users === 0) locks.delete(key);
        }),
    );
};
