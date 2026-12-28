import * as SecureRandom from "effect/crypto/SecureRandom";
import { CLOUD_CLI_DESIRED_LINK_SECRET } from "../../cloud/CliState.ts";
import { ConnectBinding, ConnectCopy } from "@t3tools/contracts/relay";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Secrets from "../../auth/ServerSecretStore.ts";

export const legacyOff = "scient-connect-off";
const name = "scient-connect-decisions-v1";
const Journal = Schema.Struct({
  issued: Schema.Int,
  reconcile: Schema.optionalKey(Schema.Boolean),
  identity: Schema.NullOr(
    Schema.Struct({
      relay: Schema.String,
      environmentId: Schema.String,
      environmentPublicKey: Schema.String,
    }),
  ),
  target: Schema.NullOr(Schema.String),
  installed: Schema.NullOr(ConnectBinding),
  off: Schema.Boolean,
  cleanup: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      paused: Schema.Boolean,
      through: Schema.Int,
      observed: Schema.NullOr(ConnectBinding),
      stopped: Schema.Boolean,
      copy: ConnectCopy,
      reported: Schema.Boolean,
    }),
  ),
});
export type State = typeof Journal.Type;
type Store = Secrets.ServerSecretStore["Service"];
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Journal));
export const empty: State = {
  issued: 0,
  identity: null,
  target: null,
  installed: null,
  off: false,
  cleanup: null,
};
export const same = (a: ConnectBinding | null | undefined, b: ConnectBinding | null | undefined) =>
  !!a && a.generation === b?.generation && a.environmentPublicKey === b.environmentPublicKey;
export const read = Effect.fn("ConnectJournal.read")(function* (store: Store) {
  const value = yield* store.get(name);
  if (Option.isNone(value)) return null;
  return yield* decode(new TextDecoder().decode(value.value)).pipe(
    Effect.mapError((cause) => new Secrets.SecretStoreDecodeError({ resource: name, cause })),
  );
});
export const save = (store: Store, state: State) =>
  store.set(name, new TextEncoder().encode(JSON.stringify(state)));

// One service instance per server. Do not hold this turn during provisioning, shutdown or reports.
const turns = new WeakMap<Store, Semaphore.Semaphore>();
export function turn<A, E, R>(store: Store, work: Effect.Effect<A, E, R>) {
  let lock = turns.get(store);
  if (!lock) {
    lock = Semaphore.makeUnsafe(1);
    turns.set(store, lock);
  }
  return lock.withPermits(1)(Effect.uninterruptible(work));
}
const volatileOff = new WeakSet<Store>();
export const isInhibited = (store: Store) => volatileOff.has(store);
export const inhibit = (store: Store) => volatileOff.add(store);
export const resume = (store: Store) => volatileOff.delete(store);
export const blocked = Effect.fn("ConnectJournal.blocked")(
  function* (store: Store) {
    if (volatileOff.has(store)) return true;
    const state = yield* read(store);
    if (!state)
      return (
        Option.isSome(yield* store.get(legacyOff)) &&
        Option.isNone(yield* store.get(CLOUD_CLI_DESIRED_LINK_SECRET))
      );
    return state.off || (!!state.cleanup && (!state.cleanup.stopped || !state.installed));
  },
  Effect.orElseSucceed(() => true),
);

export const beginOff = (state: State): State => ({
  ...state,
  reconcile: false,
  off: true,
  target: null,
  cleanup: {
    id: SecureRandom.uuidV4Unsafe(),
    paused: false,
    through: state.issued,
    observed: state.installed,
    stopped: false,
    copy: "pending",
    reported: false,
  },
});
const invalid = () =>
  new Secrets.SecretStoreDecodeError({ resource: name, cause: "Connect installation changed" });
export const reserve = (
  store: Store,
  identity: NonNullable<State["identity"]>,
  target: string,
  maximum: number,
  expected: State,
) =>
  turn(
    store,
    Effect.gen(function* () {
      const state = yield* read(store);
      const moved =
        state?.identity &&
        (state.identity.environmentId !== identity.environmentId ||
          state.identity.relay !== identity.relay ||
          state.identity.environmentPublicKey !== identity.environmentPublicKey);
      if (
        !state ||
        state.off ||
        volatileOff.has(store) ||
        state.issued !== expected.issued ||
        state.cleanup?.id !== expected.cleanup?.id ||
        ((maximum > state.issued || moved) && !state.reconcile) ||
        (state.cleanup && (!state.cleanup.stopped || (moved && state.cleanup.copy !== "stopped")))
      )
        return yield* invalid();
      const issued = Math.max(moved ? 0 : state.issued, maximum) + 1;
      if (!Number.isSafeInteger(issued)) return yield* invalid();
      yield* save(store, {
        ...(moved ? empty : state),
        identity,
        issued,
        target,
        reconcile: false,
      });
      return issued;
    }),
  );

export const install = (
  store: Store,
  relay: string,
  account: string,
  binding: ConnectBinding | undefined,
  commit = true,
) =>
  turn(
    store,
    Effect.gen(function* () {
      const state = yield* read(store);
      if (!state && !binding) return;
      if (
        !state ||
        !binding ||
        state.off ||
        volatileOff.has(store) ||
        state.target !== account ||
        state.issued !== binding.generation ||
        state.identity?.relay !== relay ||
        state.identity.environmentPublicKey !== binding.environmentPublicKey
      )
        return yield* invalid();
      if (commit) yield* save(store, { ...state, target: null, installed: binding });
    }),
  );

// A pause blocks entry before any settings write. Requests that already entered drain separately.
const uploads = new WeakMap<Store, Set<Deferred.Deferred<void>>>();
export const beginDrain = (store: Store) => {
  for (const signal of uploads.get(store) ?? []) Deferred.doneUnsafe(signal, Effect.void);
};
export const copyBlocked = Effect.fn("ConnectJournal.copyBlocked")(
  function* (store: Store) {
    const state = yield* read(store);
    if (!state) return yield* blocked(store);
    return (
      (state.cleanup !== null && state.cleanup.copy !== "stopped") ||
      (volatileOff.has(store) && !state.off)
    );
  },
  Effect.orElseSucceed(() => true),
);
export const drained = (store: Store) => !uploads.get(store);
export const upload = <A, E, R>(store: Store, request: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    turn(
      store,
      Effect.gen(function* () {
        if (yield* copyBlocked(store)) return null;
        const signal = yield* Deferred.make<void>();
        const active = uploads.get(store) ?? new Set<Deferred.Deferred<void>>();
        active.add(signal);
        uploads.set(store, active);
        return signal;
      }),
    ),
    (signal) =>
      signal === null
        ? Effect.succeed(Option.none<A>())
        : Effect.raceFirst(
            Effect.asSome(request),
            Deferred.await(signal).pipe(
              Effect.andThen(Effect.sleep("90 seconds")),
              Effect.as(Option.none<A>()),
            ),
          ),
    (signal) =>
      Effect.sync(() => {
        if (signal === null) return;
        const active = uploads.get(store);
        active?.delete(signal);
        if (!active?.size) uploads.delete(store);
      }),
  );

// Serialize Cloud copy choices separately so a slow settings store cannot delay Off.
const copies = new WeakMap<Store, Semaphore.Semaphore>();
export function copyTurn<A, E, R>(store: Store, work: Effect.Effect<A, E, R>) {
  let lock = copies.get(store);
  if (!lock) {
    lock = Semaphore.makeUnsafe(1);
    copies.set(store, lock);
  }
  return lock.withPermits(1)(work);
}
