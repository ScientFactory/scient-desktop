/**
 * Scient's transient provider state: the connection operation in progress, a
 * runtime-proven authentication failure and the managed runtime summary of
 * each instance. None of it is persisted; ProviderRegistry overlays it on
 * every snapshot it publishes.
 */
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import type {
  ProviderConnectionAccount,
  ProviderConnectionOperation,
  ProviderRuntimeSummary,
} from "@t3tools/contracts/providerLifecycle";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

/**
 * A sign-in a live request proved no longer works: the provider's own, or, with `accounts`, only
 * those model accounts of a provider that holds several.
 */
export interface ProviderAuthenticationFailure {
  readonly message: string;
  /** Epoch milliseconds; a sign-in saved outside Scient counts only when it is newer. */
  readonly failedAt: number;
  readonly accounts?: ReadonlySet<string>;
}

/** What a refresh after an account change may clear of a proven failure. */
export interface AccountChange {
  /** The model account that signed in or out; only its own failure is cleared. */
  readonly account?: string;
  /** A sign-in saved outside Scient: clear only when the fresh check finds the provider signed in. */
  readonly onlyIfAuthenticated?: boolean;
  /** When that sign-in was saved: a failure recorded at or after it stays. */
  readonly changedAt?: number;
}

/** The entries of `ids`, with every entry that shares one's stored sign-in (`sameAccountAs`). */
function accountsSharingSignIn(
  accounts: ReadonlyArray<ProviderConnectionAccount>,
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  const signIn = (account: ProviderConnectionAccount) => account.sameAccountAs ?? account.id;
  const signIns = new Set(accounts.filter(({ id }) => ids.has(id)).map(signIn));
  return new Set([
    ...ids,
    ...accounts.filter((account) => signIns.has(signIn(account))).map(({ id }) => id),
  ]);
}

/**
 * The failure left once `account` signed in again: its entries leave the failure, and a failure
 * with no account left is over. A failure of the provider's own sign-in is unchanged.
 */
export function withoutAccountFailure(
  failure: ProviderAuthenticationFailure,
  account: string,
  accounts: ReadonlyArray<ProviderConnectionAccount>,
): ProviderAuthenticationFailure | undefined {
  if (failure.accounts === undefined) return failure;
  const signedIn = accountsSharingSignIn(accounts, new Set([account]));
  const remaining = new Set([...failure.accounts].filter((id) => !signedIn.has(id)));
  if (remaining.size === failure.accounts.size) return failure;
  return remaining.size === 0 ? undefined : { ...failure, accounts: remaining };
}

/** One instance's transient states, as read for an overlay. */
export interface ScientProviderTransientStates {
  readonly connectionOperation: ProviderConnectionOperation | undefined;
  readonly authenticationFailure: ProviderAuthenticationFailure | undefined;
  readonly managedRuntime: ProviderRuntimeSummary | undefined;
}

