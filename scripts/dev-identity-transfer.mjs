import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";

// Build only on explicit import. Never load a worktree-cached executable with
// access to the installed app's vault. All contents travel over private pipes.
export function transferInstalledRecords(records, key, account, generation) {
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
      input: JSON.stringify({
        key: key.toString("base64"),
        records,
        account,
        generation: generation?.toString("base64"),
      }),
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

// Compile the owner-confirmed transfer tool from the registered home only.
// Its code identity stays stable for the development Keychain namespace.
export async function developmentTransfer(homeCheckout, request) {
  const { createInterface } = await import("node:readline");
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-dev-transfer-"));
  const bin = NodePath.join(temp, "Scient Development Credentials");
  let child;
  try {
    const folder = NodePath.join(homeCheckout, "native/credentials");
    const identities = NodeChildProcess.execFileSync(
      "/usr/bin/security",
      ["find-identity", "-v", "-p", "codesigning"],
      { encoding: "utf8" },
    );
    const signer = identities.match(/\b([A-F0-9]{40})\s+"Apple Development:/u)?.[1];
    if (!signer) throw new Error("Protected sync needs an Apple Development signing identity.");
    NodeChildProcess.execFileSync("/usr/bin/xcrun", [
      "swiftc",
      "-O",
      "-parse-as-library",
      NodePath.join(folder, "Vault.swift"),
      NodePath.join(folder, "Development.swift"),
      "-o",
      bin,
    ]);
    NodeChildProcess.execFileSync("/usr/bin/codesign", [
      "--sign",
      signer,
      "--options",
      "runtime",
      "--timestamp=none",
      "--identifier",
      "com.scientfactory.scient.dev.transfer",
      bin,
    ]);
    child = NodeChildProcess.spawn(bin, [], {
      cwd: homeCheckout,
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin" },
      timeout: 180000,
    });
    const done = new Promise((resolve) => {
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.on("error", () => child.kill());
    async function exchange(message) {
      child.stdin.write(JSON.stringify(message) + "\n");
      const line = await lines.next();
      if (line.done)
        throw new Error(
          "Development transfer cancelled or unavailable. No accounts were replaced.",
        );
      return JSON.parse(line.value);
    }
    const load = await exchange(request);
    if (request.action === "trust") {
      if (load !== true || !(await done)) throw new Error("Trust was not confirmed.");
      return true;
    }
    const proc = child;
    return {
      load,
      async save(records) {
        const sealed = await exchange({ records });
        if (!(await done)) throw new Error("Could not verify the transferred records.");
        return sealed;
      },
      close() {
        proc.stdin.end();
        if (proc.exitCode === null) proc.kill();
      },
    };
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}
