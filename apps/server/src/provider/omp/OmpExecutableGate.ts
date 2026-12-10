import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type { OmpTarget } from "./OmpTarget.ts";

/**
 * Every OMP process leases its canonical executable for life; activation takes it exclusively after
 * the manager stops conversations and short work drains. This gate is per server, not
 * cross-process; Scient must never run omp update against launched executables.
 */

/** How long a new process waits behind an activation before failing. */
const OMP_PROCESS_WAIT_TIMEOUT = Duration.seconds(30);
/** How long an activation waits for one-shot OMP work to finish. */
const OMP_ACTIVATION_DRAIN_TIMEOUT = Duration.seconds(30);
// Longer than the 5-minute status refresh, so each periodic check doesn't spawn the version probe again.
const VERSION_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_VERSION_CACHE_ENTRIES = 128;

export type OmpProcessKind = "session" | "one-shot";

export class OmpExecutableBusyError extends Schema.TaggedError<OmpExecutableBusyError>()(
  "OmpExecutableBusyError",
  {
    identity: Schema.String,
    reason: Schema.Literals([
      "updating",
      "activation-pending",
      "conversations-open",
      "work-running",
    ]),
    detail: Schema.String,
  },
) {
  override get message() {
    return this.detail;
  }
}

/** Proof of a held activation. Its own qualification process may lease the identity. */
export interface OmpExecutableActivation {
  readonly identity: string;
  readonly token: number;
}

