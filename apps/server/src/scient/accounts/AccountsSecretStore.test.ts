import { expect, it } from "@effect/vitest";
import {
  CustomModelError,
  type CustomModelConnection,
  type CustomModelsSettings,
} from "@t3tools/contracts/customModels";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  customModelSecretName,
  prepareCustomModelSave,
  resolveCustomModelKey,
  resolveCustomModels,
  saveCustomModel,
  withCustomModelKeyHints,
} from "../../customModels.ts";
import { ClientActivityLeases } from "./clientLeases.ts";
import { makeAccountVault } from "./AccountVault.ts";
import { ACCOUNTS_AWAIT_PERSON } from "./awaitPerson.ts";
import { makeAccountsSecretStore } from "./AccountsSecretStore.ts";
import {
  memoryStore,
  noKeychain,
  recordingKeychain,
  syntheticValue,
  windowLeases,
} from "./Accounts.testkit.ts";

const make = Effect.fn("AccountsSecretStoreTest.make")(function* (
  storage: ReturnType<typeof memoryStore> = memoryStore(),
) {
  const vault = yield* makeAccountVault(storage.store, "/synthetic/custom-models", noKeychain);
  const secrets = yield* makeAccountsSecretStore(storage.store, vault);
  return { ...storage, secrets };
});
const bytes = (value: string) => new TextEncoder().encode(value);
const matches = (stored: Option.Option<Uint8Array>, value: string) =>
  Option.isSome(stored) && new TextDecoder().decode(stored.value) === value;

it.effect("resolves a legacy key and seals it once under its existing name", () =>
  Effect.gen(function* () {
    const f = yield* make();
    const value = `\u0001${syntheticValue()}`;
    const name = customModelSecretName("legacy");
    f.blobs.set(name, bytes(value));
    expect(matches(yield* f.secrets.get(name), value)).toBe(true);
    expect(Buffer.from(f.blobs.get(name)!).includes(value)).toBe(false);
    const sealed = f.blobs.get(name)!.slice();
    const restarted = yield* make(f);
    expect(matches(yield* restarted.secrets.get(name), value)).toBe(true);
    expect(Buffer.from(f.blobs.get(name)!).equals(Buffer.from(sealed))).toBe(true);
  }),
);

it.effect("round trips sealed records and refuses tampering or a different record name", () =>
  Effect.gen(function* () {
    const f = yield* make();
    const name = customModelSecretName("sealed");
    const value = syntheticValue();
    yield* f.secrets.create(name, bytes(value));
    expect(Buffer.from(f.blobs.get(name)!).includes(value)).toBe(false);
    expect(matches(yield* f.secrets.get(name), value)).toBe(true);
    expect((yield* f.secrets.create(name, bytes(syntheticValue())).pipe(Effect.result))._tag).toBe(
      "Failure",
    );
    expect(matches(yield* f.secrets.get(name), value)).toBe(true);
    const replacement = syntheticValue();
    yield* f.secrets.set(name, bytes(replacement));
    expect(matches(yield* f.secrets.get(name), replacement)).toBe(true);
    const misplaced = customModelSecretName("other");
    f.blobs.set(misplaced, f.blobs.get(name)!.slice());
    expect((yield* f.secrets.get(misplaced).pipe(Effect.flip))._tag).toBe("SecretStoreDecodeError");
    const blob = f.blobs.get(name)!;
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 1;
    expect((yield* f.secrets.get(name).pipe(Effect.flip))._tag).toBe("SecretStoreDecodeError");
    yield* f.secrets.remove(name);
    expect(Option.isNone(yield* f.secrets.get(name))).toBe(true);
    const random = yield* f.secrets.getOrCreateRandom(name, 32);
    expect(random.length).toBe(32);
    expect(
      Buffer.from(random).equals(Buffer.from(yield* f.secrets.getOrCreateRandom(name, 32))),
    ).toBe(true);
    expect(Buffer.from(f.blobs.get(name)!).includes(Buffer.from(random))).toBe(false);
  }),
);

const pi = ProviderInstanceId.make("pi");
const connection: Omit<CustomModelConnection, "credentialId"> = {
  id: "synthetic-connection",
  name: "Synthetic endpoint",
  baseUrl: "https://models.example.test/v1",
  protocol: "openai-completions",
  models: [
    {
      id: "model",
      modelId: "model/one",
      name: "One",
      contextWindow: 32000,
      maxOutputTokens: 1024,
      images: false,
      reasoning: false,
      instanceIds: [pi],
    },
  ],
};

