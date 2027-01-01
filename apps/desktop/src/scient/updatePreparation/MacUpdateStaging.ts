// SCIENT-OWNED: macOS early reversible background staging, native Security.framework verification,
// fast helper activation, and post-health backup cleanup.
// Strictly separate from Squirrel/ShipIt authorization: NEVER arms install-on-quit, NEVER pins
// version, NEVER overrides automaticUpdates=false, and NEVER bypasses native code signing.
// oxlint-disable effecttsgo/node-builtin-import -- Invokes native macOS update helper and verifies filesystem/bundle state.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";

const MAC_UPDATE_STAGE_DIR = "mac-update-stage";
const MAC_UPDATE_ROLLBACK_FILE = "mac-update-rollback.json";
const MAC_UPDATE_HELPER_RELATIVE_PATH = "update-helper/scient-update-helper";

const StageReceiptSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    version: Schema.String,
    zipPath: Schema.String,
    stagedAppPath: Schema.String,
    bundleId: Schema.String,
    teamId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    signed: Schema.Boolean,
    verifiedAtMs: Schema.Number,
  }),
);
export type MacStageReceipt = typeof StageReceiptSchema.Type;
const decodeStageReceipt = Schema.decodeUnknownOption(StageReceiptSchema);

const RollbackRecordSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    fromVersion: Schema.String,
    targetVersion: Schema.String,
    targetAppPath: Schema.String,
    backupAppPath: Schema.String,
    swappedAtMs: Schema.Number,
  }),
);
const decodeRollbackRecord = Schema.decodeUnknownOption(RollbackRecordSchema);

export function resolveMacUpdateHelperPath(resourcesPath: string): string {
  return NodePath.join(resourcesPath, MAC_UPDATE_HELPER_RELATIVE_PATH);
}

/** Resolves the enclosing `.app` bundle path from `process.execPath` (e.g. `/Applications/Scient.app`). */
export function resolveMacRunningAppBundle(execPath: string): string | null {
  const normalized = NodePath.resolve(execPath);
  const marker = `${NodePath.sep}Contents${NodePath.sep}MacOS${NodePath.sep}`;
  const idx = normalized.indexOf(marker);
  if (idx <= 0) return null;
  const bundle = normalized.slice(0, idx);
  return bundle.endsWith(".app") ? bundle : null;
}

function macStageRoot(baseDir: string): string {
  return NodePath.join(baseDir, "runtime", MAC_UPDATE_STAGE_DIR);
}

export function macRollbackRecordPath(baseDir: string): string {
  return NodePath.join(baseDir, "runtime", MAC_UPDATE_ROLLBACK_FILE);
}

/**
 * Checks whether the helper can atomically swap `targetAppPath` without elevation or symlink traps.
 * Preflights parent writability, bundle writability, and sticky-bit ownership. If not writable
 * (e.g. admin-owned `/Applications/Scient.app`), caller falls back to Squirrel.Mac.
 */
