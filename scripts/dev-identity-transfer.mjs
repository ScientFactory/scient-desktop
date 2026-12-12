import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";

// Build only on explicit import. Never load a worktree-cached executable with
// access to the installed app's vault. All contents travel over private pipes.
export function transferInstalledRecords(records, key, account) {
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-import-"));
  try {
    const bin = NodePath.join(temp, "Scient Development Import");
    const source = NodeURL.fileURLToPath(new URL("../native/credentials/", import.meta.url));
    const build = NodeChildProcess.spawnSync(
      "/usr/bin/xcrun",
      [
        "swiftc",
        "-O",
        "-parse-as-library",
        NodePath.join(source, "Vault.swift"),
        NodePath.join(source, "Import.swift"),
        "-o",
        bin,
      ],
      { stdio: "inherit" },
    );
    if (build.status !== 0)
      throw new Error("Building Scient Development Import requires the macOS developer tools.");
    // Never grant a reusable developer certificate access to the installed vault.
    const sign = NodeChildProcess.spawnSync("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      "--identifier",
      "com.scientfactory.scient.dev.import." + NodeCrypto.randomUUID(),
      "--options",
      "runtime",
      "--timestamp=none",
      bin,
    ]);
    if (sign.status !== 0) throw new Error("Could not sign Scient Development Import.");
    console.log(
      "Approve this import on your Mac. If Keychain asks for Scient Development Import, choose Allow for this import only.",
    );
    const result = NodeChildProcess.spawnSync(bin, [], {
      input: JSON.stringify({ key: key.toString("base64"), records, account }),
      maxBuffer: 128 * 1024 * 1024,
      env: { PATH: "/usr/bin:/bin" },
      timeout: 180_000,
    });
    if (result.status === 2)
      throw new Error(
        "The installed Scient profile does not match this Mac user’s home. Check HOME before importing.",
      );
    if (result.status === 3)
      throw new Error("Scient could not verify the saved records. No accounts were replaced.");
    if (result.status !== 0)
      throw new Error("Scient could not authorize the import. No accounts were replaced.");
    return JSON.parse(result.stdout.toString("utf8"));
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}
