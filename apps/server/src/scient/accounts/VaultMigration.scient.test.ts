// oxlint-disable effecttsgo/node-builtin-import -- Test interrupted disk transactions in temporary directories.
import { describe, expect, it } from "@effect/vitest";
import { ServerConfig } from "../../config.ts";
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Option from "effect/Option";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { decryptBlob, encryptBlob, makeAccountVault, helperAccount } from "./AccountVault.ts";
import { memoryStore, noKeychain } from "./Accounts.testkit.ts";
import { keychainFailures, type OpenMacVault } from "./MacVault.ts";
import {
  finishVaultMoveAtStart,
  migrateVault,
  recoverMove,
  movePending,
} from "./VaultMigration.ts";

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
      blobs.set("accounts-state", yield* encryptBlob(fresh, "accounts-state", value));
      yield* Effect.flip(mixed.protection);
      expect(blobs.has("accounts-vault")).toBe(false);
      blobs.set("accounts-state", yield* encryptBlob(old, "accounts-state", value));
      expect(yield* mixed.protection).toBe("file");
      expect(yield* mixed.verify).toBe(true);
      expect(calls).toBe(0);
      expect(helperAccount("/source", check)).not.toBe(helperAccount("/clone", check));
    }),
  );
});

it.effect.each([
  "new",
  "legacy",
  "old-release",
  "decline-reuse",
  "stale-proof",
  "proof-disconnect",
  "read-denied",
  "duplicate-item",
  "created-item",
  "interrupted-file",
  "denied",
  "stale",
  "other-key",
  "readback",
  "disconnect",
  "damaged",
  "stage",
  "ready",
  "commit",
  "publish",
  "retired-key",
  "managed",
])("restores CLI compatibility safely: %s", (scenario) =>
  Effect.gen(function* () {
    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vault-restore-"));
    try {
      const secretsDir = NodePath.join(stateDir, "secrets");
      NodeFS.mkdirSync(secretsDir);
      const path = (name: string) => NodePath.join(secretsDir, name + ".bin");
      const read = (name: string) => NodeFS.readFileSync(path(name));
      const write = (name: string, data: Uint8Array) => NodeFS.writeFileSync(path(name), data);
      const priorRelease = ["old-release", "decline-reuse", "stale-proof"].includes(scenario);
      const legacy = [
        "legacy",
        "other-key",
        "interrupted-file",
        "read-denied",
        "duplicate-item",
        "created-item",
        "proof-disconnect",
      ].includes(scenario);
      const initial = legacy ? old : fresh;
      const check = yield* encryptBlob(initial, "accounts-vault", empty);
      write(
        "accounts-vault",
        legacy
          ? Buffer.from([scenario === "interrupted-file" ? 0 : 1, ...check])
          : Buffer.from([2, ...new Uint8Array(16), ...check]),
      );
      write("accounts-state", yield* encryptBlob(initial, "accounts-state", value));
      write(
        "custom-model-test",
        Buffer.from([255, ...(yield* encryptBlob(initial, "custom-model-test", value))]),
      );
      write("plain", Buffer.from("unrelated"));
      if (scenario === "interrupted-file") write("accounts-master-key", Redacted.value(old));
      if (legacy) yield* migrateVault(stateDir, old, target);
      const proofPath = NodePath.join(secretsDir, ".standard-keychain-check");
      if (scenario === "stale-proof") {
        NodeFS.writeFileSync(proofPath, yield* encryptBlob(old, ".standard-keychain-check", empty));
      }
      const priorProof = legacy ? NodeFS.readFileSync(proofPath) : undefined;
      if (scenario === "damaged") write("accounts-state", Buffer.from([1]));
      const marker = read("accounts-vault");
      const original = read("accounts-state");
      const hash = NodeCrypto.createHash("sha256").update(marker).digest("hex");
      const request = NodePath.join(stateDir, ".move-accounts-request");
      const failure = NodePath.join(stateDir, ".move-accounts-failed");
      const now = yield* Clock.currentTimeMillis;
      const ask = () =>
        NodeFS.writeFileSync(
          request,
          `${now + (scenario === "stale" ? -1 : 120000)} ${hash} standard`,
        );
      ask();
      if (scenario === "managed")
        NodeFS.writeFileSync(NodePath.join(stateDir, "dev-identity.json"), "{}");
      let approvals = 0;
      let reuseRequests = 0;
      const open: OpenMacVault = (account, create, silent, confirm) => {
        expect(account).toBe(helperAccount(stateDir, marker.subarray(1, 17)));
        expect([create, silent, confirm]).toEqual([false, false, true]);
        approvals++;
        if (scenario === "denied") return Effect.fail(keychainFailures.denied);
        return Effect.succeed({
          confirmLegacyReuse: Effect.suspend(() => {
            reuseRequests++;
            return scenario === "decline-reuse"
              ? Effect.fail(keychainFailures.denied)
              : Effect.void;
          }),
          encrypt: (name, data) => encryptBlob(fresh, name, data),
          decrypt: (name, data) =>
            (scenario === "disconnect" && name === "plain") ||
            (scenario === "proof-disconnect" && name === ".standard-keychain-check")
              ? Effect.fail(keychainFailures.denied)
              : decryptBlob(fresh, name, data).pipe(
                  Effect.mapError(() => keychainFailures.invalid),
                ),
        });
      };
      const encoded = (k: typeof old) =>
        Redacted.make(Buffer.from(Redacted.value(k)).toString("base64"));
      let item: Redacted.Redacted<string> | null =
        legacy || priorRelease ? encoded(scenario === "other-key" ? fresh : old) : null;
      if (scenario === "created-item") item = null;
      const adapter = {
        ...noKeychain,
        read: () => {
          if (approvals === 1 && scenario === "read-denied")
            return Effect.fail(keychainFailures.denied);
          if (approvals === 1 && scenario === "duplicate-item") return Effect.succeed(null);
          return Effect.succeed(item && scenario === "readback" ? encoded(old) : item);
        },
        write: (_account: string, key: Redacted.Redacted<string>) =>
          Effect.suspend(() => {
            if (item !== null) return Effect.fail(keychainFailures.duplicate);
            item = key;
            return Effect.void;
          }),
      };
      let stopped = false;
      const start = finishVaultMoveAtStart(
        Effect.succeed(open),
        adapter.read,
        adapter.write,
        (phase) => {
          if (!stopped && scenario === phase) {
            stopped = true;
            throw new Error("synthetic interruption");
          }
        },
      ).pipe(
        Effect.provideService(ServerConfig, {
          stateDir,
          secretsDir,
          mode: "desktop",
          desktopBackgroundRunning: false,
          ...(scenario === "managed" ? { devUrl: new URL("http://localhost/") } : {}),
        } as ServerConfig["Service"]),
      );
      yield* start;
      expect(approvals).toBe(Number(scenario !== "stale" && scenario !== "managed"));
      expect(reuseRequests).toBe(Number(priorRelease));
      expect(stopped).toBe(
        ["created-item", "stage", "ready", "commit", "publish", "retired-key"].includes(scenario),
      );
      expect(movePending(secretsDir)).toBe(false);
      expect(NodeFS.existsSync(path("accounts-master-key"))).toBe(false);
      expect(read("plain").toString()).toBe("unrelated");
      if (
        ![
          "new",
          "legacy",
          "old-release",
          "stale-proof",
          "interrupted-file",
          "commit",
          "publish",
          "retired-key",
        ].includes(scenario)
      ) {
        expect(NodeFS.existsSync(failure)).toBe(true);
        expect(read("accounts-vault")).toEqual(marker);
        expect(read("accounts-state")).toEqual(original);
        if (scenario === "read-denied" || scenario === "duplicate-item") {
          expect(NodeFS.readFileSync(proofPath)).toEqual(priorProof);
          expect(item && Redacted.value(item)).toEqual(Redacted.value(encoded(old)));
        }
        if (!["stage", "ready", "read-denied", "duplicate-item", "created-item"].includes(scenario))
          return;
        // A retry must verify the matching item and not require unverified reuse.
        ask();
        yield* start;
        expect(reuseRequests).toBe(0);
      }
      expect(NodeFS.existsSync(failure)).toBe(false);
      const { store, blobs } = memoryStore();
      blobs.set("accounts-vault", read("accounts-vault"));
      const cli = yield* makeAccountVault(store, stateDir, adapter);
      expect(yield* cli.protection).toBe("keychain");
      expect(yield* cli.verify).toBe(true);
      for (const name of ["accounts-state", "custom-model-test"]) {
        const sealed = name === "custom-model-test";
        const bytes = read(name);
        if (sealed) expect(bytes[0]).toBe(255);
        expect(
          Buffer.from(Redacted.value(yield* cli.decrypt(name, bytes.subarray(sealed ? 1 : 0)))),
        ).toEqual(Redacted.value(value));
      }
    } finally {
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  }),
);

it.effect.each([
  "legacy",
  "file",
  "stale",
  "mismatch",
  "non-desktop",
  "denied",
  "broken-journal",
  "bad-request",
  "wrong-leftover",
])("handles %s at exclusive startup", (scenario) =>
  Effect.gen(function* () {
    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vault-start-"));
    try {
      const secretsDir = NodePath.join(stateDir, "secrets");
      NodeFS.mkdirSync(secretsDir);
      const legacy = scenario === "legacy" || scenario === "wrong-leftover";
      const marker = Buffer.from([
        Number(legacy),
        ...(yield* encryptBlob(old, "accounts-vault", empty)),
      ]);
      const sentinel = NodePath.join(secretsDir, "accounts-vault.bin");
      const journal = NodePath.join(secretsDir, ".accounts-key-move");
      const request = NodePath.join(stateDir, ".move-accounts-request");
      const failure = NodePath.join(stateDir, ".move-accounts-failed");
      if (scenario === "broken-journal") NodeFS.mkdirSync(journal);
      else NodeFS.writeFileSync(sentinel, marker);
      if (!legacy)
        NodeFS.writeFileSync(
          NodePath.join(secretsDir, "accounts-master-key.bin"),
          Redacted.value(old),
        );
      if (scenario === "wrong-leftover")
        NodeFS.writeFileSync(
          NodePath.join(secretsDir, "accounts-master-key.bin"),
          Redacted.value(fresh),
        );
      const expiry = (yield* Clock.currentTimeMillis) + (scenario === "stale" ? -1 : 120000);
      const hash = NodeCrypto.createHash("sha256").update(marker).digest("hex");
      if (scenario === "bad-request") {
        NodeFS.mkdirSync(request);
        NodeFS.writeFileSync(NodePath.join(request, "unrelated"), "preserve");
      } else
        NodeFS.writeFileSync(
          request,
          String(expiry) + " " + (scenario === "mismatch" ? "wrong" : hash),
        );
      let reads = 0,
        opens = 0;
      const start = finishVaultMoveAtStart(
        Effect.sync(() => {
          opens++;
          return scenario === "denied" ? () => Effect.fail(keychainFailures.denied) : target;
        }),
        (account) => {
          reads++;
          expect(account).toBe(NodeCrypto.createHash("sha256").update(stateDir).digest("hex"));
          return Effect.succeed(Redacted.make(Buffer.from(Redacted.value(old)).toString("base64")));
        },
      ).pipe(
        Effect.provideService(ServerConfig, {
          stateDir,
          secretsDir,
          mode: scenario === "non-desktop" ? "web" : "desktop",
          desktopBackgroundRunning: false,
        } as ServerConfig["Service"]),
      );
      yield* start;
      const moved = scenario === "legacy" || scenario === "file";
      expect(reads).toBe(Number(legacy));
      expect(opens).toBe(Number(moved || scenario === "denied" || scenario === "wrong-leftover"));
      if (scenario === "broken-journal") {
        const { store } = memoryStore();
        const vault = yield* makeAccountVault(
          { ...store, directory: secretsDir },
          stateDir,
          noKeychain,
        );
        expect(yield* vault.openWithoutPrompt).toBe(false);
        yield* Effect.flip(vault.protection);
        expect(movePending(secretsDir)).toBe(true);
        return;
      }
      expect(NodeFS.readFileSync(sentinel)[0]).toBe(moved ? 2 : Number(legacy));
      if (scenario === "wrong-leftover")
        expect(NodeFS.readFileSync(NodePath.join(secretsDir, "accounts-master-key.bin"))).toEqual(
          Buffer.from(Redacted.value(fresh)),
        );
      expect(NodeFS.existsSync(request)).toBe(scenario === "non-desktop");
      expect(NodeFS.existsSync(failure)).toBe(
        ["stale", "mismatch", "denied", "bad-request", "wrong-leftover"].includes(scenario),
      );
      yield* start;
      expect(NodeFS.existsSync(failure)).toBe(false);
      expect(reads).toBe(Number(legacy));
      if (scenario === "bad-request") {
        const retired = NodeFS.readdirSync(stateDir).find((name) =>
          name.startsWith(".move-accounts-request.invalid-"),
        );
        expect(NodeFS.readFileSync(NodePath.join(stateDir, retired!, "unrelated"), "utf8")).toBe(
          "preserve",
        );
        NodeFS.writeFileSync(request, String(expiry) + " " + hash, { flag: "wx" });
        yield* start;
        expect(NodeFS.readFileSync(sentinel)[0]).toBe(2);
        expect(opens).toBe(1);
      }
    } finally {
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  }),
);
