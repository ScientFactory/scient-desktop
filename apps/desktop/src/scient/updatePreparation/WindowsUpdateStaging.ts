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
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";

const WINDOWS_CURRENT_POINTER_FILE = "current.json";
const WINDOWS_RELEASES_DIR = "releases";
const WINDOWS_STAGING_DIR = "staging";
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
 * or directly from `$INSTDIR\releases\app-<ver>\Scient.exe`. Returns null on legacy flat installs.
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
  if (
    NodePath.basename(exeDir).startsWith("app-") &&
    NodePath.basename(parent).toLowerCase() === WINDOWS_RELEASES_DIR
  ) {
    const root = NodePath.dirname(parent);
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
 * Pure check for whether rolling back from `targetVersion` to `previousVersion` is allowed
 * given recorded database migrations. Never allows rolling back across incompatible migrations.
 */
export function canRollbackAcrossMigrations(input: {
  readonly previousVersion: string;
  readonly targetVersion: string;
  readonly migrationGuard: DatabaseMigrationGuard | null;
}): boolean {
  const { previousVersion, migrationGuard } = input;
  if (migrationGuard === null) return true;
  if (migrationGuard.incompatibleBelowVersion === undefined) return true;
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
        { stdio: ["ignore", "pipe", "ignore"] },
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

/**
 * Unpacks a downloaded Windows NSIS update payload into `$INSTDIR\releases\staging\...`,
 * verifies required files and Authenticode signatures, and promotes it reversibly to
 * `$INSTDIR\releases\app-<version>\` without modifying `current.json`.
 */
export async function stageWindowsUpdateReversibly(input: {
  readonly installDir: string;
  readonly version: string;
  readonly installerPath: string;
  readonly sevenZipPath: string;
  readonly pinnedPublisherName: string | null;
  readonly extractArchive?: (archivePath: string, destination: string) => Promise<void>;
  readonly verifyFile?: (
    filePath: string,
    pinnedPublisherName: string | null,
  ) => Promise<{ readonly ok: boolean; readonly signed: boolean; readonly error?: string }>;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly ok: true; readonly receipt: WindowsStageReceipt }
  | { readonly ok: false; readonly error: string }
> {
  if (!isSafeVersionSegment(input.version)) {
    return { ok: false, error: `Unsafe update version string: ${input.version}` };
  }
  const releasesRoot = NodePath.join(input.installDir, WINDOWS_RELEASES_DIR);
  const targetReleaseDir = NodePath.join(releasesRoot, `app-${input.version}`);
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
      NodeFS.existsSync(NodePath.join(targetReleaseDir, "resources", "app.asar"))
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
  const stagingRoot = NodePath.join(releasesRoot, WINDOWS_STAGING_DIR);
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
          { stdio: ["ignore", "ignore", "pipe"] },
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
      const innerArchive = pluginsEntries.find((name) => /^app-(64|arm64|32)\.7z$/iu.test(name));
      if (!innerArchive) {
        throw new Error(
          "Could not locate embedded application payload archive inside NSIS installer.",
        );
      }
      await run7z(NodePath.join(pluginsDir, innerArchive), payloadDir);
      extractedPayloadRoot = payloadDir;
    }

    if (input.signal?.aborted) throw new Error("Staging cancelled");

    // 3) Verify required unpacked payload structure and Authenticode signature of Scient.exe.
    const unpackedExe = NodePath.join(extractedPayloadRoot, "Scient.exe");
    const unpackedAsar = NodePath.join(extractedPayloadRoot, "resources", "app.asar");
    const unpackedUpdateYml = NodePath.join(extractedPayloadRoot, "resources", "app-update.yml");
    for (const required of [unpackedExe, unpackedAsar, unpackedUpdateYml]) {
      const st = await NodeFSP.lstat(required).catch(() => null);
      if (st === null || !st.isFile() || st.isSymbolicLink()) {
        throw new Error(`Missing or invalid required payload file: ${NodePath.basename(required)}`);
      }
    }

    const exeSig = await verifyFn(unpackedExe, input.pinnedPublisherName);
    if (!exeSig.ok) {
      throw new Error(exeSig.error ?? "Extracted Scient.exe failed Authenticode verification.");
    }

    // 4) Promote verified payload into `$INSTDIR\releases\app-<version>\` (reversible — current.json unchanged!).
    await NodeFSP.rm(targetReleaseDir, { recursive: true, force: true }).catch(() => undefined);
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
 * and prunes obsolete `releases\app-*` and leftover `releases\staging\*` directories.
 */
export async function confirmWindowsReleaseHealthAndPrune(input: {
  readonly installDir: string;
  readonly runningVersion: string;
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
    };
    const saved = await writeWindowsReleasePointerAtomic(input.installDir, next);
    if (!saved) return { confirmed: false, pruned: [] };
  }

  const keep = new Set<string>([`app-${ptr.activeVersion}`]);
  if (ptr.previousVersion) keep.add(`app-${ptr.previousVersion}`);
  const releasesRoot = NodePath.join(input.installDir, WINDOWS_RELEASES_DIR);
  const pruned: string[] = [];
  const entries = await NodeFSP.readdir(releasesRoot).catch(() => [] as string[]);
  for (const entry of entries) {
    if (keep.has(entry)) continue;
    if (entry === WINDOWS_STAGING_DIR || entry.startsWith("app-")) {
      const removed = await NodeFSP.rm(NodePath.join(releasesRoot, entry), {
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
}): number | undefined {
  const launcherExe = NodePath.join(input.installDir, "Scient.exe");
  const child = NodeChildProcess.spawn(
    launcherExe,
    [
      `--scient-activate-update=${input.sessionPath}`,
      `--target-version=${input.targetVersion}`,
      `--old-pid=${input.oldPid}`,
      `--install-dir=${input.installDir}`,
    ],
    {
      detached: true,
      stdio: "ignore",
    },
  );
  child.unref();
  return child.pid;
}
