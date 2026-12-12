// @effect-diagnostics nodeBuiltinImport:off -- Native keyring and authenticated encryption stay at this boundary.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import { AccountsError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Context, Duration, Effect, Layer, Option, Queue, Redacted, Semaphore } from "effect";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  keychainFailures,
  bundledMacVault,
  sessionLost,
  type OpenMacVault,
  type VaultCipher,
} from "./MacVault.ts";
import { ACCOUNTS_AWAIT_PERSON } from "./awaitPerson.ts";
import { ClientActivityLeases, leasesLayer, someoneAtWindow } from "./clientLeases.ts";

const requireKeyring = NodeModule.createRequire(import.meta.url);
const unavailable = () =>
  new AccountsError({ reason: "unavailable", message: "Scient Accounts store is unavailable." });
// Version 2 binds a distinct Keychain item to both this profile and a random generation.
export const helperAccount = (directory: string, generation: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(directory).update(generation).digest("hex");
export type KeychainCheck = "verified" | "missing" | "interaction" | "denied" | "failed";
const SENTINEL = "accounts-vault";
const KEY_FILE = "accounts-master-key";
/** How often a refused open looks for someone at a window: it opens within this of their lease. */
const PERSON_LOOK_GAP = Duration.seconds(1);

export interface AccountKeychain {
  readonly openNative?: OpenMacVault;
  readonly read: (
    account: string,
  ) => Effect.Effect<Redacted.Redacted<string> | null, AccountsError>;
  readonly write: (
    account: string,
    key: Redacted.Redacted<string>,
  ) => Effect.Effect<void, AccountsError>;
  /**
   * While Scient may run with no window (macOS, Linux): the keychain is read only when someone can
   * answer its dialog, and unattended work opens nothing (`openWithoutPrompt`).
   */
  readonly unattendedWaitsForPerson: boolean;
}

/**
 * Credential Manager never asks. A macOS keychain item whose access list no longer trusts this
 * executable asks, and a Secret Service collection can ask to be unlocked: while the desktop may
 * run with no window, those open only with one. Otherwise unattended work reads as any use does.
 */
export const makeAccountKeychain = Effect.fn("AccountKeychain.make")(function* (
  keychain: Omit<AccountKeychain, "unattendedWaitsForPerson">,
) {
  const backgroundRunning = (yield* ServerConfig).desktopBackgroundRunning === true;
  return {
    ...keychain,

    unattendedWaitsForPerson: backgroundRunning && (yield* HostProcess.Platform) !== "win32",
  } satisfies AccountKeychain;
});

const KEYCHAIN_SERVICE = "Scient Accounts";

export const nativeKeychain: Omit<AccountKeychain, "unattendedWaitsForPerson"> = {
  read: Effect.fn("AccountKeychain.read")((account) =>
    Effect.tryPromise({
      try: async () => {
        const { AsyncEntry } = requireKeyring(
          "@napi-rs/keyring",
        ) as typeof import("@napi-rs/keyring");
        const key = await new AsyncEntry(KEYCHAIN_SERVICE, account).getPassword();
        return key == null ? null : Redacted.make(key);
      },
      catch: unavailable,
    }),
  ),
  write: Effect.fn("AccountKeychain.write")((account, key) =>
    Effect.tryPromise({
      try: async () => {
        const { AsyncEntry } = requireKeyring(
          "@napi-rs/keyring",
        ) as typeof import("@napi-rs/keyring");
        await new AsyncEntry(KEYCHAIN_SERVICE, account).setPassword(Redacted.value(key));
      },
      catch: unavailable,
    }),
  ),
};

export const encryptBlob = (
  key: Redacted.Redacted<Uint8Array>,
  name: string,
  value: Redacted.Redacted<Uint8Array>,
) =>
  Effect.try({
    try: () => {
      const nonce = NodeCrypto.randomBytes(12);
      const cipher = NodeCrypto.createCipheriv("aes-256-gcm", Redacted.value(key), nonce);
      cipher.setAAD(Buffer.from(name));
      const ciphertext = Buffer.concat([cipher.update(Redacted.value(value)), cipher.final()]);
      return Uint8Array.from(
        Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), ciphertext]),
      );
    },
    catch: unavailable,
  });

