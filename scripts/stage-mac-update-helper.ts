// oxlint-disable effecttsgo/node-builtin-import -- Host Swift compiler staging for macOS update helper (arm64, x64, universal).
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";

const root = NodePath.resolve(import.meta.dirname, "..");

function parseArgs(argv: ReadonlyArray<string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const arg of argv) {
    const sep = arg.indexOf("=");
    if (sep < 0) throw new Error(`Expected --name=value argument: ${arg}`);
    const key = arg.slice(0, sep);
    if (!["--arch", "--destination"].includes(key)) {
      throw new Error(`Unknown staging argument: ${key}`);
    }
    result.set(key, arg.slice(sep + 1));
  }
  return result;
}

function sha256Hex(buffer: Buffer): string {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

function compileSlice(sourcePath: string, targetTriple: string, outputPath: string): void {
  NodeChildProcess.execFileSync(
    "swiftc",
    [
      "-O",
      "-target",
      targetTriple,
      "-framework",
      "AppKit",
      "-framework",
      "Security",
      "-framework",
      "Foundation",
      sourcePath,
      "-o",
      outputPath,
    ],
    { stdio: "inherit" },
  );
}

export async function stageMacUpdateHelper(options: {
  readonly arch: "arm64" | "x64" | "universal";
  readonly destination: string;
}): Promise<{ readonly executable: string; readonly sha256: string }> {
  const sourcePath = NodePath.join(root, "native/mac-update-helper/main.swift");
  await NodeFSP.mkdir(options.destination, { recursive: true });
  const executable = NodePath.join(options.destination, "scient-update-helper");
  const scratch = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-mac-helper-"));
  try {
    if (options.arch === "universal") {
      const arm64Bin = NodePath.join(scratch, "helper-arm64");
      const x64Bin = NodePath.join(scratch, "helper-x64");
      compileSlice(sourcePath, "arm64-apple-macosx13.0", arm64Bin);
      compileSlice(sourcePath, "x86_64-apple-macosx13.0", x64Bin);
      NodeChildProcess.execFileSync("lipo", ["-create", arm64Bin, x64Bin, "-output", executable], {
        stdio: "inherit",
      });
    } else {
      const triple = options.arch === "x64" ? "x86_64-apple-macosx13.0" : "arm64-apple-macosx13.0";
      compileSlice(sourcePath, triple, executable);
    }
    await NodeFSP.chmod(executable, 0o755);
    const digest = sha256Hex(await NodeFSP.readFile(executable));
    await NodeFSP.writeFile(
      NodePath.join(options.destination, "helper-artifact.json"),
      `${JSON.stringify({
        protocol: 1,
        platform: "darwin",
        arch: options.arch,
        executable: "scient-update-helper",
        sha256: digest,
      })}\n`,
      "utf8",
    );
    return { executable, sha256: digest };
  } finally {
    await NodeFSP.rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (HostProcess.Platform.defaultValue() !== "darwin") {
    throw new Error("macOS update helper must be built on macOS.");
  }
  const args = parseArgs(process.argv.slice(2));
  const rawArch =
    args.get("--arch") ?? (HostProcess.Architecture.defaultValue() === "x64" ? "x64" : "arm64");
  if (rawArch !== "arm64" && rawArch !== "x64" && rawArch !== "universal") {
    throw new Error(`Unsupported macOS architecture: ${rawArch}`);
  }
  const destination = NodePath.resolve(
    args.get("--destination") ?? NodePath.join(root, "apps/desktop/prod-resources/update-helper"),
  );
  await stageMacUpdateHelper({ arch: rawArch, destination });
}