export const makeScientProviderTransientState = Effect.fnUntraced(function* () {
  const connectionOperationStatesRef = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, ProviderConnectionOperation>
  >(new Map());
  const authenticationFailuresRef = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, ProviderAuthenticationFailure>
  >(new Map());
  const managedRuntimeStatesRef = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, ProviderRuntimeSummary>
  >(new Map());

  /** Reads one instance's transient states. */
  const read = Effect.fn("ScientProviderTransientState.read")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const connectionOperation = (yield* Ref.get(connectionOperationStatesRef)).get(instanceId);
    const authenticationFailure = (yield* Ref.get(authenticationFailuresRef)).get(instanceId);
    const managedRuntime = (yield* Ref.get(managedRuntimeStatesRef)).get(instanceId);
    return { connectionOperation, authenticationFailure, managedRuntime };
  });

  /** Forgets the transient states of instances that no longer exist. */
  const prune = Effect.fn("ScientProviderTransientState.prune")(function* (
    knownInstanceIds: ReadonlySet<ProviderInstanceId>,
  ) {
    const keepKnown = <V>(ref: Ref.Ref<ReadonlyMap<ProviderInstanceId, V>>) =>
      Ref.update(
        ref,
        (previous) =>
          new Map([...previous].filter(([instanceId]) => knownInstanceIds.has(instanceId))),
      );
    yield* keepKnown(connectionOperationStatesRef);
    yield* keepKnown(authenticationFailuresRef);
    yield* keepKnown(managedRuntimeStatesRef);
  });

  /** The setters ProviderRegistry serves; each re-applies the overlay to its instance. */
  const makeSetters = (deps: {
    readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
    readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistryShape;
    readonly applyProviderTransientState: (
      provider: ServerProvider,
    ) => Effect.Effect<ServerProvider>;
    readonly upsertProviders: (
      providers: ReadonlyArray<ServerProvider>,
      options: { readonly persist: boolean },
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  }) => {
    const { providersRef, instanceRegistry, applyProviderTransientState, upsertProviders } = deps;
    /** Re-applies the overlay to the instance's published snapshot, when there is one. */
    const reapply = Effect.fnUntraced(function* (instanceId: ProviderInstanceId) {
      const existingProviders = yield* Ref.get(providersRef);
      const matchingProvider = existingProviders.find(
        (candidate) => candidate.instanceId === instanceId,
      );
      if (!matchingProvider) return existingProviders;
      const nextProvider = yield* applyProviderTransientState(matchingProvider);
      return yield* upsertProviders([nextProvider], { persist: false });
    });
    const setProviderConnectionOperation = Effect.fn("setProviderConnectionOperation")(
      function* (input: {
        readonly instanceId: ProviderInstanceId;
        readonly operation: ProviderConnectionOperation | null;
      }) {
        yield* Ref.update(connectionOperationStatesRef, (previous) => {
          const next = new Map(previous);
          if (input.operation === null) {
            next.delete(input.instanceId);
          } else {
            next.set(input.instanceId, input.operation);
          }
          return next;
        });
        return yield* reapply(input.instanceId);
      },
    );

    const setProviderAuthenticationFailure = Effect.fn("setProviderAuthenticationFailure")(
      function* (input: {
        readonly instanceId: ProviderInstanceId;
        readonly message: string;
        readonly account?: string;
      }) {
        const existingProviders = yield* Ref.get(providersRef);
        const matchingProvider = existingProviders.find(
          (candidate) => candidate.instanceId === input.instanceId,
        );
        const failedAt = yield* Clock.currentTimeMillis;
        // SCIENT-FORK:START — one model account's failure leaves the provider's other accounts usable.
        // A provider that signs in per account lists its accounts and no provider-wide methods.
        const account = input.account;
        if (account !== undefined) {
          if (!matchingProvider?.connection?.accounts?.some(({ id }) => id === account))
            return existingProviders;
          yield* Ref.update(authenticationFailuresRef, (previous) => {
            const current = previous.get(input.instanceId);
            // A failure of the provider's own sign-in already covers every account.
            if (current !== undefined && current.accounts === undefined) return previous;
            const next = new Map(previous);
            next.set(input.instanceId, {
              message: input.message,
              failedAt,
              accounts: new Set([...(current?.accounts ?? []), account]),
            });
            return next;
          });
          return yield* reapply(input.instanceId);
        }
        // SCIENT-FORK:END
        if (!matchingProvider || (matchingProvider.connection?.methods.length ?? 0) === 0) {
          return existingProviders;
        }

        yield* Ref.update(authenticationFailuresRef, (previous) => {
          const next = new Map(previous);
          next.set(input.instanceId, { message: input.message, failedAt });
          return next;
        });

        // A passive snapshot must not reuse initialization metadata captured
        // before this runtime-proven account failure. Invalidate this instance
        // without deleting credentials or changing another account's runtime.
        const instance = yield* instanceRegistry.getInstance(input.instanceId);
        yield* (instance?.invalidateCaches ?? Effect.void).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.authentication-cache-invalidation-failed", {
              instanceId: input.instanceId,
              cause,
            }),
          ),
        );

        const nextProvider = yield* applyProviderTransientState(matchingProvider);
        return yield* upsertProviders([nextProvider], { persist: false });
      },
    );

    const setProviderManagedRuntimeSummary = Effect.fn("setProviderManagedRuntimeSummary")(
      function* (input: {
        readonly instanceId: ProviderInstanceId;
        readonly runtime: ProviderRuntimeSummary | null;
        readonly preserveOperation?: boolean;
      }) {
        yield* Ref.update(managedRuntimeStatesRef, (previous) => {
          const next = new Map(previous);
          if (input.runtime === null) next.delete(input.instanceId);
          else {
            const current = previous.get(input.instanceId);
            next.set(
              input.instanceId,
              input.preserveOperation && current
                ? {
                    ...input.runtime,
                    // A successful replacement supersedes a failure on the old copy.
                    operation:
                      current.operation?.status === "failed" &&
                      (current.source !== input.runtime.source ||
                        current.managedVersion !== input.runtime.managedVersion)
                        ? null
                        : current.operation,
                    ...(current.pendingRecovery !== undefined
                      ? { pendingRecovery: current.pendingRecovery }
                      : {}),
                  }
                : input.runtime,
            );
          }
          return next;
        });
        return yield* reapply(input.instanceId);
      },
    );

    return {
      setProviderConnectionOperation,
      setProviderAuthenticationFailure,
      setProviderManagedRuntimeSummary,
    };
  };

  return { authenticationFailuresRef, read, prune, makeSetters };
});

