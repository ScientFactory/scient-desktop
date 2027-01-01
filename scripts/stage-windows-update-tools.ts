// oxlint-disable effecttsgo/node-builtin-import -- Native Windows packaging uses PE byte offsets, NSIS, and the host build toolchain.
// SCIENT-OWNED: Stages the arch-matched Windows stable launcher (scient-win-launcher.exe)
// and pinned NSIS-capable 7-Zip extractor (7z.exe) into resources/windows-launcher/.
// The executables and DLL are signed automatically during Windows builds via scripts/lib/windows-jsign.ts.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Use the full 7-Zip console and its NSIS handler. electron-builder's Windows
// build tool is the reduced 32-bit 7za, even in the arm64 and x64 archives.
export const WINDOWS_7ZIP_TOOLSET = {
  releaseTag: "26.07",
  baseUrl: "https://github.com/ip7z/7zip/releases/download/26.07",
  x64: {
    filename: "7z2607-x64.exe",
    sha256: "8e060d5a418d7f546bfe731676c8eccf7955f529f17b15a33bf4059200c37e49",
    peMachine: 0x8664,
  },
  arm64: {
    filename: "7z2607-arm64.exe",
    sha256: "bec93af5b000d67803afe3190fff6d4194132fadd77aaf1719eeedbd86b54178",
    peMachine: 0xaa64,
  },
} as const;

