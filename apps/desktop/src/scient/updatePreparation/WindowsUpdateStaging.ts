// SCIENT-OWNED: Windows real background unpack, Authenticode/publisher verification,
// versioned-release fast activation, health confirmation, incompatible-migration rollback guard,
// and obsolete release/staging cleanup.
// Falls back cleanly to standard NSIS installer for flat legacy installs, permission/lock/space
// failures, or unverified stages.
// oxlint-disable effecttsgo/node-builtin-import -- Manages versioned release directories, Authenticode checks, and atomic pointer writes on Windows.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

const WINDOWS_CURRENT_POINTER_FILE = "current.json";
const WINDOWS_RELEASES_DIR = "releases";
const WINDOWS_STAGING_DIR = NodePath.join(WINDOWS_RELEASES_DIR, "staging");
const WINDOWS_STAGE_RECEIPT_FILE = "stage-receipt.json";
const DATABASE_MIGRATION_GUARD_FILE = "database-migration-version.json";

const ReleasePointerSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    activeVersion: Schema.String,
    previousVersion: Schema.optionalKey(Schema.String),
    pendingHealthVersion: Schema.optionalKey(Schema.String),
    rolledBackFrom: Schema.optionalKey(Schema.String),
    activatedAt: Schema.Number,
    launcherVersion: Schema.Number,
    uninstallRegistryKey: Schema.optionalKey(Schema.String),
    installScope: Schema.optionalKey(Schema.String),
  }),
);
type WindowsReleasePointer = typeof ReleasePointerSchema.Type;
const decodePointer = Schema.decodeUnknownOption(ReleasePointerSchema);
const encodePointer = Schema.encodeSync(ReleasePointerSchema);

const StageReceiptSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    version: Schema.String,
    installerPath: Schema.String,
    releaseDir: Schema.String,
    publisherName: Schema.optionalKey(Schema.NullOr(Schema.String)),
    signed: Schema.Boolean,
    verifiedAtMs: Schema.Number,
  }),
);
export type WindowsStageReceipt = typeof StageReceiptSchema.Type;
const decodeStageReceipt = Schema.decodeUnknownOption(StageReceiptSchema);
const encodeStageReceipt = Schema.encodeSync(StageReceiptSchema);

const MigrationGuardSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    writtenByAppVersion: Schema.String,
    highestAppliedMigration: Schema.Number,
    incompatibleBelowVersion: Schema.optionalKey(Schema.String),
  }),
);
type DatabaseMigrationGuard = typeof MigrationGuardSchema.Type;
const decodeMigrationGuard = Schema.decodeUnknownOption(MigrationGuardSchema);
const encodeMigrationGuard = Schema.encodeSync(MigrationGuardSchema);

function isSafeVersionSegment(version: string): boolean {
  return (
    version.length > 0 &&
    version.length <= 64 &&
    !version.includes("..") &&
    /^[A-Za-z0-9.+-]+$/u.test(version)
  );
}

/**
 * Resolves the versioned install root (`$INSTDIR`) when Scient was launched by the stable launcher
 * or directly from `$INSTDIR\app-<ver>\Scient.exe`. Returns null on legacy flat installs.
 */
export function resolveWindowsVersionedInstallDir(input: {
  readonly execPath: string;
  readonly envInstallDir?: string | undefined;
}): string | null {
  if (input.envInstallDir && input.envInstallDir.trim().length > 0) {
    const candidate = NodePath.resolve(input.envInstallDir);
    if (NodeFS.existsSync(NodePath.join(candidate, WINDOWS_CURRENT_POINTER_FILE))) {
      return candidate;
    }
  }
  const exeDir = NodePath.dirname(NodePath.resolve(input.execPath));
  const parent = NodePath.dirname(exeDir);
  if (NodePath.basename(exeDir).startsWith("app-")) {
    const root =
      NodePath.basename(parent).toLowerCase() === WINDOWS_RELEASES_DIR
        ? NodePath.dirname(parent)
        : parent;
    if (NodeFS.existsSync(NodePath.join(root, WINDOWS_CURRENT_POINTER_FILE))) {
      return root;
    }
  }
  return null;
}

export function readWindowsReleasePointer(installDir: string): WindowsReleasePointer | null {
  try {
    const raw = NodeFS.readFileSync(
      NodePath.join(installDir, WINDOWS_CURRENT_POINTER_FILE),
      "utf8",
    );
    const decoded = decodePointer(raw);
    return decoded._tag === "Some" ? decoded.value : null;
  } catch {
    return null;
  }
}

