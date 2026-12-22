import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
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
  const gate = yield* Semaphore.make(1);
  const refreshingModels = yield* Ref.make(false);
  const modelChanges = yield* Effect.acquireRelease(
    PubSub.unbounded<ServerProvider>(),
    PubSub.shutdown,
  );
  const withPending = (provider: ServerProvider, pending: boolean): ServerProvider =>
    pending
      ? {
          ...provider,
          modelFreshness: {
            lastSuccessAt: provider.modelFreshness?.lastSuccessAt ?? null,
            error: provider.modelFreshness?.error ?? null,
            pending: true,
          },
        }
      : provider;
  const publishPending = (pending: boolean) =>
    Ref.set(refreshingModels, pending).pipe(
      Effect.andThen(snapshot.getSnapshot),
      Effect.flatMap((provider) => PubSub.publish(modelChanges, withPending(provider, pending))),
      Effect.asVoid,
    );
  const refreshNativeModels = (force: boolean) =>
    gate.withPermits(1)(
      publishPending(true).pipe(
        Effect.andThen(
          snapshot.refresh.pipe(Effect.provideService(ForceNativeModelRefresh, force)),
        ),
        Effect.flatMap((result) =>
          result.modelFreshness?.error || !result.modelFreshness?.lastSuccessAt
            ? Effect.fail(
                new ProviderDriverError({
                  driver: ProviderDriverKind.make("scient"),
                  instanceId,
                  detail:
                    result.modelFreshness?.error ??
                    "Model freshness is unavailable. Update Scient Agent to enable it.",
                }),
              )
            : Effect.void,
        ),
        Effect.ensuring(publishPending(false)),
      ),
    );
  // Share overlapping picker checks and clicks within this instance; never share accounts.
  const forceModels = yield* Effect.cachedWithTTL(refreshNativeModels(true), "1 second");
  const staleModels = yield* Effect.cachedWithTTL(refreshNativeModels(false), "1 second");
  const modelSnapshot = {
    ...snapshot,
    getSnapshot: Effect.all([snapshot.getSnapshot, Ref.get(refreshingModels)]).pipe(
      Effect.map(([provider, pending]) => withPending(provider, pending)),
    ),
    streamChanges: Stream.merge(
      snapshot.streamChanges.pipe(
        Stream.mapEffect((provider) =>
          Ref.get(refreshingModels).pipe(Effect.map((pending) => withPending(provider, pending))),
        ),
      ),
      Stream.fromPubSub(modelChanges),
    ),
  };
  return {
    snapshot: modelSnapshot,
    refreshModels: (options?: { readonly force?: boolean }) =>
      options?.force === false ? staleModels : forceModels,
  };
});