/** Overlays one instance's transient states on its snapshot. */
export function overlayScientProviderTransientState(
  providerWithUpdateState: ServerProvider,
  states: ScientProviderTransientStates,
): ServerProvider {
  const { connectionOperation, authenticationFailure, managedRuntime } = states;
  if (!providerWithUpdateState.connection) {
    return providerWithUpdateState;
  }
  // A sign-in to one of a provider's accounts has its own field, which an
  // older client ignores. See `ProviderConnectionSummary.accountOperation`.
  const { accountOperation: _accountOperation, ...connectionWithoutAccountOperation } =
    providerWithUpdateState.connection;
  const providerWithConnection = {
    ...providerWithUpdateState,
    connection:
      connectionOperation?.account === undefined
        ? { ...connectionWithoutAccountOperation, operation: connectionOperation ?? null }
        : {
            ...connectionWithoutAccountOperation,
            operation: null,
            accountOperation: connectionOperation,
          },
  };
  const providerWithRuntime: ServerProvider & {
    readonly connection: NonNullable<ServerProvider["connection"]>;
  } = !managedRuntime
    ? providerWithConnection
    : {
        ...providerWithConnection,
        connection: {
          ...providerWithConnection.connection,
          runtime: managedRuntime,
        },
      };
  // SCIENT-FORK:START — a failed model account reads as signed out, so its model offers Reconnect.
  const failedAccounts = authenticationFailure?.accounts;
  if (failedAccounts !== undefined) {
    const accounts = providerWithRuntime.connection.accounts;
    if (accounts === undefined) return providerWithRuntime;
    const signedOut = accountsSharingSignIn(accounts, failedAccounts);
    return {
      ...providerWithRuntime,
      connection: {
        ...providerWithRuntime.connection,
        accounts: accounts.map((account) => {
          if (!signedOut.has(account.id)) return account;
          const { signInOptional: _refused, ...refused } = account;
          return { ...refused, connected: false };
        }),
      },
    };
  }
  // SCIENT-FORK:END
  const canPresentAuthenticationFailure =
    providerWithRuntime.connection.methods.length > 0 &&
    isProviderAvailable(providerWithRuntime) &&
    providerWithRuntime.enabled &&
    providerWithRuntime.installed &&
    providerWithRuntime.status !== "error";
  if (!authenticationFailure || !canPresentAuthenticationFailure) {
    return providerWithRuntime;
  }

  const providerWithAuthenticationFailure: ServerProvider = {
    ...providerWithRuntime,
    status: "warning",
    auth: {
      ...providerWithRuntime.auth,
      status: "unauthenticated",
      rejected: true,
    },
    connection: {
      ...providerWithRuntime.connection,
      canDisconnect: false,
    },
    message: authenticationFailure.message,
  };
  return providerWithAuthenticationFailure;
}