export async function writeWindowsReleasePointerAtomic(
  installDir: string,
  pointer: WindowsReleasePointer,
): Promise<boolean> {
  const target = NodePath.join(installDir, WINDOWS_CURRENT_POINTER_FILE);
  const tmp = `${target}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(tmp, `${encodePointer(pointer)}\n`, "utf8");
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await NodeFSP.rename(tmp, target);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (attempt === 3 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
          throw error;
        }
        // oxlint-disable-next-line effecttsgo/global-timers -- Standalone non-Effect helper retrying Windows rename.
        await new Promise((resolve) => NodeTimers.setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
    return false;
  } catch {
    await NodeFSP.rm(tmp, { force: true }).catch(() => undefined);
    return false;
  }
}

/**
 * Resolves the bundled full NSIS-capable console inside `resources/windows-launcher/7z.exe`
 * (with legacy `resources/7za.exe` fallback).
 */
export function resolveWindowsSevenZipPath(resourcesPath: string): string {
  const packaged = NodePath.join(resourcesPath, "windows-launcher", "7z.exe");
  if (NodeFS.existsSync(packaged)) return packaged;
  return NodePath.join(resourcesPath, "7za.exe");
}

/**
 * Extracts the pinned Authenticode publisher CN from `resources/app-update.yml`, if configured.
 * Supports both YAML list (`publisherName:\n  - "Name"`) and scalar (`publisherName: "Name"`).
 */
export function parsePinnedPublisherNameFromAppUpdateYml(raw: string): string | null {
  const lines = raw.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const scalar = /^\s*publisherName\s*:\s*(.+?)\s*$/u.exec(line);
    if (scalar) {
      const value = scalar[1]!.replace(/^['"]|['"]$/gu, "").trim();
      if (value.length > 0 && value !== "[]") return value;
      continue;
    }
    if (/^\s*publisherName\s*:\s*$/u.test(line)) {
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j] ?? "";
        if (!/^\s/u.test(next) && next.trim().length > 0) break;
        const item = /^\s*-\s*(.+?)\s*$/u.exec(next);
        if (item) {
          const value = item[1]!.replace(/^['"]|['"]$/gu, "").trim();
          if (value.length > 0) return value;
        }
      }
    }
  }
  return null;
}

/**
 * Pure check for whether rolling back from `targetVersion` to `previousVersion` is allowed
 * given recorded database migrations. Fails closed unless compatibility is proven.
 */
export function canRollbackAcrossMigrations(input: {
  readonly previousVersion: string;
  readonly targetVersion: string;
  readonly migrationGuard: DatabaseMigrationGuard | null;
}): boolean {
  const { previousVersion, migrationGuard } = input;
  if (migrationGuard === null || migrationGuard.writtenByAppVersion !== input.targetVersion)
    return false;
  if (
    !migrationGuard.incompatibleBelowVersion ||
    !parseSemver(migrationGuard.incompatibleBelowVersion) ||
    !parseSemver(previousVersion) ||
    !parseSemver(input.targetVersion)
  )
    return false;
  return compareSemverVersions(previousVersion, migrationGuard.incompatibleBelowVersion) >= 0;
}

export async function recordDatabaseMigrationGuard(
  stateDir: string,
  guard: DatabaseMigrationGuard,
): Promise<void> {
  const target = NodePath.join(stateDir, DATABASE_MIGRATION_GUARD_FILE);
  const tmp = `${target}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.mkdir(stateDir, { recursive: true });
    await NodeFSP.writeFile(tmp, `${encodeMigrationGuard(guard)}\n`, "utf8");
    await NodeFSP.rename(tmp, target);
  } catch {
    await NodeFSP.rm(tmp, { force: true }).catch(() => undefined);
  }
}

export function readDatabaseMigrationGuard(stateDir: string): DatabaseMigrationGuard | null {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(stateDir, DATABASE_MIGRATION_GUARD_FILE), "utf8");
    const decoded = decodeMigrationGuard(raw);
    return decoded._tag === "Some" ? decoded.value : null;
  } catch {
    return null;
  }
}

/**
 * Verifies Authenticode signature & optional pinned publisher CN on Windows.
 * Unsigned builds (publisherName == null) still reject damaged/tampered signatures.
 */