/** Reads the PE COFF Machine field from a Windows executable (`0x8664` = x64, `0xAA64` = arm64). */
export function readPeMachineType(filePath: string): number | null {
  try {
    const fd = NodeFS.openSync(filePath, "r");
    try {
      const dos = Buffer.alloc(64);
      if (NodeFS.readSync(fd, dos, 0, 64, 0) < 64) return null;
      if (dos[0] !== 0x4d || dos[1] !== 0x5a) return null; // "MZ"
      const peOffset = dos.readUInt32LE(0x3c);
      const pe = Buffer.alloc(6);
      if (NodeFS.readSync(fd, pe, 0, 6, peOffset) < 6) return null;
      if (pe[0] !== 0x50 || pe[1] !== 0x45 || pe[2] !== 0x00 || pe[3] !== 0x00) return null; // "PE\0\0"
      return pe.readUInt16LE(4);
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = NodeCrypto.createHash("sha256");
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function defaultCacheRoot(): string {
  if (HostProcess.Platform.defaultValue() === "darwin") {
    return NodePath.join(NodeOS.homedir(), "Library", "Caches", "electron-builder", "7zip-toolset");
  }
  if (HostProcess.Platform.defaultValue() === "win32") {
    return NodePath.join(
      process.env.LOCALAPPDATA ?? NodePath.join(NodeOS.homedir(), "AppData", "Local"),
      "electron-builder",
      "Cache",
      "7zip-toolset",
    );
  }
  return NodePath.join(
    process.env.XDG_CACHE_HOME ?? NodePath.join(NodeOS.homedir(), ".cache"),
    "electron-builder",
    "7zip-toolset",
  );
}

function runSyncOrThrow(cmd: string, args: string[], cwd: string): void {
  const result = NodeChildProcess.spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(" ")}`);
  }
}

/** Resolves and verifies the target-arch Windows `7z.exe` binary. */
export async function resolveWindowsSevenZipExecutable(input: {
  readonly arch: "x64" | "arm64";
  readonly overridePath?: string | undefined;
  readonly cacheDir?: string | undefined;
}): Promise<string> {
  const spec = WINDOWS_7ZIP_TOOLSET[input.arch];
  if (input.overridePath) return input.overridePath;
  const cacheRoot = input.cacheDir ?? defaultCacheRoot();
  await NodeFSP.mkdir(cacheRoot, { recursive: true });
  const archivePath = NodePath.join(cacheRoot, spec.filename);
  const needsDownload =
    !NodeFS.existsSync(archivePath) || (await sha256File(archivePath)) !== spec.sha256;

  if (needsDownload) {
    const url = `${WINDOWS_7ZIP_TOOLSET.baseUrl}/${spec.filename}`;
    // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone build tool fetches a digest-pinned archive.
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const tmpArchive = `${archivePath}.${process.pid}.tmp`;
    await NodeFSP.writeFile(tmpArchive, bytes);
    const actualSha = await sha256File(tmpArchive);
    if (actualSha !== spec.sha256) {
      await NodeFSP.rm(tmpArchive, { force: true });
      throw new Error(
        `SHA-256 mismatch for ${spec.filename}: expected ${spec.sha256}, got ${actualSha}`,
      );
    }
    await NodeFSP.rename(tmpArchive, archivePath);
  }

  // Extract only data from the digest-pinned installer. Never execute the target installer.
  // Re-extract from the verified archive even on a cache hit.
  const desktop = NodeModule.createRequire(
    new URL("../apps/desktop/package.json", import.meta.url),
  );
  const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
  const { getPath7za } = builder("app-builder-lib/out/toolsets/7zip.js") as {
    getPath7za: () => Promise<string>;
  };
  const hostExtractor = await getPath7za();
  const extractDir = await NodeFSP.mkdtemp(NodePath.join(cacheRoot, "extract-"));
  try {
    runSyncOrThrow(
      hostExtractor,
      ["e", "-y", `-o${extractDir}`, archivePath, "7z.exe", "7z.dll", "License.txt"],
      cacheRoot,
    );
    for (const file of ["7z.exe", "7z.dll"]) {
      if (readPeMachineType(NodePath.join(extractDir, file)) !== spec.peMachine) {
        throw new Error(`Extracted ${file} PE machine mismatch for ${input.arch}`);
      }
    }
    await NodeFSP.access(NodePath.join(extractDir, "License.txt"));
    return NodePath.join(extractDir, "7z.exe");
  } catch (error) {
    await NodeFSP.rm(extractDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Gives the launcher the app's icon and name. Shortcuts, the installed apps list, "Open with" and
 * `.scic` files show the launcher's, and electron-builder edits only the app's own executable, with
 * this editor. The version is the launcher's: an update can replace the app behind it.
 */
async function brandLauncher(
  launcher: string,
  brand: { readonly icon: string; readonly productName: string },
): Promise<void> {
  const desktop = NodeModule.createRequire(
    new URL("../apps/desktop/package.json", import.meta.url),
  );
  const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
  const { editWindowsResources } = builder("app-builder-lib/out/util/resEdit.js") as {
    editWindowsResources: (options: {
      readonly file: string;
      readonly versionStrings: Record<string, string>;
      readonly fileVersion: string;
      readonly productVersion: string;
      readonly iconPath: string;
    }) => Promise<void>;
  };
  await editWindowsResources({
    file: launcher,
    versionStrings: { FileDescription: brand.productName, ProductName: brand.productName },
    fileVersion: "1.0.0.0",
    productVersion: "1.0.0.0",
    iconPath: brand.icon,
  });
}

export async function stageWindowsUpdateTools(input: {
  readonly repoRoot: string;
  readonly arch: "x64" | "arm64";
  readonly destination: string;
  readonly prebuiltLauncher?: string | undefined;
  readonly sevenZipPath?: string | undefined;
  readonly brand?: { readonly icon: string; readonly productName: string } | undefined;
}): Promise<{ readonly launcherPath: string; readonly sevenZipPath: string }> {
  const rustTarget = input.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const expectedMachine = WINDOWS_7ZIP_TOOLSET[input.arch].peMachine;
  await NodeFSP.mkdir(input.destination, { recursive: true });

  // 1) Build (always fresh — Cargo handles incremental caching) or use explicit prebuilt launcher.
  let builtLauncher = input.prebuiltLauncher ?? process.env.SCIENT_WINDOWS_LAUNCHER_PATH?.trim();
  if (!builtLauncher) {
    const manifestPath = NodePath.join(input.repoRoot, "native", "windows-launcher", "Cargo.toml");
    const cargoArgs =
      HostProcess.Platform.defaultValue() === "win32"
        ? [
            "build",
            "--locked",
            "--release",
            "--manifest-path",
            manifestPath,
            "--target",
            rustTarget,
          ]
        : [
            "xwin",
            "build",
            "--locked",
            "--release",
            "--manifest-path",
            manifestPath,
            "--target",
            rustTarget,
          ];
    runSyncOrThrow("cargo", cargoArgs, input.repoRoot);
    builtLauncher = NodePath.join(
      input.repoRoot,
      "native",
      "windows-launcher",
      "target",
      rustTarget,
      "release",
      "scient-win-launcher.exe",
    );
  }
  if (!NodeFS.existsSync(builtLauncher)) {
    throw new Error(`Windows launcher binary not found at ${builtLauncher}`);
  }
  const launcherMachine = readPeMachineType(builtLauncher);
  if (launcherMachine !== expectedMachine) {
    throw new Error(
      `scient-win-launcher.exe PE arch mismatch for ${input.arch}: expected 0x${expectedMachine.toString(16)}, got ${launcherMachine === null ? "non-PE" : "0x" + launcherMachine.toString(16)}`,
    );
  }

  const resolved = await resolveWindowsSevenZipExecutable({
    arch: input.arch,
    overridePath: input.sevenZipPath,
  });
  const source = NodePath.dirname(resolved);
  try {
    const dll = NodePath.join(source, "7z.dll");
    if (
      readPeMachineType(resolved) !== expectedMachine ||
      readPeMachineType(dll) !== expectedMachine
    ) {
      throw new Error(`7-Zip PE arch mismatch for ${input.arch}`);
    }
    const license = await NodeFSP.readFile(NodePath.join(source, "License.txt"), "utf8");
    const launcherPath = NodePath.join(input.destination, "scient-win-launcher.exe");
    const sevenZipPath = NodePath.join(input.destination, "7z.exe");
    await NodeFSP.copyFile(builtLauncher, launcherPath);
    if (input.brand) await brandLauncher(launcherPath, input.brand);
    await NodeFSP.copyFile(resolved, sevenZipPath);
    await NodeFSP.copyFile(dll, NodePath.join(input.destination, "7z.dll"));
    await NodeFSP.writeFile(
      NodePath.join(input.destination, "LICENSE.7zip"),
      `${license}\nSource: https://github.com/ip7z/7zip/releases/tag/${WINDOWS_7ZIP_TOOLSET.releaseTag}\n`,
      "utf8",
    );
    return { launcherPath, sevenZipPath };
  } finally {
    if (!input.sevenZipPath) await NodeFSP.rm(source, { recursive: true, force: true });
  }
}

