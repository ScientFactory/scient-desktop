// oxlint-disable effecttsgo/node-builtin-import -- Random material is generated at the encrypted storage boundary.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import {
  ServerSecretStore,
  SecretStoreDecodeError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  isSecretAlreadyExistsError,
} from "../../auth/ServerSecretStore.ts";
import { AccountVault, layer as vaultLayer } from "./AccountVault.ts";
import { awaitsPerson } from "./awaitPerson.ts";

export class AccountsSecretStore extends Context.Service<
  AccountsSecretStore,
  ServerSecretStore["Service"]
>()("t3/scient/accounts/AccountsSecretStore") {}

// Invalid UTF-8 distinguishes sealed records from legacy Custom models key text.
const SEALED = 0xff;
const resource = "encrypted secret";

export const makeAccountsSecretStore = Effect.fn("AccountsSecretStore.make")(function* (
  store: ServerSecretStore["Service"],
  vault: AccountVault["Service"],
) {
  const lock = yield* Semaphore.make(1);
  const serialized = <A, E>(effect: Effect.Effect<A, E>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));
  const seal = Effect.fn("AccountsSecretStore.seal")(function* (name: string, value: Uint8Array) {
    const blob = yield* vault.encrypt(name, Redacted.make(value)).pipe(
      // A store waiting for the person says so (`awaitsPerson`), as on a read.
      Effect.mapError(
        (error) =>
          new SecretStorePersistError({
            resource,
            cause: awaitsPerson(error) ? error : new Error("Encryption unavailable."),
          }),
      ),
    );
    return Uint8Array.from([SEALED, ...blob]);
  });
  const read = Effect.fn("AccountsSecretStore.read")(function* (name: string) {
    const stored = yield* store.get(name);
    if (Option.isNone(stored)) return Option.none<Uint8Array>();
    if (stored.value[0] === SEALED) {
      const value = yield* vault.decrypt(name, stored.value.subarray(1)).pipe(
        // A store waiting for the person says so (`awaitsPerson`); any other failure is generic.
        Effect.mapError(
          (error) =>
            new SecretStoreDecodeError({
              resource,
              cause: awaitsPerson(error) ? error : new Error("Decryption unavailable."),
            }),
        ),
      );
      return Option.some(Redacted.value(value));
    }
    const legacy = Redacted.make(stored.value);
    yield* store.set(name, yield* seal(name, Redacted.value(legacy)));
    return Option.some(Redacted.value(legacy));
  });
  return AccountsSecretStore.of({
    ...(store.directory === undefined ? {} : { directory: store.directory }),
    get: Effect.fn("AccountsSecretStore.get")((name) => serialized(read(name))),
    set: Effect.fn("AccountsSecretStore.set")((name, value) =>
      serialized(seal(name, value).pipe(Effect.flatMap((blob) => store.set(name, blob)))),
    ),
    create: Effect.fn("AccountsSecretStore.create")((name, value) =>
      serialized(seal(name, value).pipe(Effect.flatMap((blob) => store.create(name, blob)))),
    ),
    getOrCreateRandom: Effect.fn("AccountsSecretStore.getOrCreateRandom")((name, bytes) =>
      serialized(
        Effect.gen(function* () {
          const existing = yield* read(name);
          if (Option.isSome(existing)) return existing.value;
          const value = yield* Effect.try({
            try: () => Redacted.make(Uint8Array.from(NodeCrypto.randomBytes(bytes))),
            catch: () =>
              new SecretStoreRandomGenerationError({
                resource,
                cause: new Error("Random generation unavailable."),
              }),
          });
          const blob = yield* seal(name, Redacted.value(value));
          return yield* store.create(name, blob).pipe(
            Effect.as(Redacted.value(value)),
            Effect.catchIf(isSecretAlreadyExistsError, () =>
              read(name).pipe(
                Effect.flatMap(
                  Option.match({
                    onSome: Effect.succeed,
                    onNone: () =>
                      Effect.fail(
                        new SecretStoreDecodeError({
                          resource,
                          cause: new Error("Concurrent secret unavailable."),
                        }),
                      ),
                  }),
                ),
              ),
            ),
          );
        }),
      ),
    ),
    remove: Effect.fn("AccountsSecretStore.remove")((name) => serialized(store.remove(name))),
  });
});

export const layer = Layer.effect(
  AccountsSecretStore,
  Effect.gen(function* () {
    return yield* makeAccountsSecretStore(yield* ServerSecretStore, yield* AccountVault);
  }),
).pipe(Layer.provide(vaultLayer));

/**
 * Seals one-time card answers. The salt that names them stays plain: it is read at startup, and
 * startup must not wait for the keychain.
 */
export const secretRequestStoreLayer = Layer.effect(
  ServerSecretStore,
  Effect.gen(function* () {
    const plain = yield* ServerSecretStore;
    const sealed = yield* AccountsSecretStore;
    const pick = (name: string) => (name === "secret-request-salt" ? plain : sealed);
    return ServerSecretStore.of({
      ...plain,
      get: Effect.fn("SecretRequestStore.get")((name) => pick(name).get(name)),
      set: Effect.fn("SecretRequestStore.set")((name, value) => pick(name).set(name, value)),
      create: Effect.fn("SecretRequestStore.create")((name, value) =>
        pick(name).create(name, value),
      ),
      getOrCreateRandom: Effect.fn("SecretRequestStore.getOrCreateRandom")((name, bytes) =>
        pick(name).getOrCreateRandom(name, bytes),
      ),
      remove: Effect.fn("SecretRequestStore.remove")((name) => pick(name).remove(name)),
    });
  }),
).pipe(Layer.provide(layer));