it.effect("preserves Custom models hints, retained keys, rotation, rollback and key removal", () =>
  Effect.gen(function* () {
    const f = yield* make();
    let catalog: CustomModelsSettings = { revision: 0, connections: [] };
    const settings = () => ({ ...DEFAULT_SERVER_SETTINGS, customModels: catalog });
    const commit = (next: CustomModelsSettings) =>
      Effect.sync(() => {
        catalog = next;
      });
    const value = syntheticValue();
    yield* saveCustomModel(
      settings(),
      { revision: 0, connection, apiKey: Redacted.make(value) },
      f.secrets,
      commit,
    );
    const original = catalog.connections[0]!;
    const originalName = customModelSecretName(original.credentialId!);
    expect(Buffer.from(f.blobs.get(originalName)!).includes(value)).toBe(false);
    const { apiKeySuffix: _suffix, ...withoutHint } = original;
    const hinted = yield* withCustomModelKeyHints(
      { ...catalog, connections: [withoutHint] },
      f.secrets,
    );
    expect(hinted.connections[0]?.apiKeySuffix === value.slice(-4)).toBe(true);
    const prepared = yield* prepareCustomModelSave(
      settings(),
      { revision: catalog.revision, connection },
      f.secrets,
    );
    expect(
      prepared.connection.apiKey !== null && Redacted.value(prepared.connection.apiKey!) === value,
    ).toBe(true);
    yield* saveCustomModel(
      settings(),
      { revision: catalog.revision, connection },
      f.secrets,
      commit,
    );
    expect(catalog.connections[0]?.credentialId).toBe(original.credentialId);
    const replacement = syntheticValue();
    yield* saveCustomModel(
      settings(),
      { revision: catalog.revision, connection, apiKey: Redacted.make(replacement) },
      f.secrets,
      commit,
    );
    expect(f.blobs.has(originalName)).toBe(false);
    const resolved = yield* resolveCustomModels(catalog, pi, f.secrets);
    expect(
      resolved[0]?.apiKey !== null && Redacted.value(resolved[0]!.apiKey!) === replacement,
    ).toBe(true);
    const before = [...f.blobs.keys()];
    const failed = yield* saveCustomModel(
      settings(),
      { revision: catalog.revision, connection, apiKey: Redacted.make(syntheticValue()) },
      f.secrets,
      () => Effect.fail(new CustomModelError({ message: "Synthetic commit failure." })),
    ).pipe(Effect.result);
    expect(failed._tag).toBe("Failure");
    expect([...f.blobs.keys()]).toEqual(before);
    const keyName = customModelSecretName(catalog.connections[0]!.credentialId!);
    yield* saveCustomModel(
      settings(),
      { revision: catalog.revision, connection, removeKey: true },
      f.secrets,
      commit,
    );
    expect(f.blobs.has(keyName)).toBe(false);
    expect((yield* resolveCustomModels(catalog, pi, f.secrets))[0]?.apiKey).toBeNull();
  }),
);

it.effect("a vault closed for the person says so, never to re-enter the key", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain({ desktopBackgroundRunning: true });
    const { leases, atWindow } = yield* windowLeases(true);
    const open = Effect.suspend(() =>
      makeAccountVault(storage.store, "/synthetic/custom-models", keychain).pipe(
        Effect.provideService(ClientActivityLeases, leases),
        Effect.flatMap((vault) => makeAccountsSecretStore(storage.store, vault)),
      ),
    );
    const value = syntheticValue();
    yield* (yield* open).create(customModelSecretName("sealed"), bytes(value));
    reads.length = 0;
    // A restart, and nobody at a window yet.
    yield* atWindow(false);
    const secrets = yield* open;
    const sealed = { ...connection, credentialId: "sealed" };
    const closed = yield* resolveCustomModelKey(sealed, secrets);
    // regression: a store closed for the person read as a lost key: "Re-enter the API key".
    expect(closed.credentialError).toBe(ACCOUNTS_AWAIT_PERSON);
    // regression: so did an edit that keeps the sealed key…
    const kept = yield* prepareCustomModelSave(
      {
        ...DEFAULT_SERVER_SETTINGS,
        customModels: { revision: 1, connections: [sealed] },
      },
      { revision: 1, connection },
      secrets,
    );
    expect(kept.connection.credentialError).toBe(ACCOUNTS_AWAIT_PERSON);
    // …and a key not yet sealed, whose sealing on read waits for the person too.
    storage.blobs.set(customModelSecretName("unsealed"), bytes(syntheticValue()));
    const unsealed = { ...connection, credentialId: "unsealed" };
    expect((yield* resolveCustomModelKey(unsealed, secrets)).credentialError).toBe(
      ACCOUNTS_AWAIT_PERSON,
    );
    expect(reads).toEqual([]);
    yield* atWindow(true);
    const resolved = yield* resolveCustomModelKey(sealed, secrets);
    expect(resolved.apiKey && Redacted.value(resolved.apiKey)).toBe(value);
  }),
);