function parseCliArgs(argv: readonly string[]): {
  arch: "x64" | "arm64";
  destination: string;
  prebuiltLauncher?: string;
  brand?: { icon: string; productName: string };
} {
  let arch: "x64" | "arm64" = "x64";
  let destination = "";
  let prebuiltLauncher: string | undefined;
  let icon: string | undefined;
  let productName: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith("--arch=")) {
      const value = arg.slice("--arch=".length);
      if (value !== "x64" && value !== "arm64") {
        throw new Error(`Unsupported Windows arch: ${value}`);
      }
      arch = value;
    } else if (arg.startsWith("--destination=")) {
      destination = arg.slice("--destination=".length);
    } else if (arg.startsWith("--prebuilt-launcher=")) {
      prebuiltLauncher = arg.slice("--prebuilt-launcher=".length);
    } else if (arg.startsWith("--icon=")) {
      icon = arg.slice("--icon=".length);
    } else if (arg.startsWith("--product-name=")) {
      productName = arg.slice("--product-name=".length);
    }
  }
  if (!destination) {
    throw new Error("Missing required --destination=<dir>");
  }
  return {
    arch,
    destination,
    ...(prebuiltLauncher !== undefined ? { prebuiltLauncher } : {}),
    ...(icon !== undefined && productName !== undefined ? { brand: { icon, productName } } : {}),
  };
}

if (import.meta.main) {
  const parsed = parseCliArgs(process.argv.slice(2));
  await stageWindowsUpdateTools({
    repoRoot: NodePath.resolve(import.meta.dirname, ".."),
    ...parsed,
  });
}
