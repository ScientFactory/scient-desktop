// oxlint-disable effecttsgo/node-builtin-import -- Native keyring and authenticated encryption stay at this boundary.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  keychainFailures,
  bundledMacVault,
  checkOrCreateStandardItem,
  sessionLost,
  type OpenMacVault,
  type VaultCipher,
} from "./MacVault.ts";
import { ACCOUNTS_AWAIT_PERSON } from "./awaitPerson.ts";
import { ClientActivityLeases, leasesLayer, someoneAtWindow } from "./clientLeases.ts";

const requireKeyring = NodeModule.createRequire(import.meta.url);
const unavailable = () =>
  new AccountsError({ reason: "unavailable", message: "Scient Accounts store is unavailable." });
// Keep the public Accounts failure generic. Connectors alone distinguish a
// damaged record from a temporary failure by this in-process error identity.
export const invalidVaultRecord = unavailable();
// Version 2 binds a distinct Keychain item to both this profile and a random generation.
export const helperAccount = (directory: string, generation: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(directory).update(generation).digest("hex");
export type KeychainCheck = "verified" | "missing" | "interaction" | "denied" | "failed";
const SENTINEL = "accounts-vault";
export const moveJournal = ".accounts-key-move";
export const movePending = (dir: string) => NodeFS.existsSync(NodePath.join(dir, moveJournal));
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

const nativeKeychain: Omit<AccountKeychain, "unattendedWaitsForPerson"> = {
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

export const standardMacKeychain: Omit<AccountKeychain, "unattendedWaitsForPerson"> = {
  read: (account) =>
    nativeKeychain
      .read(account)
      .pipe(Effect.tap((key) => (key === null ? checkOrCreateStandardItem(account) : Effect.void))),
  write: checkOrCreateStandardItem,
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
    readonly moveToKeychain: Effect.Effect<void, AccountsError>;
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
  type Opened = VaultCipher &
    (
      | { native: true; protection: "keychain" }
      | { native: false; protection: "file" | "keychain"; key: Redacted.Redacted<Uint8Array> }
    );
  let loaded: Opened | undefined;
  // A native session accepts only one create. A retry after a failed probe or
  // marker write must reopen that same, still unpublished generation.
  let unpublished: Uint8Array | undefined;
  // Losing a transport does not change the vault format shown in Settings.
  let helperVault = false;
  const localCipher = (
    key: Redacted.Redacted<Uint8Array>,
    protection: Opened["protection"],
  ): Opened => ({
    native: false,
    key,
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
  // A crash can leave a file key without a check record. Authenticate
  // existing data before restoring that marker, never create a replacement key.
  const checkUnmarkedRecords = Effect.fn("AccountVault.checkUnmarkedRecords")(function* (
    key?: Uint8Array,
  ) {
    const names = store.listNames ? yield* store.listNames.pipe(Effect.mapError(unavailable)) : [];
    for (const name of new Set(["accounts-state", "accounts-activity", ...names])) {
      const direct = /^accounts-(?:state$|activity$|removed$|value-|model-escrow-v1-)/u.test(name);
      const connector = /^connector-[a-f0-9-]{36}$/u.test(name);
      if (!direct && !connector && !/^(?:custom-model-|secret-request-[a-f0-9]{32}$)/u.test(name))
        continue;
      const data = yield* store.get(name).pipe(Effect.mapError(unavailable));
      if (Option.isNone(data) || (!direct && data.value[0] !== (connector ? 1 : 255))) continue;
      if (!key) return yield* unavailable();
      yield* decryptBlob(
        Redacted.make(key),
        name,
        direct || connector ? data.value : data.value.subarray(1),
      );
    }
  });
  const pending = store.directory !== undefined && movePending(store.directory);
  const open = lock.withPermits(1)(
    Effect.gen(function* () {
      if (pending) return yield* unavailable();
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
      let key: Uint8Array;
      let selected: "file" | "keychain";
      if (protection === "file" || (!existing && Option.isSome(file))) {
        if (Option.isNone(file)) return yield* unavailable();
        key = file.value;
        if (!existing) yield* checkUnmarkedRecords(key);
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
        // Existing markers always win, including on first launch after an update.
        if (keychain.openNative && existing && sentinel.value[0] === 2) {
          const cipher = yield* keychain.openNative(
            helperAccount(stateDirectory, sentinel.value.subarray(1, 17)),
            false,
          );
          yield* cipher.decrypt(SENTINEL, sentinel.value.subarray(17));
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
          yield* checkUnmarkedRecords(key);
          selected = "keychain";
        } else {
          // A signed Mac must not silently create a file key after a refused
          // Keychain read or write. Existing file vaults are still readable above.
          if (keychain.openNative && read._tag === "Failure") return yield* unavailable();
          yield* checkUnmarkedRecords();
          if (keychain.openNative && !info.developmentIdentity) {
            // Publish the generation only after an independent Keychain read authenticates
            // it. A rejected creation or failed probe must not select another adapter.
            const generation = unpublished ?? NodeCrypto.randomBytes(16);
            const cipher = yield* keychain.openNative(
              helperAccount(stateDirectory, generation),
              unpublished === undefined,
            );
            unpublished = generation;
            const check = yield* cipher.encrypt(SENTINEL, Redacted.make(new Uint8Array()));
            if (!cipher.probe || check.length !== 29) return yield* unavailable();
            yield* cipher.probe(check);
            yield* store
              .create(SENTINEL, Uint8Array.from([2, ...generation, ...check]))
              .pipe(Effect.mapError(unavailable));
            unpublished = undefined;
            helperVault = true;
            loaded = { ...cipher, native: true, protection: "keychain" };
            return loaded;
          }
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
            if (keychain.openNative) return yield* unavailable();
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
      // Until the file key is retired, a standard move can still be resumed.
      loaded = localCipher(hidden, Option.isSome(file) ? "file" : selected);
      return loaded;
    }),
  );
  // A standard move keeps the same key and never blocks an already open session.
  const load = Effect.suspend(() => (loaded ? Effect.succeed(loaded) : open));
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
    pending
      ? Effect.succeed(false)
      : loaded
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
                const leftover =
                  protection === "keychain" &&
                  Option.isSome(yield* store.get(KEY_FILE).pipe(Effect.mapError(unavailable)));
                loaded = localCipher(hidden, leftover ? "file" : protection);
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
  const moveToKeychain = Effect.gen(function* () {
    // Standard Keychain items can't be shared by development identity sync.
    // The signed helper upgrade has its own explicit transfer protocol.
    if (info.developmentIdentity) return yield* unavailable();
    yield* load;
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (!loaded || loaded.protection === "keychain") return;
        if (keychain.unattendedWaitsForPerson && !(yield* personCanAnswer))
          return yield* new AccountsError({
            reason: "unavailable",
            message: ACCOUNTS_AWAIT_PERSON,
          });
        const sentinel = yield* store.get(SENTINEL).pipe(Effect.mapError(unavailable));
        if (Option.isNone(sentinel) || (sentinel.value[0] !== 0 && sentinel.value[0] !== 1))
          return yield* unavailable();
        const key = loaded.key;
        yield* decryptBlob(key, SENTINEL, sentinel.value.subarray(1));
        const encoded = Buffer.from(Redacted.value(key)).toString("base64");
        const file = yield* store.get(KEY_FILE).pipe(Effect.mapError(unavailable));
        if (Option.isSome(file) && !Buffer.from(file.value).equals(Redacted.value(key)))
          return yield* unavailable();
        const existing = yield* keychain.read(account);
        if (existing === null) {
          if (Option.isNone(file)) return yield* unavailable();
          yield* keychain.write(account, Redacted.make(encoded));
        } else if (Redacted.value(existing) !== encoded) {
          return yield* new AccountsError({
            reason: "conflict",
            message:
              "A different Accounts key already exists in the keychain. No key was replaced.",
          });
        }
        const verified = yield* keychain.read(account);
        if (!verified || Redacted.value(verified) !== encoded) return yield* unavailable();
        const next = Uint8Array.from(sentinel.value);
        next[0] = 1;
        // The old file stays until the verified keychain entry is authoritative on restart.
        yield* store.set(SENTINEL, next).pipe(Effect.mapError(unavailable));
        const saved = yield* store.get(SENTINEL).pipe(Effect.mapError(unavailable));
        if (Option.isNone(saved) || !Buffer.from(saved.value).equals(next))
          return yield* unavailable();
        if (Option.isSome(file)) yield* store.remove(KEY_FILE).pipe(Effect.mapError(unavailable));
        loaded = localCipher(key, "keychain");
      }),
    );
  });
  return AccountVault.of({
    moveToKeychain,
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
      // A standard move publishes marker 1 before retiring the file key. Until
      // cleanup finishes we still display "file", but both formats use the same cipher.
      const marker = sentinel.value[0];
      if (loaded.native ? marker !== 2 : marker !== 0 && marker !== 1) return false;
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
      // Only a failed record check inside an authenticated session indicates bad data.
      // Opening, reconnecting and checking the vault key can fail independently.
      return yield* useSession((session) =>
        session
          .decrypt(name, blob)
          .pipe(
            Effect.mapError((error) =>
              session.native && error !== keychainFailures.invalid ? error : invalidVaultRecord,
            ),
          ),
      );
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
      openNative ? { ...standardMacKeychain, openNative } : nativeKeychain,
    );
  }),
);