export interface OmpExecutableGateShape {
  /**
   * Lease the executable for one OMP process, released with the scope. Waits
   * while an activation holds the identity, then fails as "being updated".
   */
  readonly acquireProcess: (
    identity: string,
    options: {
      /** The product named when the lease fails. */
      readonly target: OmpTarget;
      readonly kind: OmpProcessKind;
      /** Admits the activation's own qualification process. */
      readonly activation?: OmpExecutableActivation | undefined;
    },
  ) => Effect.Effect<void, OmpExecutableBusyError, Scope.Scope>;
  /**
   * Hold the executable exclusively until the scope closes. New leases wait;
   * live one-shot leases get a bounded drain; a live conversation fails it.
   */
  readonly acquireActivation: (
    identity: string,
    /** The product named when the activation is refused. */
    options: { readonly target: OmpTarget },
  ) => Effect.Effect<OmpExecutableActivation, OmpExecutableBusyError, Scope.Scope>;
  /**
   * Completes once an activation holds the identity, so a lease holder that can
   * pause between units of work can release its lease and let the activation drain.
   */
  readonly activationRequested: (identity: string) => Effect.Effect<void>;
  /**
   * Reuse a successful identity probe for an unchanged executable. The key
   * names the product too, so one key always holds one kind of result.
   */
  readonly verifiedVersion: <A, E, R>(
    key: string,
    verify: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export class OmpExecutableGate extends Context.Service<OmpExecutableGate, OmpExecutableGateShape>()(
  "t3/provider/omp/OmpExecutableGate",
) {}

interface Activation {
  readonly token: number;
  readonly released: Deferred.Deferred<void>;
  readonly drained: Deferred.Deferred<void>;
}

interface IdentityState {
  readonly leases: ReadonlyMap<number, OmpProcessKind>;
  readonly activation: Activation | undefined;
  readonly requested: ActivationRequest | undefined;
}

/** A signal the next activation resolves, kept while anyone still waits for it. */
interface ActivationRequest {
  readonly signal: Deferred.Deferred<void>;
  readonly waiters: number;
}

interface GateState {
  readonly nextId: number;
  readonly identities: ReadonlyMap<string, IdentityState>;
}

const EMPTY: IdentityState = { leases: new Map(), activation: undefined, requested: undefined };

const withIdentity = (
  state: GateState,
  identity: string,
  next: IdentityState,
): ReadonlyMap<string, IdentityState> => {
  const identities = new Map(state.identities);
  if (next.leases.size === 0 && next.activation === undefined && next.requested === undefined)
    identities.delete(identity);
  else identities.set(identity, next);
  return identities;
};

const busy = (identity: string, reason: OmpExecutableBusyError["reason"], detail: string) =>
  new OmpExecutableBusyError({ identity, reason, detail });

export const makeOmpExecutableGate = Effect.fn("makeOmpExecutableGate")(function* (options?: {
  readonly processWaitTimeout?: Duration.Input;
  readonly activationDrainTimeout?: Duration.Input;
  /** The gate's bookkeeping, for tests that check nothing outlives its holder. */
  readonly state?: Ref.Ref<GateState>;
}) {
  const processWaitTimeout = options?.processWaitTimeout ?? OMP_PROCESS_WAIT_TIMEOUT;
  const drainTimeout = options?.activationDrainTimeout ?? OMP_ACTIVATION_DRAIN_TIMEOUT;
  const state =
    options?.state ?? (yield* Ref.make<GateState>({ nextId: 1, identities: new Map() }));
  const versions = yield* Ref.make<ReadonlyMap<string, { verified: unknown; expiresAt: number }>>(
    new Map(),
  );

  const releaseLease = (identity: string, id: number) =>
    Ref.modify(state, (current) => {
      const entry = current.identities.get(identity) ?? EMPTY;
      const leases = new Map(entry.leases);
      leases.delete(id);
      const drained = entry.activation && leases.size === 0 ? entry.activation.drained : undefined;
      return [
        drained,
        { ...current, identities: withIdentity(current, identity, { ...entry, leases }) },
      ] as const;
    }).pipe(
      Effect.flatMap((drained) =>
        drained ? Deferred.succeed(drained, undefined).pipe(Effect.asVoid) : Effect.void,
      ),
    );

  const releaseActivation = (identity: string, activation: Activation) =>
    Ref.update(state, (current) => {
      const entry = current.identities.get(identity) ?? EMPTY;
      if (entry.activation?.token !== activation.token) return current;
      return {
        ...current,
        identities: withIdentity(current, identity, { ...entry, activation: undefined }),
      };
    }).pipe(Effect.andThen(Deferred.succeed(activation.released, undefined)), Effect.asVoid);

  type LeaseDecision =
    | { readonly _tag: "Leased"; readonly id: number }
    | { readonly _tag: "Wait"; readonly released: Deferred.Deferred<void> };

  const acquireProcess: OmpExecutableGateShape["acquireProcess"] = Effect.fn(
    "OmpExecutableGate.acquireProcess",
  )(function* (identity, leaseOptions) {
    const scope = yield* Scope.Scope;
    // One atomic reservation. Taking the lease and registering its release
    // are uninterruptible together, so an interrupted start cannot leak it.
    const attempt = Effect.uninterruptible(
      Effect.gen(function* () {
        const decision = yield* Ref.modify(
          state,
          (current): readonly [LeaseDecision, GateState] => {
            const entry = current.identities.get(identity) ?? EMPTY;
            const activation = entry.activation;
            if (activation && activation.token !== leaseOptions.activation?.token) {
              return [{ _tag: "Wait", released: activation.released }, current];
            }
            const id = current.nextId;
            const leases = new Map(entry.leases).set(id, leaseOptions.kind);
            return [
              { _tag: "Leased", id },
              {
                nextId: id + 1,
                identities: withIdentity(current, identity, { ...entry, leases }),
              },
            ];
          },
        );
        if (decision._tag === "Leased") {
          yield* Scope.addFinalizer(scope, releaseLease(identity, decision.id));
        }
        return decision;
      }),
    );
    const leaseWhenFree: Effect.Effect<void> = attempt.pipe(
      Effect.flatMap((decision) =>
        decision._tag === "Leased"
          ? Effect.void
          : Deferred.await(decision.released).pipe(Effect.andThen(leaseWhenFree)),
      ),
    );
    yield* leaseWhenFree.pipe(
      Effect.timeoutOrElse({
        duration: processWaitTimeout,
        orElse: () =>
          Effect.fail(
            busy(
              identity,
              "updating",
              `${leaseOptions.target.name} is being updated. Try again in a moment.`,
            ),
          ),
      }),
    );
  });

  type ActivationDecision =
    | {
        readonly _tag: "Held";
        readonly activation: Activation;
        readonly draining: boolean;
        readonly requested: Deferred.Deferred<void> | undefined;
      }
    | { readonly _tag: "Refused"; readonly error: OmpExecutableBusyError };

  const acquireActivation: OmpExecutableGateShape["acquireActivation"] = Effect.fn(
    "OmpExecutableGate.acquireActivation",
  )(function* (identity, { target }) {
    const scope = yield* Scope.Scope;
    const released = yield* Deferred.make<void>();
    const drained = yield* Deferred.make<void>();
    const decision = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const result = yield* Ref.modify(
          state,
          (current): readonly [ActivationDecision, GateState] => {
            const entry = current.identities.get(identity) ?? EMPTY;
            if (entry.activation) {
              return [
                {
                  _tag: "Refused",
                  error: busy(
                    identity,
                    "activation-pending",
                    `Another ${target.name} runtime change is already in progress.`,
                  ),
                },
                current,
              ];
            }
            const conversations = [...entry.leases.values()].filter(
              (kind) => kind === "session",
            ).length;
            if (conversations > 0) {
              return [
                {
                  _tag: "Refused",
                  error: busy(
                    identity,
                    "conversations-open",
                    `${target.name} still has ${conversations} open conversation${conversations === 1 ? "" : "s"}. Stop them and try again.`,
                  ),
                },
                current,
              ];
            }
            const activation: Activation = { token: current.nextId, released, drained };
            return [
              {
                _tag: "Held",
                activation,
                draining: entry.leases.size > 0,
                requested: entry.requested?.signal,
              },
              {
                nextId: current.nextId + 1,
                identities: withIdentity(current, identity, {
                  ...entry,
                  activation,
                  requested: undefined,
                }),
              },
            ];
          },
        );
        if (result._tag === "Held") {
          yield* Scope.addFinalizer(scope, releaseActivation(identity, result.activation));
          if (result.requested) yield* Deferred.succeed(result.requested, undefined);
        }
        return result;
      }),
    );
    if (decision._tag === "Refused") return yield* decision.error;
    const { activation } = decision;
    if (decision.draining) {
      yield* Deferred.await(drained).pipe(
        Effect.timeoutOrElse({
          duration: drainTimeout,
          orElse: () =>
            Effect.fail(
              busy(
                identity,
                "work-running",
                `${target.name} is still finishing background work. Try the runtime change again in a moment.`,
              ),
            ),
        }),
        // Release at once: waiting processes must not stall until the
        // caller's scope closes.
        Effect.onError(() => releaseActivation(identity, activation)),
      );
    }
    return { identity, token: activation.token };
  });

