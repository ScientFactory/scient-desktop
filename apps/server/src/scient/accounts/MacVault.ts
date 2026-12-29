// oxlint-disable effecttsgo/node-builtin-import -- Resolve the signed native bridge beside Electron.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const keychainFailures = {
  missing: new AccountsError({ reason: "unavailable", message: "The Keychain item is missing." }),
  interaction: new AccountsError({
    reason: "unavailable",
    message: "Keychain needs your approval.",
  }),
  denied: new AccountsError({
    reason: "unavailable",
    message: "Keychain access was cancelled or denied.",
  }),
  duplicate: new AccountsError({
    reason: "unavailable",
    message: "The Keychain item already exists.",
  }),
  invalid: new AccountsError({
    reason: "unavailable",
    message: "The vault record could not be verified.",
  }),
};
export type VaultCipher = {
  readonly confirmLegacyReuse?: Effect.Effect<void, AccountsError>;
  readonly probe?: (check: Uint8Array) => Effect.Effect<void, AccountsError>;
  readonly encrypt: (
    name: string,
    value: Redacted.Redacted<Uint8Array>,
  ) => Effect.Effect<Uint8Array, AccountsError>;
  readonly decrypt: (
    name: string,
    value: Uint8Array,
  ) => Effect.Effect<Redacted.Redacted<Uint8Array>, AccountsError>;
};

export type OpenMacVault = (
  account: string,
  create: boolean,
  silent?: boolean,
  authorizeMigration?: boolean,
) => Effect.Effect<VaultCipher, AccountsError>;

export const sessionLost = new AccountsError({
  reason: "unavailable",
  message: "The Scient Credentials connection ended.",
});
const unavailable = () =>
  new AccountsError({
    reason: "unavailable",
    message: "Scient Credentials could not open the Accounts store.",
  });
// Keep the transport status distinct. Only a lost connection permits a retry.
const failuresByCode = new Map<number, AccountsError>([
  [-1, keychainFailures.invalid],
  [-2, sessionLost],
  [-4, keychainFailures.missing],
  [-5, keychainFailures.interaction],
  [-6, keychainFailures.denied],
  [-7, keychainFailures.duplicate],
]);
export const nativeVaultFailure = (code: number) => failuresByCode.get(code) ?? unavailable();
const isAccountsError = Schema.is(AccountsError);
const requireNative = NodeModule.createRequire(import.meta.url);

function makeMacVault(path: string): OpenMacVault {
  const bind = () => {
    const koffi = requireNative("koffi") as typeof import("koffi");
    return koffi
      .load(path)
      .func(
        "int32_t scient_vault(int32_t op, const char *account, const char *name, const void *input, int32_t count, void *output)",
      );
  };
  let call: ReturnType<typeof bind> | undefined;
  return (account, create, silent = false, authorizeMigration = false) => {
    const request = (op: number, name: string, input: Uint8Array) =>
      Effect.tryPromise({
        try: () =>
          new Promise<Uint8Array>((resolve, reject) => {
            if (name.includes("\0") || input.length > 0x7fffffff - 29) return reject(unavailable());
            const output = Buffer.alloc(input.length + 29);
            call ??= bind();
            call.async(
              op,
              account,
              name,
              Buffer.from(input),
              input.length,
              output,
              (error: unknown, size: number) => {
                if (
                  error ||
                  size !== (op === 2 ? input.length + 29 : op === 3 ? input.length - 29 : 0) ||
                  size < 0
                ) {
                  reject(error ? unavailable() : nativeVaultFailure(size));
                  return;
                }
                resolve(output.subarray(0, size));
              },
            );
          }),
        catch: (reason) => (isAccountsError(reason) ? reason : unavailable()),
      });
    const cipher: VaultCipher = {
      confirmLegacyReuse: request(8, "", new Uint8Array()).pipe(Effect.asVoid),
      probe: (check) => request(5, "", check).pipe(Effect.asVoid),
      encrypt: (name, value) => request(2, name, Redacted.value(value)),
      decrypt: (name, value) => request(3, name, value).pipe(Effect.map(Redacted.make)),
    };
    const open = request(silent ? 4 : create ? 1 : 0, "", new Uint8Array()).pipe(Effect.as(cipher));
    // Owner authorization must name the direction, even if the on-disk request was forged.
    return authorizeMigration
      ? request(create ? 6 : 7, "", new Uint8Array()).pipe(Effect.andThen(open))
      : open;
  };
}

// Only a desktop shipping the bridge uses XPC. Standalone servers, older
// bundles and ad hoc candidates retain their platform adapter.
const bundledBridge = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return undefined;
  // Both sides use NSXPCConnection.setCodeSigningRequirement (macOS 13).
  if (!(Number.parseInt(yield* HostProcess.KernelRelease, 10) >= 22)) return undefined;
  const executable = yield* HostProcess.ExecutablePath;
  const macOS = NodePath.dirname(executable);
  if (
    NodePath.basename(macOS) !== "MacOS" ||
    NodePath.basename(NodePath.dirname(macOS)) !== "Contents"
  )
    return undefined;
  const path = NodePath.resolve(macOS, "../Frameworks/ScientCredentials.dylib");
  return NodeFS.existsSync(path) ? path : undefined;
});

export const bundledMacVault = bundledBridge.pipe(
  Effect.map((path) => (path ? makeMacVault(path) : undefined)),
);

// @napi-rs/keyring 1.x maps denied reads and missing items to the same value.
// Confirm absence without reading data; only SecItemAdd may create the item.
export const checkOrCreateStandardItem = Effect.fn("MacVault.standardItem")(function* (
  account: string,
  value?: Redacted.Redacted<string>,
) {
  const path = yield* bundledBridge;
  if (!path) return yield* unavailable();
  const status = yield* Effect.tryPromise({
    try: () => {
      const { promise, resolve, reject } = Promise.withResolvers<number>();
      const koffi = requireNative("koffi") as typeof import("koffi");
      const call = koffi
        .load(path)
        .func(
          "int32_t scient_standard_item(const char *account, const void *input, int32_t count)",
        );
      const data = value ? Buffer.from(Redacted.value(value)) : null;
      call.async(account, data, data?.length ?? 0, (error: unknown, result: number) => {
        if (error) reject(error);
        else resolve(result);
      });
      return promise;
    },
    catch: unavailable,
  });
  if (status !== 0) return yield* nativeVaultFailure(status);
});
