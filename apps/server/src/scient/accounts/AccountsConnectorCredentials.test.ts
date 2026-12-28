import { expect, it } from "@effect/vitest";
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import { VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { ConnectorCredentialStore } from "../extensions/connectors/ConnectorCredentialStore.ts";
import { AccountVault, decryptBlob, encryptBlob, makeAccountVault } from "./AccountVault.ts";
import * as EncryptedCredentials from "./AccountsConnectorCredentials.ts";
import { keychainFailures, sessionLost } from "./MacVault.ts";
import { ACCOUNTS_AWAIT_PERSON } from "./awaitPerson.ts";
import { memoryStore, noKeychain, syntheticValue } from "./Accounts.testkit.ts";

const owner = { type: "connector", connectorId: "synthetic-connector" } as const;
const make = Effect.fn("AccountsConnectorCredentialsTest.make")(function* (
  storage: ReturnType<typeof memoryStore>,
  closed?: string,
) {
  const opened = yield* makeAccountVault(storage.store, "/synthetic/connector", noKeychain);
  const refuse = () => Effect.fail(new AccountsError({ reason: "unavailable", message: closed! }));
  const vault = closed === undefined ? opened : { ...opened, encrypt: refuse, decrypt: refuse };
  return yield* credentials(storage, vault);
});

const credentials = Effect.fn("AccountsConnectorCredentialsTest.credentials")(function* (
  storage: ReturnType<typeof memoryStore>,
  vault: AccountVault["Service"],
) {
  const context = yield* Layer.build(
    EncryptedCredentials.layer.pipe(
      Layer.provide(Layer.succeed(AccountVault, vault)),
      Layer.provide(Layer.succeed(ServerSecretStore, storage.store)),
    ),
  );
  return Context.get(context, ConnectorCredentialStore);
});

it.effect("migrates a legacy envelope in place without losing ownership, version or material", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const value = syntheticValue();
    const ref = VaultSecretRef.make("connector-00000000-0000-4000-8000-000000000000");
    const envelope = `{"format":1,"version":7,"kind":"bearer","label":"Synthetic","owner":{"type":"connector","connectorId":"synthetic-connector"},"material":"${Buffer.from(value).toString("base64")}"}`;
    storage.blobs.set(ref, new TextEncoder().encode(envelope));
    const store = yield* make(storage);
    const read = yield* store.readOwned(ref, owner);
    expect(Option.isSome(read) && new TextDecoder().decode(read.value.material) === value).toBe(
      true,
    );
    expect(Option.isSome(read) && read.value.version === 7).toBe(true);
    expect(storage.blobs.get(ref)?.[0]).toBe(1);
    expect(
      Buffer.from(storage.blobs.get(ref)!).includes(Buffer.from(value).toString("base64")),
    ).toBe(false);
    const restarted = yield* make(storage);
    const next = yield* restarted.readOwned(ref, owner);
    expect(Option.isSome(next) && new TextDecoder().decode(next.value.material) === value).toBe(
      true,
    );
  }),
);

it.effect(
  "encrypts credentials, isolates owners and preserves compare-and-swap under concurrent replacement",
  () =>
    Effect.gen(function* () {
      const storage = memoryStore();
      const store = yield* make(storage);
      const value = syntheticValue();
      const ref = yield* store.put(owner, "bearer", new TextEncoder().encode(value), {
        label: "Synthetic",
      });
      expect(Buffer.from(storage.blobs.get(ref)!).includes(value)).toBe(false);
      expect(
        Option.isNone(yield* store.readOwned(ref, { type: "connector", connectorId: "other" })),
      ).toBe(true);
      const second = new TextEncoder().encode(syntheticValue());
      expect(yield* store.replace(ref, second, 1)).toBe(2);
      const replaced = yield* store.readOwned(ref, owner);
      expect(
        Option.map(replaced, ({ material, version }) => ({
          material: Buffer.from(material).toString(),
          version,
        })),
      ).toEqual(Option.some({ material: Buffer.from(second).toString(), version: 2 }));
      // Distinct bytes per writer, so a losing writer that still persisted its bytes shows.
      const contenders = [syntheticValue(), syntheticValue()].map((v) =>
        new TextEncoder().encode(v),
      );
      const results = yield* Effect.forEach(
        contenders,
        (material) => store.replace(ref, material, 2).pipe(Effect.result),
        { concurrency: 2 },
      );
      const winner = results.findIndex((result) => result._tag === "Success");
      expect(results.map((result) => result._tag).toSorted()).toEqual(["Failure", "Success"]);
      expect(results[1 - winner]).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "SecretVersionConflict", expectedVersion: 2, actualVersion: 3 },
      });
      const stored = (expected: Uint8Array) =>
        Effect.map(store.readOwned(ref, owner), (read) =>
          expect(
            Option.map(read, ({ material, version }) => ({
              material: Buffer.from(material).toString(),
              version,
            })),
          ).toEqual(Option.some({ material: Buffer.from(expected).toString(), version: 3 })),
        );
      yield* stored(contenders[winner]!);
      // A stale writer afterwards is refused and leaves the winner's bytes in place.
      const stale = new TextEncoder().encode(syntheticValue());
      expect((yield* store.replace(ref, stale, 2).pipe(Effect.flip))._tag).toBe(
        "SecretVersionConflict",
      );
      yield* stored(contenders[winner]!);
      yield* store.remove(ref);
      expect(Option.isNone(yield* store.readOwned(ref, owner))).toBe(true);
      expect(storage.blobs.has(ref)).toBe(false);
    }),
);