export const decryptBlob = (key: Redacted.Redacted<Uint8Array>, name: string, blob: Uint8Array) =>
  Effect.try({
    try: () => {
      if (blob[0] !== 1 || blob.length < 29) throw unavailable();
      const decipher = NodeCrypto.createDecipheriv(
        "aes-256-gcm",
        Redacted.value(key),
        blob.subarray(1, 13),
      );
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(blob.subarray(13, 29));
      return Redacted.make(
        Uint8Array.from(Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()])),
      );
    },
    catch: unavailable,
  });

export class AccountVault extends Context.Service<
  AccountVault,
  {
    readonly protection: Effect.Effect<"keychain" | "file", AccountsError>;
    readonly credentialsHelper: boolean;
    readonly usesHelper: () => boolean;
    readonly probe?: Effect.Effect<KeychainCheck | undefined>;
    readonly developmentIdentity?: boolean;
    readonly moveFailed?: boolean;
    readonly verify: Effect.Effect<boolean>;
    /** Opens a vault set up before for unattended work; false when that needs the person. */
    readonly openWithoutPrompt: Effect.Effect<boolean, AccountsError>;
    /**
     * While Scient may run with no window: the store opens only with a client in the foreground,
     * and `openWithoutPrompt` declines a keychain one.
     */
    readonly unattendedWaitsForPerson: boolean;
    /**
     * Waits for an open refused for want of a person, then for someone at a window: the moment to
     * open the store. One wait per refusal: after it, the next waits for the next refusal.
     */
    readonly personArrived: Effect.Effect<void>;
    readonly encrypt: (
      name: string,
      value: Redacted.Redacted<Uint8Array>,
    ) => Effect.Effect<Uint8Array, AccountsError>;
    readonly decrypt: (
      name: string,
      blob: Uint8Array,
    ) => Effect.Effect<Redacted.Redacted<Uint8Array>, AccountsError>;
  }
>()("t3/scient/accounts/AccountVault") {}