  const leaveActivationRequest = (identity: string, signal: Deferred.Deferred<void>) =>
    Ref.update(state, (current) => {
      const entry = current.identities.get(identity);
      // An activation that resolved this signal has already cleared it.
      if (!entry || entry.requested?.signal !== signal) return current;
      const waiters = entry.requested.waiters - 1;
      return {
        ...current,
        identities: withIdentity(current, identity, {
          ...entry,
          requested: waiters > 0 ? { signal, waiters } : undefined,
        }),
      };
    });

  const activationRequested = Effect.fn("OmpExecutableGate.activationRequested")(function* (
    identity: string,
  ) {
    const fresh = yield* Deferred.make<void>();
    // Joining and leaving the request are paired, so an interrupted waiter cannot retain it.
    yield* Effect.uninterruptibleMask((restore) =>
      Ref.modify(state, (current): readonly [Deferred.Deferred<void> | undefined, GateState] => {
        const entry = current.identities.get(identity) ?? EMPTY;
        if (entry.activation) return [undefined, current];
        const signal = entry.requested?.signal ?? fresh;
        const waiters = (entry.requested?.waiters ?? 0) + 1;
        return [
          signal,
          {
            ...current,
            identities: withIdentity(current, identity, {
              ...entry,
              requested: { signal, waiters },
            }),
          },
        ];
      }).pipe(
        Effect.flatMap((signal) =>
          signal
            ? restore(Deferred.await(signal)).pipe(
                Effect.ensuring(leaveActivationRequest(identity, signal)),
              )
            : Effect.void,
        ),
      ),
    );
  });

  const verifiedVersion = Effect.fn("OmpExecutableGate.verifiedVersion")(function* <A, E, R>(
    key: string,
    verify: Effect.Effect<A, E, R>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* Ref.get(versions)).get(key);
    if (cached && cached.expiresAt > now) return cached.verified as A;
    const verified = yield* verify;
    yield* Ref.update(versions, (current) => {
      const next = new Map([...current].filter(([, entry]) => entry.expiresAt > now));
      next.delete(key);
      while (next.size >= MAX_VERSION_CACHE_ENTRIES) {
        const oldest = next.keys().next().value;
        if (oldest === undefined) break;
        next.delete(oldest);
      }
      return next.set(key, { verified, expiresAt: now + VERSION_CACHE_TTL_MS });
    });
    return verified;
  });

  return OmpExecutableGate.of({
    acquireProcess,
    acquireActivation,
    activationRequested,
    verifiedVersion,
  });
});

export const layer = Layer.effect(OmpExecutableGate, makeOmpExecutableGate());

/**
 * The executable identity: its real path. A path that does not exist yet (a
 * managed runtime before its first activation) keeps the real path of its
 * nearest existing parent, so it matches the identity it will have once
 * installed.
 */
export const canonicalOmpExecutablePath = Effect.fn("canonicalOmpExecutablePath")(function* (
  executable: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolute = path.resolve(executable);
  const canonical = (candidate: string): Effect.Effect<string> =>
    fs.realPath(candidate).pipe(
      Effect.catch(() => {
        const parent = path.dirname(candidate);
        return parent === candidate
          ? Effect.succeed(candidate)
          : canonical(parent).pipe(Effect.map((real) => path.join(real, path.basename(candidate))));
      }),
    );
  return yield* canonical(absolute);
});