async function verifyWindowsAuthenticode(input: {
  readonly filePath: string;
  readonly pinnedPublisherName: string | null;
}): Promise<{ readonly ok: boolean; readonly signed: boolean; readonly error?: string }> {
  if (HostProcess.Platform.defaultValue() !== "win32") {
    return { ok: true, signed: false };
  }
  const escaped = input.filePath.replaceAll("'", "''");
  const script = [
    `$sig = Get-AuthenticodeSignature -LiteralPath '${escaped}'`,
    `$cn = if ($sig.SignerCertificate) { $sig.SignerCertificate.GetNameInfo('SimpleName', $false) } else { '' }`,
    `[Console]::Write("$($sig.Status)|$cn")`,
  ].join("; ");

  const result = await new Promise<{ readonly code: number | null; readonly stdout: string }>(
    (resolve) => {
      const child = NodeChildProcess.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
      let stdout = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        stdout += chunk;
      });
      child.once("error", () => resolve({ code: -1, stdout: "" }));
      child.once("close", (code) => resolve({ code, stdout }));
    },
  );
  if (result.code !== 0) {
    return { ok: false, signed: false, error: "Could not inspect Windows Authenticode signature." };
  }
  const [status = "", signerCn = ""] = result.stdout.trim().split("|");
  if (status === "Valid") {
    if (
      input.pinnedPublisherName !== null &&
      signerCn.trim() !== input.pinnedPublisherName.trim()
    ) {
      return {
        ok: false,
        signed: true,
        error: `Signer CN mismatch: expected "${input.pinnedPublisherName}", got "${signerCn}".`,
      };
    }
    return { ok: true, signed: true };
  }
  if (status === "NotSigned" && input.pinnedPublisherName === null) {
    return { ok: true, signed: false };
  }
  return {
    ok: false,
    signed: status !== "NotSigned",
    error: `Authenticode signature rejected (${status || "unknown"}).`,
  };
}

async function readWindowsExeProductVersion(filePath: string): Promise<string | null> {
  if (HostProcess.Platform.defaultValue() !== "win32") {
    return null;
  }
  const escaped = filePath.replaceAll("'", "''");
  const script = `$vi = (Get-Item -LiteralPath '${escaped}').VersionInfo; [Console]::Write("$($vi.ProductVersion)|$($vi.FileVersion)")`;
  const result = await new Promise<{ readonly code: number | null; readonly stdout: string }>(
    (resolve) => {
      const child = NodeChildProcess.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
      let stdout = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        stdout += chunk;
      });
      child.once("error", () => resolve({ code: -1, stdout: "" }));
      child.once("close", (code) => resolve({ code, stdout }));
    },
  );
  if (result.code !== 0) return null;
  const [product = "", file = ""] = result.stdout.trim().split("|");
  return product.trim() || file.trim() || null;
}

function normalizeWindowsComparableVersion(raw: string): string {
  const trimmed = raw.trim().replace(/^v/i, "");
  const parts = trimmed.split(".");
  if (parts.length === 4 && parts[3] === "0") {
    return parts.slice(0, 3).join(".");
  }
  return trimmed;
}

/**
 * Unpacks a downloaded Windows NSIS update payload into `$INSTDIR\releases\staging\...`,
 * verifies required files, version metadata, and Authenticode signatures, and promotes it
 * reversibly to `$INSTDIR\app-<version>\` without modifying `current.json`.
 */