export async function canFastSwapMacBundle(input: {
  readonly helperPath: string;
  readonly targetAppPath: string | null;
  readonly stagedAppPath: string;
}): Promise<boolean> {
  if (!input.targetAppPath) return false;
  try {
    await NodeFSP.access(input.helperPath, NodeFS.constants.X_OK);
    const stagedStat = await NodeFSP.lstat(input.stagedAppPath);
    if (!stagedStat.isDirectory() || stagedStat.isSymbolicLink()) return false;
    const targetStat = await NodeFSP.lstat(input.targetAppPath);
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) return false;
    const parent = NodePath.dirname(input.targetAppPath);
    const parentStat = await NodeFSP.lstat(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return false;
    await NodeFSP.access(parent, NodeFS.constants.W_OK | NodeFS.constants.X_OK);
    await NodeFSP.access(input.targetAppPath, NodeFS.constants.W_OK);
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      const isSticky = (parentStat.mode & 0o1000) !== 0;
      if (isSticky && targetStat.uid !== uid && parentStat.uid !== uid && uid !== 0) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Reversibly extracts and natively verifies `zipPath` into an isolated staging directory.
 * Cancellable via `signal` so a newer offer or shutdown aborts immediately without side effects.
 */
export async function stageMacUpdateReversibly(input: {
  readonly helperPath: string;
  readonly baseDir: string;
  readonly version: string;
  readonly zipPath: string;
  readonly referenceAppPath: string | null;
  readonly priority: "background" | "normal";
  readonly allowUnsigned?: boolean;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly ok: true; readonly receipt: MacStageReceipt }
  | { readonly ok: false; readonly error: string }
> {
  const root = macStageRoot(input.baseDir);
  const hash = NodeCrypto.createHash("sha256")
    .update(`${input.version}:${input.zipPath}`)
    .digest("hex")
    .slice(0, 12);
  const stageDir = NodePath.join(root, `${input.version}-${hash}`);

  // Clean any older staged releases before unpacking a new one (reversible supersession!).
  await clearStagedMacUpdates(input.baseDir, stageDir);

  // Reuse an already-verified stage for this exact version & zip if intact.
  const existingReceiptPath = NodePath.join(stageDir, "stage-receipt.json");
  try {
    const raw = await NodeFSP.readFile(existingReceiptPath, "utf8");
    const decoded = decodeStageReceipt(raw);
    if (
      decoded._tag === "Some" &&
      decoded.value.version === input.version &&
      decoded.value.zipPath === input.zipPath &&
      NodeFS.existsSync(decoded.value.stagedAppPath)
    ) {
      return { ok: true, receipt: decoded.value };
    }
  } catch {
    // Not staged yet.
  }

  try {
    await NodeFSP.access(input.helperPath, NodeFS.constants.X_OK);
  } catch {
    return { ok: false, error: "macOS update helper is not available in this build." };
  }

  const args = [
    "stage",
    "--zip",
    input.zipPath,
    "--stage-dir",
    stageDir,
    "--expected-version",
    input.version,
    ...(input.referenceAppPath ? ["--reference-app", input.referenceAppPath] : []),
    ...(input.priority === "normal" ? ["--normal-priority"] : []),
    ...(input.allowUnsigned ? ["--allow-unsigned"] : []),
  ];

  const output = await new Promise<{
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
  }>((resolve, reject) => {
    if (input.signal?.aborted) {
      resolve({ code: -1, stdout: "", stderr: "Aborted" });
      return;
    }
    const child = NodeChildProcess.spawn(input.helperPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    const onAbort = () => {
      child.kill("SIGTERM");
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (err) => {
      input.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.once("close", (code) => {
      input.signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr });
    });
  }).catch((error) => ({
    code: -1,
    stdout: "",
    stderr: error instanceof Error ? error.message : String(error),
  }));

  if (input.signal?.aborted) {
    await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, error: "Staging cancelled" };
  }

  if (output.code !== 0) {
    await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    let parsedError: string | undefined;
    try {
      const json = JSON.parse(output.stdout.trim()) as { readonly error?: unknown };
      if (typeof json.error === "string") parsedError = json.error;
    } catch {
      // Ignore non-JSON error output.
    }
    return {
      ok: false,
      error:
        parsedError ?? (output.stderr.trim() || `Staging helper exited with code ${output.code}`),
    };
  }

  const decoded = decodeStageReceipt(output.stdout.trim());
  if (decoded._tag === "None") {
    await NodeFSP.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, error: "Staging helper returned an unreadable receipt." };
  }
  return { ok: true, receipt: decoded.value };
}

/** Removes reversible macOS staging directories (optionally keeping one active directory). */
export async function clearStagedMacUpdates(baseDir: string, keepDir?: string): Promise<void> {
  const root = macStageRoot(baseDir);
  try {
    const entries = await NodeFSP.readdir(root);
    for (const entry of entries) {
      const full = NodePath.join(root, entry);
      if (keepDir !== undefined && NodePath.resolve(full) === NodePath.resolve(keepDir)) continue;
      await NodeFSP.rm(full, { recursive: true, force: true });
    }
  } catch {
    // Missing stage root is fine.
  }
}

/**
 * Spawns the detached native macOS update helper to atomically swap the verified staged bundle
 * after `oldPid` exits, keeping visible progress across exit/relaunch when requested.
 */
export function spawnMacFastApplyHelper(input: {
  readonly helperPath: string;
  readonly sessionPath: string;
  readonly targetAppPath: string;
  readonly stagedAppPath: string;
  readonly expectedVersion: string;
  readonly oldPid: number;
  readonly rollbackRecordPath: string;
  readonly logDir?: string;
  readonly allowUnsigned?: boolean;
  readonly noUi?: boolean;
}): number | undefined {
  try {
    NodeFS.accessSync(input.helperPath, NodeFS.constants.X_OK);
    const args = [
      "apply",
      "--session",
      input.sessionPath,
      "--target-app",
      input.targetAppPath,
      "--staged-app",
      input.stagedAppPath,
      "--expected-version",
      input.expectedVersion,
      "--old-pid",
      String(input.oldPid),
      "--reference-app",
      input.targetAppPath,
      "--rollback-record",
      input.rollbackRecordPath,
      ...(input.logDir ? ["--log-dir", input.logDir] : []),
      ...(input.allowUnsigned ? ["--allow-unsigned"] : []),
      ...(input.noUi ? ["--no-ui"] : []),
    ];
    const child = NodeChildProcess.spawn(input.helperPath, args, {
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
 * Spawns the detached native macOS helper in progress-only mode so Squirrel.Mac fallback installs
 * and post-exit reopens retain a durable native progress and recovery window after Electron exits.
 */
export function spawnMacFallbackProgressHelper(input: {
  readonly helperPath: string;
  readonly sessionPath: string;
  readonly fallbackAppPath: string | null;
  readonly logDir?: string;
  readonly noUi?: boolean;
}): number | undefined {
  try {
    NodeFS.accessSync(input.helperPath, NodeFS.constants.X_OK);
    const args = [
      "progress",
      "--session",
      input.sessionPath,
      ...(input.fallbackAppPath ? ["--fallback-app", input.fallbackAppPath] : []),
      ...(input.logDir ? ["--log-dir", input.logDir] : []),
      ...(input.noUi ? ["--no-ui"] : []),
    ];
    const child = NodeChildProcess.spawn(input.helperPath, args, {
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
 * Removes the previous `.app` backup once the newly installed version proves healthy.
 */
export async function cleanupVerifiedMacBackup(
  baseDir: string,
  runningVersion: string,
): Promise<void> {
  const recordPath = macRollbackRecordPath(baseDir);
  try {
    const raw = await NodeFSP.readFile(recordPath, "utf8");
    const decoded = decodeRollbackRecord(raw);
    if (decoded._tag === "None") {
      await NodeFSP.rm(recordPath, { force: true });
      return;
    }
    if (decoded.value.targetVersion === runningVersion) {
      await NodeFSP.rm(decoded.value.backupAppPath, { recursive: true, force: true });
      await NodeFSP.rm(recordPath, { force: true });
    }
  } catch {
    // No rollback backup present.
  }
}