export const makeAccountVault = Effect.fn("AccountVault.make")(function* (
  store: ServerSecretStore["Service"],
  stateDirectory: string,
  keychain: AccountKeychain,
  info: { developmentIdentity?: boolean; moveFailed?: boolean } = {},
) {
  const account = NodeCrypto.createHash("sha256").update(stateDirectory).digest("hex");
  const lock = yield* Semaphore.make(1);
  type Opened = VaultCipher & { native?: boolean; protection: "keychain" | "file" };
  let loaded: Opened | undefined;
  // Losing a transport does not change the vault format shown in Settings.
  let helperVault = false;
  const localCipher = (
    key: Redacted.Redacted<Uint8Array>,
    protection: Opened["protection"],
  ): Opened => ({
    protection,
    encrypt: (name, value) => encryptBlob(key, name, value),
    decrypt: (name, value) => decryptBlob(key, name, value),
  });
  // The clients' leases and the host's lock state as they are when the keychain would be read:
  // shared with the background policy, which is built after this vault.
  const leases = yield* Effect.serviceOption(ClientActivityLeases);
  /** Someone can answer a keychain dialog here now (`someoneAtWindow`), nothing else. */
  const personCanAnswer = Option.isSome(leases)
    ? someoneAtWindow(leases.value)
    : Effect.succeed(false);
  /** An open refused for want of a person, until someone arrives to answer it. */
  const refused = yield* Queue.sliding<void>(1);
  const personArrived = Option.isNone(leases)
    ? Effect.never
    : Queue.take(refused).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            while (!(yield* personCanAnswer)) yield* Effect.sleep(PERSON_LOOK_GAP);
            // Every refusal made while this one waited joins it: one try for the person's return.
            yield* Queue.clear(refused);
          }),
        ),
      );
  const load = lock.withPermits(1)(
    Effect.gen(function* () {
      if (loaded) return loaded;
      const sentinel = yield* store.get(SENTINEL).pipe(Effect.mapError(unavailable));
      const file = yield* store.get(KEY_FILE).pipe(Effect.mapError(unavailable));
      const existing = Option.isSome(sentinel);
      const protection = existing
        ? sentinel.value[0] === 0
          ? "file"
          : sentinel.value[0] === 1 || (sentinel.value[0] === 2 && sentinel.value.length === 46)
            ? "keychain"
            : undefined
        : undefined;
      if (existing && protection === undefined) return yield* unavailable();
      if (existing && sentinel.value[0] === 2 && (!keychain.openNative || Option.isSome(file)))
        return yield* unavailable();
      if (!existing && keychain.openNative && Option.isSome(file)) return yield* unavailable();
      let key: Uint8Array;
      let selected: "file" | "keychain";
      if (protection === "file" || (!existing && Option.isSome(file))) {
        if (Option.isNone(file)) return yield* unavailable();
        key = file.value;
        selected = "file";
      } else {
        // The one place the keychain is read to open the store: while nobody can answer a dialog,
        // it stays closed, and work waiting for it goes on once the person opens it (`changes`).
        if (keychain.unattendedWaitsForPerson && !(yield* personCanAnswer)) {
          yield* Queue.offer(refused, undefined);
          return yield* new AccountsError({
            reason: "unavailable",
            message: ACCOUNTS_AWAIT_PERSON,
          });
        }
        if (keychain.openNative && (!existing || sentinel.value[0] === 2)) {
          if (!existing) {
            // A lost check record must not strand already-encrypted account data.
            const names = store.listNames
              ? yield* store.listNames.pipe(Effect.mapError(unavailable))
              : [];
            for (const name of names) {
              if (/^(?:accounts-value-|accounts-model-escrow-v1-)/u.test(name))
                return yield* unavailable();
              if (
                /^(?:custom-model-|secret-request-[a-f0-9]{32}$|connector-[a-f0-9-]{36}$)/u.test(
                  name,
                )
              ) {
                const data = yield* store.get(name).pipe(Effect.mapError(unavailable));
                if (
                  Option.isSome(data) &&
                  data.value[0] === (name.startsWith("connector-") ? 1 : 255)
                )
                  return yield* unavailable();
              }
            }
            for (const name of ["accounts-state", "accounts-activity"]) {
              if (Option.isSome(yield* store.get(name).pipe(Effect.mapError(unavailable))))
                return yield* unavailable();
            }
          }
          const generation = existing ? sentinel.value.subarray(1, 17) : NodeCrypto.randomBytes(16);
          const cipher = yield* keychain.openNative(
            helperAccount(stateDirectory, generation),
            !existing,
          );
          if (existing) {
            yield* cipher.decrypt(SENTINEL, sentinel.value.subarray(17));
          } else {
            const check = yield* cipher.encrypt(SENTINEL, Redacted.make(new Uint8Array()));
            if (cipher.probe) yield* cipher.probe(check);
            yield* store
              .create(SENTINEL, Uint8Array.from([2, ...generation, ...check]))
              .pipe(Effect.mapError(unavailable));
          }
          helperVault = true;
          loaded = { ...cipher, native: true, protection: "keychain" };
          return loaded;
        }
        const read = yield* keychain.read(account).pipe(Effect.result);
        if (protection === "keychain") {
          if (read._tag === "Failure" || read.success === null) return yield* unavailable();
          key = Buffer.from(Redacted.value(read.success), "base64");
          selected = "keychain";
        } else if (read._tag === "Success" && read.success !== null) {
          key = Buffer.from(Redacted.value(read.success), "base64");
          selected = "keychain";
        } else {
          // Existing encrypted records must never be replaced with a fresh empty vault.
          const state = yield* store.get("accounts-state").pipe(Effect.mapError(unavailable));
          const activity = yield* store.get("accounts-activity").pipe(Effect.mapError(unavailable));
          if (Option.isSome(state) || Option.isSome(activity)) return yield* unavailable();
          key = NodeCrypto.randomBytes(32);
          const written =
            read._tag === "Success"
              ? yield* keychain
                  .write(account, Redacted.make(Buffer.from(key).toString("base64")))
                  .pipe(Effect.result)
              : undefined;
          if (written?._tag === "Success") {
            selected = "keychain";
          } else {
            key = yield* store.getOrCreateRandom(KEY_FILE, 32).pipe(Effect.mapError(unavailable));
            selected = "file";
          }
        }
      }
      if (key.length !== 32) return yield* unavailable();
      const hidden = Redacted.make(key);
      if (existing) {
        yield* decryptBlob(hidden, SENTINEL, sentinel.value.subarray(1));
      } else {
        const check = yield* encryptBlob(hidden, SENTINEL, Redacted.make(new Uint8Array()));
        yield* store
          .create(SENTINEL, Uint8Array.from([selected === "file" ? 0 : 1, ...check]))
          .pipe(Effect.mapError(unavailable));
      }
      loaded = localCipher(hidden, selected);
      return loaded;
    }),
  );
  // This can reopen only an existing store, without UI. Always authenticate
  // its sentinel before using the key, including after launchd retires XPC.
  const resumeNative = Effect.fn("AccountVault.resumeNative")(function* (sentinel: Uint8Array) {
    if (!keychain.openNative || sentinel[0] !== 2 || sentinel.length !== 46) return false;
    if (Option.isSome(yield* store.get(KEY_FILE).pipe(Effect.mapError(unavailable)))) return false;
    const resumed = yield* keychain
      .openNative(helperAccount(stateDirectory, sentinel.subarray(1, 17)), false, true)
      .pipe(Effect.option);
    if (Option.isNone(resumed)) return false;
    yield* resumed.value.decrypt(SENTINEL, sentinel.subarray(17));
    helperVault = true;
    loaded = { ...resumed.value, native: true, protection: "keychain" };
    return true;
  });
  // Unattended work opens only a vault set up before; a keychain-protected one only when the
  // keychain allows unattended reads, else nothing is read or written and the next foreground use
  // opens it. It never waits behind another open either.
  const openWithoutPrompt = Effect.suspend(() =>
    loaded
      ? Effect.succeed(true)
      : lock
          .withPermitsIfAvailable(1)(
            Effect.gen(function* () {
              if (loaded) return true;
              const sentinel = yield* store.get(SENTINEL).pipe(Effect.mapError(unavailable));
              if (Option.isNone(sentinel)) return false;
              let key: Uint8Array;
              let protection: "keychain" | "file";
              if (sentinel.value[0] === 0) {
                const file = yield* store.get(KEY_FILE).pipe(Effect.mapError(unavailable));
                if (Option.isNone(file)) return yield* unavailable();
                key = file.value;
                protection = "file";
              } else if (sentinel.value[0] === 2) {
                return yield* resumeNative(sentinel.value);
              } else if (sentinel.value[0] === 1) {
                if (keychain.unattendedWaitsForPerson) return false;
                const read = yield* keychain.read(account);
                if (read === null) return yield* unavailable();
                key = Buffer.from(Redacted.value(read), "base64");
                protection = "keychain";
              } else {
                return yield* unavailable();
              }
              if (key.length !== 32) return yield* unavailable();
              const hidden = Redacted.make(key);
              yield* decryptBlob(hidden, SENTINEL, sentinel.value.subarray(1));
              loaded = localCipher(hidden, protection);
              return true;
            }),
          )
          .pipe(Effect.map(Option.getOrElse(() => false))),
  );
  // A corrupt record is not a disconnect. Retry only a lost transport,
  // once, under an authenticated session, without opening a dialog.
  const useSession = Effect.fn("AccountVault.useSession")(function* <A>(
    operation: (session: Opened) => Effect.Effect<A, AccountsError>,
  ) {
    const session = yield* load;
    const result = yield* operation(session).pipe(Effect.result);
    if (result._tag === "Success") return result.success;
    if (result.failure !== sessionLost || !keychain.openNative || !session.native)
      return yield* result.failure;
    const next = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (loaded !== session) return loaded;
        loaded = undefined;
        const sentinel = yield* store.get(SENTINEL).pipe(Effect.mapError(unavailable));
        if (Option.isSome(sentinel)) yield* resumeNative(sentinel.value);
        return loaded;
      }),
    );
    if (!next) return yield* sessionLost;
    return yield* operation(next).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error === sessionLost && loaded === next) loaded = undefined;
        }),
      ),
    );
  });
  return AccountVault.of({
    protection: load.pipe(Effect.map((value) => value.protection)),
    ...info,
    credentialsHelper: keychain.openNative !== undefined,
    usesHelper: () => helperVault,
    probe: Effect.gen(function* () {
      const current = loaded;
      if (!current?.native || !current.probe) return undefined;
      const check = yield* store.get(SENTINEL).pipe(Effect.option);
      if (Option.isNone(check) || Option.isNone(check.value) || check.value.value[0] !== 2)
        return "failed" as const;
      const r = yield* current.probe(check.value.value.subarray(17)).pipe(Effect.result);
      if (r._tag === "Success") return "verified" as const;
      if (r.failure === keychainFailures.missing) return "missing" as const;
      if (r.failure === keychainFailures.interaction) return "interaction" as const;
      if (r.failure === keychainFailures.denied) return "denied" as const;
      return "failed" as const;
    }),
    // Check only the existing sentinel. Never create a vault or look up a user's password for a test.
    verify: Effect.gen(function* () {
      const sentinel = yield* store.get(SENTINEL);
      if (!loaded || Option.isNone(sentinel)) return false;
      if (sentinel.value[0] !== (loaded.native ? 2 : loaded.protection === "file" ? 0 : 1))
        return false;
      yield* useSession((session) =>
        session.decrypt(SENTINEL, sentinel.value.subarray(session.native ? 17 : 1)),
      );
      return true;
    }).pipe(Effect.orElseSucceed(() => false)),
    openWithoutPrompt,
    unattendedWaitsForPerson: keychain.unattendedWaitsForPerson,
    personArrived,
    encrypt: Effect.fn("AccountVault.encrypt")(function* (name, value) {
      return yield* useSession((session) => session.encrypt(name, value));
    }),
    decrypt: Effect.fn("AccountVault.decrypt")(function* (name, blob) {
      return yield* useSession((session) => session.decrypt(name, blob));
    }),
  });
});

/** The vault over `keychain`, reading the clients' shared leases (`ClientActivityLeases`). */
export const layerWith = (keychain: Effect.Effect<AccountKeychain, never, ServerConfig>) =>
  Layer.effect(
    AccountVault,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const state = config.stateDir;
      return yield* makeAccountVault(yield* ServerSecretStore, state, yield* keychain, {
        developmentIdentity:
          config.devUrl !== undefined &&
          (NodeFS.existsSync(NodePath.join(state, "dev-identity.json")) ||
            NodeFS.existsSync(NodePath.join(state, "..", "dev-identity-home.json"))),
        moveFailed: NodeFS.existsSync(NodePath.join(state, ".move-accounts-failed")),
      });
    }),
  ).pipe(Layer.provide(leasesLayer));

export const layer = layerWith(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    // The CLI shim runs the same Electron binary without a parent app.
    const openNative =
      config.mode === "desktop" && config.desktopBackgroundRunning !== undefined
        ? yield* bundledMacVault
        : undefined;
    return yield* makeAccountKeychain(
      openNative ? { ...nativeKeychain, openNative } : nativeKeychain,
    );
  }),
);
