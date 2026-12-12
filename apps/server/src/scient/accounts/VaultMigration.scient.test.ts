// @effect-diagnostics nodeBuiltinImport:off -- Test interrupted disk transactions in temporary directories.
import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted, Option } from "effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { decryptBlob, encryptBlob, makeAccountVault, helperAccount } from "./AccountVault.ts";
import { memoryStore, noKeychain } from "./Accounts.testkit.ts";
import { keychainFailures, type OpenMacVault } from "./MacVault.ts";
import { migrateVault, recoverMove, movePending } from "./VaultMigration.ts";

const old = Redacted.make(new Uint8Array(32).fill(9));
const fresh = Redacted.make(new Uint8Array(32).fill(11));
const empty = Redacted.make(new Uint8Array());
const value = Redacted.make(Buffer.from("synthetic"));
const target: OpenMacVault = (_account, create, _silent, authorize) => {
  expect([create, authorize]).toEqual([true, true]);
  return Effect.succeed({
    encrypt: (n, v) => encryptBlob(fresh, n, v),
    decrypt: (n, b) => decryptBlob(fresh, n, b),
    probe: (b) => decryptBlob(fresh, "accounts-vault", b).pipe(Effect.asVoid),
  });
};
describe("Keychain migration at exclusive startup", () => {
  it.effect.each([
    "journal",
    "stage",
    "ready",
    "commit",
    "publish",
    "retired-key",
    "none",
    "cancel",
    "corrupt",
    "duplicate",
    "readback",
  ])("recovers after %s", (stop) =>
    Effect.gen(function* () {
      const state = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-vault-"));
      try {
        const dir = NodePath.join(state, "secrets");
        NodeFS.mkdirSync(dir);
        const write = (n: string, b: Uint8Array) =>
          NodeFS.writeFileSync(NodePath.join(dir, n + ".bin"), b);
        const read = (n: string) => NodeFS.readFileSync(NodePath.join(dir, n + ".bin"));
        write(
          "accounts-vault",
          Buffer.concat([Buffer.from([0]), yield* encryptBlob(old, "accounts-vault", empty)]),
        );
        write("accounts-master-key", Redacted.value(old));
        const names = [
          "accounts-state",
          "accounts-activity",
          "accounts-model-escrow-v1-test",
          "secret-request-" + "a".repeat(32),
          "future-record",
        ];
        for (const name of names) {
          const data = yield* encryptBlob(old, name, value);
          write(
            name,
            name.startsWith("secret-request") ? Buffer.concat([Buffer.from([255]), data]) : data,
          );
        }
        write("unrelated", Buffer.from([255, 1, 2, 3]));
        if (stop === "corrupt") write("accounts-state", Buffer.from([1, 2]));
        let reached = false;
        const open: OpenMacVault =
          stop === "cancel"
            ? () => Effect.fail(keychainFailures.denied)
            : stop === "duplicate"
              ? () => Effect.fail(keychainFailures.duplicate)
              : stop === "readback"
                ? (...args) =>
                    target(...args).pipe(
                      Effect.map((cipher) => ({
                        ...cipher,
                        probe: () => Effect.fail(keychainFailures.missing),
                      })),
                    )
                : target;
        const result = yield* Effect.exit(
          migrateVault(state, old, open, (phase) => {
            if (phase === stop) {
              reached = true;
              throw new Error("interrupted");
            }
          }),
        );
        expect(result._tag).toBe(stop === "none" ? "Success" : "Failure");
        if (!["none", "cancel", "corrupt", "duplicate", "readback"].includes(stop))
          expect(reached).toBe(true);
        recoverMove(dir);
        recoverMove(dir);
        expect(movePending(dir)).toBe(false);
        const moved = ["commit", "publish", "retired-key", "none"].includes(stop);
        expect(read("accounts-vault")[0]).toBe(moved ? 2 : 0);
        expect(NodeFS.existsSync(NodePath.join(dir, "accounts-master-key.bin"))).toBe(!moved);
        expect(read("unrelated")).toEqual(Buffer.from([255, 1, 2, 3]));
        for (const name of names) {
          if (stop === "corrupt" && name === "accounts-state") continue;
          const b = read(name).subarray(name.startsWith("secret-request") ? 1 : 0);
          const decrypted = yield* decryptBlob(moved ? fresh : old, name, b);
          expect(Buffer.from(Redacted.value(decrypted))).toEqual(Redacted.value(value));
          expect(
            Option.isNone(yield* decryptBlob(moved ? old : fresh, name, b).pipe(Effect.option)),
          ).toBe(true);
        }
      } finally {
        NodeFS.rmSync(state, { recursive: true, force: true });
      }
    }),
  );
  it.effect("retains legacy access, rejects missing helpers and stray files", () =>
    Effect.gen(function* () {
      const { store, blobs } = memoryStore();
      const check = yield* encryptBlob(old, "accounts-vault", empty);
      blobs.set("accounts-vault", Uint8Array.from([1, ...check]));
      let calls = 0;
      const adapter = {
        ...noKeychain,
        read: () =>
          Effect.succeed(Redacted.make(Buffer.from(Redacted.value(old)).toString("base64"))),
        openNative: () => {
          calls++;
          return Effect.fail(keychainFailures.denied);
        },
      };
      const legacy = yield* makeAccountVault(store, "/fake", adapter);
      expect(yield* legacy.protection).toBe("keychain");
      expect(legacy.usesHelper()).toBe(false);
      blobs.set("accounts-vault", Uint8Array.from([2, ...new Uint8Array(16), ...check]));
      const cli = yield* makeAccountVault(store, "/fake", noKeychain);
      yield* Effect.flip(cli.protection);
      blobs.set("accounts-master-key", Redacted.value(old));
      const mixed = yield* makeAccountVault(store, "/fake", adapter);
      yield* Effect.flip(mixed.protection);
      blobs.delete("accounts-vault");
      yield* Effect.flip(mixed.protection);
      expect(calls).toBe(0);
      expect(helperAccount("/source", check)).not.toBe(helperAccount("/clone", check));
    }),
  );
});
