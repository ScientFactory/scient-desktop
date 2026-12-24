import type { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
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

/** Reserve by live instance before a caller waits on its own preliminary probes.
 * Existing reservations keep their result; new callers never join completed work.
 */
export const makeInstanceModelRefreshReservations = Effect.fn(
  "makeInstanceModelRefreshReservations",
)(function* () {
  const scope = yield* Effect.scope;
  type Instance = import("@t3tools/provider-core/server/driver").ProviderInstance;
  type DriverError = import("./Errors.ts").ProviderDriverError;
  type Flight = {
    users: number;
    started: boolean;
    completed: boolean;
    done: Deferred.Deferred<void, DriverError>;
  };
  const flights = new Map<Instance, Flight>();
  const cleanup = (instance: Instance, flight: Flight) => {
    if (
      flights.get(instance) === flight &&
      (flight.completed || (flight.users === 0 && !flight.started))
    )
      flights.delete(instance);
  };
  return (instance: Instance) =>
    Effect.gen(function* () {
      const flight = yield* Effect.acquireRelease(
        Effect.sync(() => {
          let current = flights.get(instance);
          if (!current) {
            current = {
              users: 0,
              started: false,
              completed: false,
              done: Deferred.makeUnsafe<void, DriverError>(),
            };
            flights.set(instance, current);
          }
          current.users++;
          return current;
        }),
        (current) =>
          Effect.sync(() => {
            current.users--;
            cleanup(instance, current);
          }),
      );
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const start = yield* Effect.sync(() => {
            if (flight.started) return false;
            flight.started = true;
            return true;
          });
          if (start)
            yield* restore(instance.refreshModels?.() ?? Effect.void).pipe(
              Effect.exit,
              Effect.flatMap((exit) => Deferred.done(flight.done, exit)),
              Effect.ensuring(
                Effect.sync(() => {
                  flight.completed = true;
                  cleanup(instance, flight);
                }),
              ),
              Effect.forkIn(scope),
            );
          return yield* restore(Deferred.await(flight.done));
        }),
      );
    });
});
