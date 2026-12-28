import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "vite-plus/test";

// Interop proof uses ephemeral test data. No macOS account, signed installation
// or interactive Keychain authorization is necessary.
it.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "opens a Node vault record in Swift, seals it for Node and rejects a renamed record",
  () => {
    const root = NodeURL.fileURLToPath(new URL("../native/credentials/", import.meta.url));
    const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-native-"));
    try {
      const source = NodePath.join(scratch, "main.swift");
      const run = NodePath.join(scratch, "test-vault");
      NodeFS.writeFileSync(
        source,
        `
import Foundation
import CryptoKit
let input = FileHandle.standardInput.readDataToEndOfFile()
let key = SymmetricKey(data: input.prefix(32))
let blob = Data(input.dropFirst(32))
guard (try? Vault.transform(blob, named:"wrong", with:key, encrypt:false)) == nil else {exit(1)}
let plain = try Vault.transform(blob, named:"test", with:key, encrypt:false)
let result = try Vault.transform(plain, named:"test", with:key, encrypt:true)
FileHandle.standardOutput.write(result)
`,
      );
      NodeChildProcess.execFileSync("/usr/bin/xcrun", [
        "swiftc",
        NodePath.join(root, "Vault.swift"),
        source,
        "-o",
        run,
      ]);
      const key = NodeCrypto.randomBytes(32);
      for (const input of [Buffer.alloc(0), NodeCrypto.randomBytes(65536)]) {
        const nonce = NodeCrypto.randomBytes(12);
        const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
        cipher.setAAD(Buffer.from("test"));
        const data = Buffer.concat([cipher.update(input), cipher.final()]);
        const output = NodeChildProcess.execFileSync(run, [], {
          input: Buffer.concat([key, Buffer.from([1]), nonce, cipher.getAuthTag(), data]),
        });
        assert.equal(output[0], 1);
        const open = NodeCrypto.createDecipheriv("aes-256-gcm", key, output.subarray(1, 13));
        open.setAAD(Buffer.from("test"));
        open.setAuthTag(output.subarray(13, 29));
        assert.ok(Buffer.concat([open.update(output.subarray(29)), open.final()]).equals(input));
      }
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

it.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "rejects malformed input and a different installed profile before asking the owner",
  () => {
    const root = NodeURL.fileURLToPath(new URL("../native/credentials/", import.meta.url));
    const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-import-test-"));
    try {
      const bin = NodePath.join(scratch, "test-import");
      NodeChildProcess.execFileSync("/usr/bin/xcrun", [
        "swiftc",
        "-parse-as-library",
        NodePath.join(root, "Vault.swift"),
        NodePath.join(root, "Import.swift"),
        "-o",
        bin,
      ]);
      const run = (input) => NodeChildProcess.spawnSync(bin, [], { input, timeout: 5000 }).status;
      assert.equal(run("{}"), 3);
      assert.equal(
        run(
          JSON.stringify({
            account: "not-an-account",
            key: Buffer.alloc(32).toString("base64"),
            records: { "accounts-vault": "" },
          }),
        ),
        2,
      );
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

it.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "compiles the development transfer and rejects an incomplete request before authentication",
  () => {
    const root = NodeURL.fileURLToPath(new URL("../native/credentials/", import.meta.url));
    const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-transfer-test-"));
    try {
      const bin = NodePath.join(scratch, "transfer");
      NodeChildProcess.execFileSync("/usr/bin/xcrun", [
        "swiftc",
        "-parse-as-library",
        NodePath.join(root, "Vault.swift"),
        NodePath.join(root, "Development.swift"),
        "-o",
        bin,
      ]);
      const result = NodeChildProcess.spawnSync(bin, [], { input: "{}\n", timeout: 5000 });
      assert.equal(result.status, 1);
      assert.equal(result.stdout.length, 0);
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

it.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "reads a fresh key silently, preserves the open session and keeps migration approval separate",
  () => {
    const root = NodeURL.fileURLToPath(new URL("../native/credentials/", import.meta.url));
    const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-session-test-"));
    try {
      const bin = NodePath.join(scratch, "test-session");
      const source = NodePath.join(scratch, "main.swift");
      NodeFS.writeFileSync(
        source,
        `
import Foundation
import CryptoKit
import Security
let key = SymmetricKey(size: .bits256)
let check = try Vault.transform(Data(), named: "accounts-vault", with: key, encrypt: true)
enum Identity { static let service = "synthetic" }
let account = String(repeating: "a", count: 64)
var status: OSStatus = errSecSuccess
for result in [errSecSuccess, errSecAuthFailed, errSecUserCanceled, errSecInteractionNotAllowed, errSecItemNotFound] {
    precondition(standardItem(account, nil, lookup: { query in
        let fields = query as NSDictionary
        precondition(fields[kSecReturnData] == nil && fields[kSecValueData] == nil)
        precondition(fields[kSecAttrService] as? String == "Scient Accounts")
        return result
    }, insert: { _ in fatalError() }) == (result == errSecItemNotFound ? 0 : -3))
}
for (result, expected) in [(errSecSuccess, 0), (errSecDuplicateItem, -7), (errSecAuthFailed, -3)] {
    let value = Data(repeating: 4, count: 32).base64EncodedData()
    precondition(standardItem(account, value, lookup: { _ in fatalError() }, insert: { query in
        precondition((query as NSDictionary)[kSecValueData] as? Data == value)
        return result
    }) == Int32(expected))
}
var reads = 0
var decisions = 0
let testSession = Session(keyForAccount: { id, create, silent in
    precondition(id == account && !create && silent == (reads > 0))
    reads += 1
    try VaultFailure.check(status)
    return key
}, confirmMove: { approval, reply in
    decisions += 1
    precondition(approval == (decisions <= 2 ? .upgrade : decisions <= 4 ? .restore : .reuse))
    reply(decisions.isMultiple(of: 2))
})
func call(_ op: Int32, _ bytes: Data, _ expected: Int32, id: String = account) {
    let done = DispatchSemaphore(value: 0)
    testSession.perform(op, account: id, name: "accounts-vault", data: bytes) { data, code in
        precondition(code == expected && (code == 0 ? data == Data() : data == nil))
        done.signal()
    }
    precondition(done.wait(timeout: .now() + 3) == .success)
}
call(6, Data(), -6)
call(6, Data(), 0)
call(7, Data(), -6)
call(7, Data(), 0)
call(8, Data(), -6)
call(8, Data(), 0)
precondition(reads == 0)
call(0, Data(), 0)
call(3, check, -3, id: "malformed")
call(3, check, -3, id: String(repeating: "b", count: 64))
call(3, Data(), -1)
call(5, check, 0)
for (error, expected) in [(errSecInteractionNotAllowed, -5), (errSecItemNotFound, -4), (errSecUserCanceled, -6), (errSecDuplicateItem, -7)] {
    status = error
    call(5, check, Int32(expected))
    call(3, check, 0)
}
status = errSecSuccess
call(5, Data(), -1)
precondition(reads == 7 && decisions == 6)
`,
      );
      NodeChildProcess.execFileSync("/usr/bin/xcrun", [
        "swiftc",
        "-swift-version",
        "5",
        ...["Vault", "Protocol", "Session", "Client"].map((n) => NodePath.join(root, n + ".swift")),
        source,
        "-o",
        bin,
      ]);
      NodeChildProcess.execFileSync(bin, [], { timeout: 10000 });
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
  },
);
