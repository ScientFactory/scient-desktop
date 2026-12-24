import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ForceNativeModelRefresh } from "../OmpProvider.ts";

export const makeScientAgentModelRefresh = Effect.fn("makeScientAgentModelRefresh")(function* (
  snapshot: ManagedServerProvider,
  instanceId: ProviderInstanceId,
) {
  const scope = yield* Effect.scope;
  const gate = yield* Semaphore.make(1);
  const flights = yield* Ref.make(new Map<boolean, Deferred.Deferred<void, ProviderDriverError>>());
  const modelChanges = yield* Effect.acquireRelease(PubSub.unbounded<void>(), PubSub.shutdown);
  const lastKnown = yield* Ref.make<ServerProvider | undefined>(undefined);
  const decorate = Effect.fn("ScientAgentModelRefresh.decorate")(function* (
    provider: ServerProvider,
  ) {
    const previous = yield* Ref.get(lastKnown);
    // A failure has no account list. Retain this instance's last successful observation only;
    // authoritative changed account lists or executable versions reset that observation.
    const accountKey = (entry: ServerProvider) =>
      JSON.stringify(
        entry.connection?.accounts
          ?.filter((account) => account.connected)
          .map((account) => ({ id: account.id, email: account.email, emails: account.emails }))
          .toSorted((left, right) => left.id.localeCompare(right.id)),
      );
    const sameIdentity =
      previous !== undefined &&
      (previous.version === provider.version ||
        (provider.status === "error" && provider.version === null)) &&
      (provider.connection?.accounts === undefined ||
        accountKey(previous) === accountKey(provider));
    const current =
      provider.modelFreshness || provider.status !== "error"
        ? provider
        : {
            ...provider,
            modelFreshness: {
              lastSuccessAt: sameIdentity
                ? (previous?.modelFreshness?.lastSuccessAt ?? null)
                : null,
              pending: false,
              error: "Could not refresh models.",
            },
          };
    if (current.modelFreshness) yield* Ref.set(lastKnown, current);
    const pending = (yield* Ref.get(flights)).size > 0;
    return pending
      ? {
          ...current,
          modelFreshness: {
            lastSuccessAt: current.modelFreshness?.lastSuccessAt ?? null,
            error: current.modelFreshness?.error ?? null,
            ...current.modelFreshness,
            pending: true,
          },
        }
      : current;
  });
  const publish = snapshot.getSnapshot.pipe(
    Effect.flatMap(decorate),
    Effect.andThen(PubSub.publish(modelChanges, undefined)),
    Effect.asVoid,
  );
  const refreshModels = (options?: {
    readonly force?: boolean;
  }): Effect.Effect<void, ProviderDriverError> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const force = options?.force !== false;
        const claim = yield* Ref.modify(
          flights,
          (
            current,
          ): readonly [
            {
              readonly owner: boolean;
              readonly done: Deferred.Deferred<void, ProviderDriverError>;
              readonly first: boolean;
            },
            Map<boolean, Deferred.Deferred<void, ProviderDriverError>>,
          ] => {
            const existing = current.get(force) ?? (!force ? current.get(true) : undefined);
            if (existing) return [{ owner: false, done: existing, first: false }, current] as const;
            const done = Deferred.makeUnsafe<void, ProviderDriverError>();
            return [
              { owner: true, done, first: current.size === 0 },
              new Map(current).set(force, done),
            ] as const;
          },
        );
        if (claim.owner) {
          if (claim.first) yield* publish;
          yield* restore(
            gate.withPermits(1)(
              snapshot.refresh.pipe(
                Effect.provideService(ForceNativeModelRefresh, force),
                Effect.flatMap(decorate),
                Effect.flatMap((result) =>
                  // An absent executable is reported by the snapshot; there was nothing to refresh.
                  result.installed &&
                  result.modelFreshness?.supported !== false &&
                  result.modelFreshness?.error
                    ? Effect.fail(
                        new ProviderDriverError({
                          driver: ProviderDriverKind.make("scient"),
                          instanceId,
                          detail: result.modelFreshness.error,
                        }),
                      )
                    : Effect.void,
                ),
              ),
            ),
          ).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.gen(function* () {
                const empty = yield* Ref.modify(flights, (current) => {
                  const next = new Map(current);
                  next.delete(force);
                  return [next.size === 0, next] as const;
                });
                if (empty) yield* publish;
                yield* Deferred.done(claim.done, exit);
              }),
            ),
            Effect.forkIn(scope),
          );
        }
        return yield* restore(Deferred.await(claim.done));
      }),
    );
  return {
    snapshot: {
      ...snapshot,
      getSnapshot: snapshot.getSnapshot.pipe(Effect.flatMap(decorate)),
      streamChanges: Stream.merge(
        snapshot.streamChanges.pipe(Stream.map(() => undefined)),
        Stream.fromPubSub(modelChanges),
      ).pipe(Stream.mapEffect(() => snapshot.getSnapshot.pipe(Effect.flatMap(decorate)))),
    },
    refreshModels,
  };
});
