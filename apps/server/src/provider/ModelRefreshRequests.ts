import type { ProviderSetupError, ServerProvider } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

type Completion = Deferred.Deferred<ReadonlyArray<ServerProvider>, ProviderSetupError>;
/** Claim the whole request before maintenance, secret reloads or preliminary probes can wait. */
export const makeModelRefreshRequests = Effect.fn("makeModelRefreshRequests")(function* () {
  const scope = yield* Effect.scope;
  const flights = yield* Ref.make(new Map<string, Completion>());
  return (key: string, run: Effect.Effect<ReadonlyArray<ServerProvider>, ProviderSetupError>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const claim = yield* Ref.modify(
          flights,
          (current): readonly [{ owner: boolean; done: Completion }, Map<string, Completion>] => {
            const existing = current.get(key);
            if (existing) return [{ owner: false, done: existing }, current];
            const done = Deferred.makeUnsafe<ReadonlyArray<ServerProvider>, ProviderSetupError>();
            return [{ owner: true, done }, new Map(current).set(key, done)];
          },
        );
        if (claim.owner)
          yield* restore(run).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Ref.update(flights, (current) => {
                const next = new Map(current);
                next.delete(key);
                return next;
              }).pipe(Effect.andThen(Deferred.done(claim.done, exit))),
            ),
            Effect.forkIn(scope),
          );
        return yield* restore(Deferred.await(claim.done));
      }),
    );
});
