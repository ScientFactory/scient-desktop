// @effect-diagnostics nodeBuiltinImport:off -- Resolve the signed native bridge beside Electron.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { AccountsError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Effect, Redacted } from "effect";

export type VaultCipher = {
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
  return (account, create, silent = false) => {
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
                  reject(size === -2 ? sessionLost : unavailable());
                  return;
                }
                resolve(output.subarray(0, size));
              },
            );
          }),
        catch: (reason) => (reason === sessionLost ? sessionLost : unavailable()),
      });
    const cipher: VaultCipher = {
      encrypt: (name, value) => request(2, name, Redacted.value(value)),
      decrypt: (name, value) => request(3, name, value).pipe(Effect.map(Redacted.make)),
    };
    return request(silent ? 4 : create ? 1 : 0, "", new Uint8Array()).pipe(Effect.as(cipher));
  };
}

// Only a desktop shipping the bridge uses XPC. Standalone servers, older
// bundles and ad hoc candidates retain their platform adapter.
export const bundledMacVault = Effect.gen(function* () {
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
  return NodeFS.existsSync(path) ? makeMacVault(path) : undefined;
});