export async function stageWindowsUpdateReversibly(input: {
  readonly installDir: string;
  readonly version: string;
  readonly installerPath: string;
  readonly sevenZipPath: string;
  readonly processArch?: string;
  readonly pinnedPublisherName: string | null;
  readonly requireServerAsar?: boolean;
  readonly extractArchive?: (archivePath: string, destination: string) => Promise<void>;
  readonly verifyFile?: (
    filePath: string,
    pinnedPublisherName: string | null,
  ) => Promise<{ readonly ok: boolean; readonly signed: boolean; readonly error?: string }>;
  readonly readExeVersion?: (filePath: string) => Promise<string | null>;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly ok: true; readonly receipt: WindowsStageReceipt }
  | { readonly ok: false; readonly error: string }
> {
  if (!isSafeVersionSegment(input.version)) {
    return { ok: false, error: `Unsafe update version string: ${input.version}` };
  }
  const currentPointer = readWindowsReleasePointer(input.installDir);
  if (currentPointer?.activeVersion === input.version) {
    return {
      ok: false,
      error: `Refusing to overwrite currently active release ${input.version}.`,
    };
  }
  if (!input.extractArchive && !NodeFS.existsSync(input.sevenZipPath)) {
    return {
      ok: false,
      error: `Bundled Windows update extractor not found at ${input.sevenZipPath}.`,
    };
  }
  const targetReleaseDir = NodePath.join(input.installDir, `app-${input.version}`);
  const receiptPath = NodePath.join(targetReleaseDir, WINDOWS_STAGE_RECEIPT_FILE);

  // Reuse an already-verified staged release for this exact version & installer.
  try {
    const existingRaw = await NodeFSP.readFile(receiptPath, "utf8");
    const decoded = decodeStageReceipt(existingRaw);
    if (
      decoded._tag === "Some" &&
      decoded.value.version === input.version &&
      decoded.value.installerPath === input.installerPath &&
      NodeFS.existsSync(NodePath.join(targetReleaseDir, "Scient.exe")) &&
      NodeFS.existsSync(NodePath.join(targetReleaseDir, "resources", "app.asar")) &&
      NodeFS.existsSync(NodePath.join(targetReleaseDir, "resources", "app-update.yml")) &&
      (!input.requireServerAsar ||
        NodeFS.existsSync(NodePath.join(targetReleaseDir, "resources", "server.asar")))
    ) {
      return { ok: true, receipt: decoded.value };
    }
  } catch {
    // Not staged yet.
  }

  const verifyFn =
    input.verifyFile ??
    ((filePath, pinned) => verifyWindowsAuthenticode({ filePath, pinnedPublisherName: pinned }));

  // 1) Verify downloaded installer before unpacking a single byte.
  const installerSig = await verifyFn(input.installerPath, input.pinnedPublisherName);
  if (!installerSig.ok) {
    return {
      ok: false,
      error: installerSig.error ?? "Installer Authenticode verification failed.",
    };
  }

  const hash = NodeCrypto.createHash("sha256")
    .update(`${input.version}:${input.installerPath}`)
    .digest("hex")
    .slice(0, 12);
  const stagingRoot = NodePath.join(input.installDir, WINDOWS_STAGING_DIR);
  const stageDir = NodePath.join(stagingRoot, `app-${input.version}-${hash}`);
  const outerDir = NodePath.join(stageDir, "outer");
  const payloadDir = NodePath.join(stageDir, "payload");

  await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
  await NodeFSP.mkdir(outerDir, { recursive: true });
  await NodeFSP.mkdir(payloadDir, { recursive: true });

  const run7z =
    input.extractArchive ??
    ((archivePath: string, destination: string) =>
      new Promise<void>((resolve, reject) => {
        if (input.signal?.aborted) {
          reject(new Error("Staging aborted"));
          return;
        }
        const child = NodeChildProcess.spawn(
          input.sevenZipPath,
          ["x", "-y", `-o${destination}`, archivePath],
          { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
        );
        let stderr = "";
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk) => {
          stderr += chunk;
        });
        const onAbort = () => child.kill();
        input.signal?.addEventListener("abort", onAbort, { once: true });
        child.once("error", (err) => {
          input.signal?.removeEventListener("abort", onAbort);
          reject(err);
        });
        child.once("close", (code) => {
          input.signal?.removeEventListener("abort", onAbort);
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `7z exited with code ${code}`));
        });
      }));

  try {
    // 2) Extract outer NSIS installer, find embedded app-64.7z / app-arm64.7z, then unpack payload.
    await run7z(input.installerPath, outerDir);
    if (input.signal?.aborted) throw new Error("Staging cancelled");

    const pluginsDir = NodePath.join(outerDir, "$PLUGINSDIR");
    const directExe = NodePath.join(outerDir, "Scient.exe");
    let extractedPayloadRoot = outerDir;
    if (!NodeFS.existsSync(directExe)) {
      const pluginsEntries = await NodeFSP.readdir(pluginsDir).catch(() => [] as string[]);
      const arch = input.processArch ?? HostProcess.Architecture.defaultValue();
      const stem = arch === "arm64" ? "app-arm64" : arch === "ia32" ? "app-32" : "app-64";
      const innerArchive = pluginsEntries.find((name) =>
        [`${stem}.7z`, `${stem}.zip`].includes(name.toLowerCase()),
      );
      if (!innerArchive) {
        throw new Error(
          "Could not locate embedded application payload archive inside NSIS installer.",
        );
      }
      await run7z(NodePath.join(pluginsDir, innerArchive), payloadDir);
      extractedPayloadRoot = payloadDir;
    }

    if (input.signal?.aborted) throw new Error("Staging cancelled");

    // 3) Verify complete unpacked payload structure, version metadata, and Authenticode signatures.
    const unpackedExe = NodePath.join(extractedPayloadRoot, "Scient.exe");
    const unpackedAsar = NodePath.join(extractedPayloadRoot, "resources", "app.asar");
    const unpackedUpdateYml = NodePath.join(extractedPayloadRoot, "resources", "app-update.yml");
    const unpackedServerAsar = NodePath.join(extractedPayloadRoot, "resources", "server.asar");
    const requiredFiles = [
      unpackedExe,
      unpackedAsar,
      unpackedUpdateYml,
      ...(input.requireServerAsar ? [unpackedServerAsar] : []),
    ];
    for (const required of requiredFiles) {
      const st = await NodeFSP.lstat(required).catch(() => null);
      if (st === null || !st.isFile() || st.isSymbolicLink() || st.size === 0) {
        throw new Error(`Missing or invalid required payload file: ${NodePath.basename(required)}`);
      }
    }

    const readVersionFn = input.readExeVersion ?? readWindowsExeProductVersion;
    const exeVersion = await readVersionFn(unpackedExe);
    if (exeVersion !== null) {
      const expectedNormalized = normalizeWindowsComparableVersion(input.version);
      const actualNormalized = normalizeWindowsComparableVersion(exeVersion);
      if (
        actualNormalized !== expectedNormalized &&
        !actualNormalized.startsWith(`${expectedNormalized}.`) &&
        !expectedNormalized.startsWith(`${actualNormalized}-`)
      ) {
        throw new Error(
          `Extracted Scient.exe version mismatch: expected ${input.version}, got ${exeVersion}.`,
        );
      }
    } else if (HostProcess.Platform.defaultValue() === "win32" && !input.readExeVersion) {
      throw new Error("Could not read ProductVersion from extracted Scient.exe.");
    }

    const exeSig = await verifyFn(unpackedExe, input.pinnedPublisherName);
    if (!exeSig.ok) {
      throw new Error(exeSig.error ?? "Extracted Scient.exe failed Authenticode verification.");
    }
    const unpackedLauncher = NodePath.join(
      extractedPayloadRoot,
      "resources",
      "windows-launcher",
      "scient-win-launcher.exe",
    );
    if (NodeFS.existsSync(unpackedLauncher)) {
      const launcherSig = await verifyFn(unpackedLauncher, input.pinnedPublisherName);
      if (!launcherSig.ok) {
        throw new Error(
          launcherSig.error ??
            "Extracted scient-win-launcher.exe failed Authenticode verification.",
        );
      }
    }

    // 4) Promote verified payload into `$INSTDIR\app-<version>\` (reversible — current.json unchanged!).
    // The install root can be shared. A matching name alone never owns a directory.
    if (
      NodeFS.existsSync(receiptPath) &&
      !NodeFS.existsSync(NodePath.join(targetReleaseDir, ".scient-activated"))
    ) {
      await NodeFSP.rm(targetReleaseDir, { recursive: true, force: true });
    }
    await NodeFSP.rename(extractedPayloadRoot, targetReleaseDir);

    const receipt: WindowsStageReceipt = {
      schemaVersion: 1,
      version: input.version,
      installerPath: input.installerPath,
      releaseDir: targetReleaseDir,
      publisherName: input.pinnedPublisherName,
      signed: exeSig.signed,
      // oxlint-disable-next-line effecttsgo/global-date -- Standalone non-Effect helper recording receipt timestamp.
      verifiedAtMs: Date.now(),
    };
    await NodeFSP.writeFile(receiptPath, `${encodeStageReceipt(receipt)}\n`, "utf8");
    await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    return { ok: true, receipt };
  } catch (error) {
    await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Confirms health of `runningVersion` in `current.json` (clearing `pendingHealthVersion`)
 * and prunes obsolete `app-*` and leftover `releases\staging\*` directories while
 * preserving active, previous, and any in-flight staged versions.
 */
export async function confirmWindowsReleaseHealthAndPrune(input: {
  readonly installDir: string;
  readonly runningVersion: string;
  readonly preserveVersions?: ReadonlySet<string>;
  readonly skipStagingCleanup?: boolean;
}): Promise<{ readonly confirmed: boolean; readonly pruned: ReadonlyArray<string> }> {
  const ptr = readWindowsReleasePointer(input.installDir);
  if (ptr === null || ptr.activeVersion !== input.runningVersion) {
    return { confirmed: false, pruned: [] };
  }
  if (ptr.pendingHealthVersion !== undefined) {
    const next: WindowsReleasePointer = {
      schemaVersion: ptr.schemaVersion,
      activeVersion: ptr.activeVersion,
      ...(ptr.previousVersion !== undefined ? { previousVersion: ptr.previousVersion } : {}),
      ...(ptr.rolledBackFrom !== undefined ? { rolledBackFrom: ptr.rolledBackFrom } : {}),
      activatedAt: ptr.activatedAt,
      launcherVersion: ptr.launcherVersion,
      ...(ptr.uninstallRegistryKey !== undefined
        ? { uninstallRegistryKey: ptr.uninstallRegistryKey }
        : {}),
      ...(ptr.installScope !== undefined ? { installScope: ptr.installScope } : {}),
    };
    const saved = await writeWindowsReleasePointerAtomic(input.installDir, next);
    if (!saved) return { confirmed: false, pruned: [] };
  }

  const keep = new Set<string>([`app-${ptr.activeVersion}`]);
  if (ptr.previousVersion) keep.add(`app-${ptr.previousVersion}`);
  for (const version of input.preserveVersions ?? []) {
    keep.add(`app-${version}`);
  }
  const pruned: string[] = [];
  const entries = await NodeFSP.readdir(input.installDir).catch(() => [] as string[]);
  if (
    !input.skipStagingCleanup &&
    NodeFS.existsSync(NodePath.join(input.installDir, WINDOWS_STAGING_DIR))
  ) {
    entries.push(WINDOWS_STAGING_DIR);
  }
  for (const entry of entries) {
    if (keep.has(entry)) continue;
    const folder = NodePath.join(input.installDir, entry);
    if (
      entry === WINDOWS_STAGING_DIR ||
      // Installer releases belong to NSIS. A new one can be visible just
      // before the pointer switch, while the previous app still runs.
      (entry.startsWith("app-") &&
        NodeFS.existsSync(NodePath.join(folder, WINDOWS_STAGE_RECEIPT_FILE)))
    ) {
      const removed = await NodeFSP.rm(folder, {
        recursive: true,
        force: true,
      }).then(
        () => true,
        () => false,
      );
      if (removed) pruned.push(entry);
    }
  }
  return { confirmed: true, pruned };
}

/** Spawns the stable Windows launcher in fast-activation mode to switch `current.json` after exit. */
export function spawnWindowsFastActivator(input: {
  readonly installDir: string;
  readonly sessionPath: string;
  readonly targetVersion: string;
  readonly oldPid: number;
  readonly stateDir?: string;
  readonly logDir?: string;
}): number | undefined {
  const launcherExe = NodePath.join(input.installDir, "Scient.exe");
  if (!NodeFS.existsSync(launcherExe)) return undefined;
  try {
    const args = [
      `--scient-activate-update=${input.sessionPath}`,
      `--target-version=${input.targetVersion}`,
      `--old-pid=${input.oldPid}`,
      `--install-dir=${input.installDir}`,
      ...(input.stateDir ? [`--state-dir=${input.stateDir}`] : []),
      ...(input.logDir ? [`--log-dir=${input.logDir}`] : []),
    ];
    const child = NodeChildProcess.spawn(launcherExe, args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  } catch {
    return undefined;
  }
}

/**
 * Copies the native Windows launcher binary into `%TEMP%` (so NSIS never hits a file lock on
 * `$INSTDIR\Scient.exe`) and starts it in independent progress-window mode.
 */
export function spawnWindowsFallbackProgress(input: {
  readonly launcherSourcePath: string;
  readonly execPath: string;
  readonly installDir: string | null;
  readonly sessionPath: string;
  readonly logDir?: string;
}): number | undefined {
  if (!NodeFS.existsSync(input.launcherSourcePath)) return undefined;
  try {
    const tempDir = NodePath.join(NodeOS.tmpdir(), "scient-update-progress");
    NodeFS.mkdirSync(tempDir, { recursive: true });
    const tempExe = NodePath.join(
      tempDir,
      `scient-progress-${process.pid}-${NodeCrypto.randomBytes(4).toString("hex")}.exe`,
    );
    NodeFS.copyFileSync(input.launcherSourcePath, tempExe);
    const args = [
      `--scient-show-progress=${input.sessionPath}`,
      // A flat install migrates into the directory containing the old executable.
      `--install-dir=${input.installDir ?? NodePath.win32.dirname(input.execPath)}`,
      ...(input.logDir ? [`--log-dir=${input.logDir}`] : []),
    ];
    const child = NodeChildProcess.spawn(tempExe, args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  } catch {
    return undefined;
  }
}
