import { describe, expect, it } from "@effect/vitest";
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import { SecretStorePersistError } from "../../auth/ServerSecretStore.ts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { decryptBlob, encryptBlob, makeAccountVault } from "./AccountVault.ts";
import { memoryStore, noKeychain, syntheticValue } from "./Accounts.testkit.ts";
import {
  nativeVaultFailure,
  keychainFailures,
  sessionLost,
  type OpenMacVault,
} from "./MacVault.ts";

describe("desktop credential service", () => {
  it("distinguishes transport loss from approval, data and Keychain errors", () => {
    expect(nativeVaultFailure(-1)).toBe(keychainFailures.invalid);
    expect(nativeVaultFailure(-2)).toBe(sessionLost);
    expect(nativeVaultFailure(-3)).not.toBe(sessionLost);
    expect(nativeVaultFailure(-4)).toBe(keychainFailures.missing);
    expect(nativeVaultFailure(-5)).toBe(keychainFailures.interaction);
    expect(nativeVaultFailure(-6)).toBe(keychainFailures.denied);
    expect(nativeVaultFailure(-7)).toBe(keychainFailures.duplicate);
    expect(nativeVaultFailure(7)).not.toBe(sessionLost);
  });
  const denied = () => Effect.fail(new AccountsError({ reason: "unavailable", message: "Denied" }));
  const material = () => Redacted.make(new TextEncoder().encode(syntheticValue()));
  const cipher = (key: Redacted.Redacted<Uint8Array>) => ({
    encrypt: (name: string, value: Redacted.Redacted<Uint8Array>) => encryptBlob(key, name, value),
    decrypt: (name: string, value: Uint8Array) => decryptBlob(key, name, value),
  });

  it.effect(
    "opens a version 2 Keychain sentinel without exporting a key and recovers after disconnect",
    () =>
      Effect.gen(function* () {
        const { store, blobs } = memoryStore();
        const key = Redacted.make(new Uint8Array(32).fill(37));
        const check = yield* encryptBlob(key, "accounts-vault", Redacted.make(new Uint8Array()));
        blobs.set("accounts-vault", Uint8Array.from([2, ...new Uint8Array(16), ...check]));
        let opens = 0;
        let connected = true;
        let silentOpens = 0;
        let approved = false;
        const openNative: OpenMacVault = (account, create, silent) => {
          expect(account).toMatch(/^[0-9a-f]{64}$/u);
          expect(create).toBe(false);
          if (silent) {
            silentOpens++;
            if (!approved) return denied();
            connected = true;
          } else opens++;
          const implementation = cipher(key);
          return Effect.succeed({
            ...implementation,
            encrypt: (name, value) =>
              connected ? implementation.encrypt(name, value) : Effect.fail(sessionLost),
          });
        };
        const vault = yield* makeAccountVault(store, "/synthetic", { ...noKeychain, openNative });
        expect(yield* vault.openWithoutPrompt).toBe(false);
        expect(opens).toBe(0);
        expect(silentOpens).toBe(1);
        const value = material();
        const blob = yield* vault.encrypt("record", value);
        expect(yield* vault.openWithoutPrompt).toBe(true);
        expect(Redacted.value(yield* vault.decrypt("record", blob))).toEqual(Redacted.value(value));
        yield* vault.decrypt("wrong-name", blob).pipe(Effect.flip);
        expect(yield* vault.openWithoutPrompt).toBe(true);
        expect(silentOpens).toBe(1);
        connected = false;
        approved = true;
        const after = yield* vault.encrypt("record", value);
        expect(Redacted.value(yield* vault.decrypt("record", after))).toEqual(
          Redacted.value(value),
        );
        expect(silentOpens).toBe(2);
        expect(opens).toBe(1);
        connected = false;
        approved = false;
        yield* vault.encrypt("record", value).pipe(Effect.flip);
        expect(yield* vault.openWithoutPrompt).toBe(false);
        expect(opens).toBe(1);
        expect(vault.usesHelper()).toBe(true);
        connected = true;
        expect(yield* vault.protection).toBe("keychain");
        expect(opens).toBe(2);
        expect(blobs.has("accounts-master-key")).toBe(false);
      }),
  );

  it.effect("defaults an empty desktop vault to a verified helper generation and reopens it", () =>
    Effect.gen(function* () {
      const { store, blobs } = memoryStore();
      const key = Redacted.make(new Uint8Array(32).fill(37));
      let created: string | undefined;
      const openNative: OpenMacVault = (account, create) => {
        if (create) {
          expect(created).toBeUndefined();
          created = account;
        } else expect(account).toBe(created);
        return Effect.succeed({
          ...cipher(key),
          probe: (check) => decryptBlob(key, "accounts-vault", check).pipe(Effect.asVoid),
        });
      };
      const adapter = { ...noKeychain, read: () => Effect.succeed(null), openNative };
      const desktop = yield* makeAccountVault(store, "/fake", adapter);
      expect(yield* desktop.openWithoutPrompt).toBe(false);
      expect(created).toBeUndefined();
      const value = material();
      const record = yield* desktop.encrypt("record", value);
      expect(desktop.usesHelper()).toBe(true);
      expect([...blobs.keys()]).toEqual(["accounts-vault"]);
      expect(blobs.get("accounts-vault")?.[0]).toBe(2);
      const next = yield* makeAccountVault(store, "/fake", adapter);
      expect(yield* next.openWithoutPrompt).toBe(true);
      expect(Redacted.value(yield* next.decrypt("record", record))).toEqual(Redacted.value(value));
      const cli = yield* makeAccountVault(store, "/fake", noKeychain);
      yield* Effect.flip(cli.protection);
    }),
  );
  it.effect.each(["probe", "publication"])(
    "reuses the pending generation after failed %s",
    (step) =>
      Effect.gen(function* () {
        const { store, blobs } = memoryStore();
        const key = Redacted.make(new Uint8Array(32).fill(72));
        const calls: Array<[string, boolean]> = [];
        const desktop = yield* makeAccountVault(
          {
            ...store,
            create: (name, bytes) =>
              step === "publication" && calls.length === 1
                ? Effect.fail(
                    new SecretStorePersistError({
                      resource: name,
                      cause: new Error("Synthetic disk failure"),
                    }),
                  )
                : store.create(name, bytes),
          },
          "/fake",
          {
            ...noKeychain,
            read: () => Effect.succeed(null),
            openNative: (account, create) => {
              calls.push([account, create]);
              if (calls.length > 1 && (create || calls[0]?.[0] !== account)) return denied();
              return Effect.succeed({
                ...cipher(key),
                probe: (check) =>
                  step === "probe" && calls.length === 1
                    ? denied()
                    : decryptBlob(key, "accounts-vault", check).pipe(Effect.asVoid),
              });
            },
          },
        );
        yield* Effect.flip(desktop.protection);
        expect(blobs.size).toBe(0);
        expect(yield* desktop.protection).toBe("keychain");
        expect(yield* desktop.verify).toBe(true);
        expect(calls.map(([, create]) => create)).toEqual([true, false]);
        expect(blobs.get("accounts-vault")?.[0]).toBe(2);
      }),
  );
  it.effect("never publishes an unverified generation or falls back to an older format", () =>
    Effect.gen(function* () {
      const { store, blobs } = memoryStore();
      const desktop = yield* makeAccountVault(store, "/fake", {
        ...noKeychain,
        read: () => Effect.succeed(null),
        write: () => Effect.die("unexpected fallback"),
        openNative: () =>
          Effect.succeed({
            ...cipher(Redacted.make(new Uint8Array(32).fill(1))),
            probe: () => denied(),
          }),
      });
      yield* Effect.flip(desktop.protection);
      expect(blobs.size).toBe(0);
      expect(desktop.usesHelper()).toBe(false);
    }),
  );
  it.effect("keeps compatible Keychain access for profiles without a helper", () =>
    Effect.gen(function* () {
      const { store, blobs } = memoryStore();
      let key: Redacted.Redacted<string> | null = null;
      const adapter = {
        ...noKeychain,
        read: () => Effect.succeed(key),
        write: (_: string, k: Redacted.Redacted<string>) =>
          Effect.sync(() => {
            key = k;
          }),
      };
      const desktop = yield* makeAccountVault(store, "/fake", adapter);
      expect(yield* desktop.protection).toBe("keychain");
      expect(blobs.get("accounts-vault")?.[0]).toBe(1);
      const cli = yield* makeAccountVault(store, "/fake", adapter);
      expect(yield* cli.protection).toBe("keychain");
      expect(yield* cli.verify).toBe(true);
    }),
  );
  it.effect("never downgrades a refused creation or replaces an orphaned vault", () =>
    Effect.gen(function* () {
      const { store, blobs } = memoryStore();
      let calls = 0;
      const vault = yield* makeAccountVault(store, "/synthetic", {
        ...noKeychain,
        read: () => Effect.succeed(null),
        write: () => Effect.die("unexpected legacy write"),
        openNative: () => {
          calls++;
          return denied();
        },
      });
      yield* vault.protection.pipe(Effect.flip);
      expect(blobs.size).toBe(0);
      blobs.set("accounts-state", new Uint8Array([1]));
      yield* vault.protection.pipe(Effect.flip);
      expect(calls).toBe(1);
      expect([...blobs.keys()]).toEqual(["accounts-state"]);
      for (const name of [
        "accounts-removed",
        "connector-00000000-0000-4000-8000-000000000001",
        "accounts-model-escrow-v1-id",
        "accounts-value-id",
        "secret-request-" + "a".repeat(32),
        "custom-model-test",
      ]) {
        blobs.clear();
        const sealed = name.startsWith("secret-request-") || name.startsWith("custom-model-");
        blobs.set(name, new Uint8Array(sealed ? [255, 1] : [1]));
        yield* Effect.flip(vault.protection);
        expect(calls).toBe(1);
      }
    }),
  );
});