it.effect("refuses tampered or misplaced encrypted connector envelopes", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const store = yield* make(storage);
    const ref = yield* store.put(owner, "bearer", new TextEncoder().encode(syntheticValue()), {
      label: "Synthetic",
    });
    const other = VaultSecretRef.make("connector-11111111-1111-4111-8111-111111111111");
    storage.blobs.set(other, storage.blobs.get(ref)!.slice());
    expect((yield* store.readOwned(other, owner).pipe(Effect.flip)).reason).toBe("invalid-input");
    const bytes = storage.blobs.get(ref)!;
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    expect((yield* store.readOwned(ref, owner).pipe(Effect.flip)).reason).toBe("invalid-input");
    expect(Option.isNone(yield* store.readOwned(VaultSecretRef.make("../outside"), owner))).toBe(
      true,
    );
  }),
);

it.effect(
  "says the store waits for the person, and nothing more, when that is why it is closed",
  () =>
    Effect.gen(function* () {
      const material = new TextEncoder().encode(syntheticValue());
      const storage = memoryStore();
      const store = yield* make(storage);
      const ref = yield* store.put(owner, "oauth-connection", material, { label: "Synthetic" });
      const away = yield* make(storage, ACCOUNTS_AWAIT_PERSON);
      expect(yield* Effect.flip(away.readOwned(ref, owner))).toMatchObject({
        reason: "state-unavailable",
        message: ACCOUNTS_AWAIT_PERSON,
      });
      const waiting = yield* Effect.flip(
        away.put(owner, "bearer", material, { label: "Synthetic" }),
      );
      expect(waiting).toMatchObject({
        reason: "state-unavailable",
        message: ACCOUNTS_AWAIT_PERSON,
      });

      const broken = yield* make(memoryStore(), "Scient Accounts store is unavailable.");
      const failed = yield* Effect.flip(
        broken.put(owner, "bearer", material, { label: "Synthetic" }),
      );
      expect(failed.message).toBe("Connector credentials are unavailable.");
    }),
);

it.effect("keeps an OAuth sign-in retryable when the helper disconnects after opening", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const key = Redacted.make(new Uint8Array(32).fill(42));
    const check = yield* encryptBlob(key, "accounts-vault", Redacted.make(new Uint8Array()));
    storage.blobs.set("accounts-vault", Uint8Array.from([2, ...new Uint8Array(16), ...check]));
    let connected = true;
    let reopen: "denied" | "wrong-key" | "ok" = "denied";
    const vault = yield* makeAccountVault(storage.store, "/synthetic/connector", {
      ...noKeychain,
      openNative: (_account, _create, silent) => {
        if (silent && reopen === "denied") return Effect.fail(keychainFailures.interaction);
        connected = true;
        const current = silent && reopen === "wrong-key" ? Redacted.make(new Uint8Array(32)) : key;
        return Effect.succeed({
          encrypt: (name, data) => encryptBlob(current, name, data),
          decrypt: (name, data) =>
            connected
              ? decryptBlob(current, name, data).pipe(
                  Effect.mapError(() => keychainFailures.invalid),
                )
              : Effect.fail(sessionLost),
        });
      },
    });
    const store = yield* credentials(storage, vault);
    const ref = yield* store.put(
      owner,
      "oauth-connection",
      new TextEncoder().encode(syntheticValue()),
      {
        label: "Synthetic",
      },
    );
    connected = false;
    expect((yield* Effect.flip(store.readOwned(ref, owner))).reason).toBe("state-unavailable");
    expect(Option.isSome(yield* store.readOwned(ref, owner))).toBe(true);
    // Failure to verify the vault on silent reopen says nothing about this sign-in.
    connected = false;
    reopen = "wrong-key";
    expect((yield* Effect.flip(store.readOwned(ref, owner))).reason).toBe("state-unavailable");
    expect(Option.isSome(yield* store.readOwned(ref, owner))).toBe(true);
    // A verified reopen lets the retry detect actual damage to the record.
    connected = false;
    reopen = "ok";
    storage.blobs.set(ref, new Uint8Array([1]));
    expect((yield* Effect.flip(store.readOwned(ref, owner))).reason).toBe("invalid-input");
  }),
);
