// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-console -- This package is the reviewed Node process and filesystem boundary for app-private provider runtimes.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

/**
 * This process instance. A lock carrying this process's pid but another id
 * was left by an earlier process that happened to get the same pid, so it is
 * stale. Immutable: it identifies the process, it does not track any lock.
 */
const PROCESS_INSTANCE_ID = NodeCrypto.randomUUID();

/**
 * Tokens of the locks this process holds right now. This process never judges
 * its own locks by age: after a system sleep the monotonic heartbeat timer
 * lags the wall-clock mtime, so a lock it still holds can look overdue.
 */
const heldTokens = new Set<string>();

/** An undecodable lock younger than this may still be being written. */
const UNREADABLE_LOCK_GRACE_MS = 10_000;
const MAX_ACQUIRE_ATTEMPTS = 4;

/** How often an owner refreshes its lock file's mtime while it holds the lock. */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
interface ManagedRuntimeMutationLockRecord {
  // Unchanged so older builds still decode (and honor) heartbeat locks.
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly processId: string;
  readonly token: string;
  /** Absent in locks written by builds that predate the heartbeat. */
  readonly heartbeatIntervalMs?: number;
  /** OS process start identity; a PID alone can be reused after a crash. */
  readonly ownerStartedAt?: string;
}

export interface ManagedRuntimeMutationLock {
  /**
   * Aborted, with a `ManagedRuntimeMutationLockLostError`, once the heartbeat
   * finds that another owner has taken the lock over. The operation holding
   * the lock must stop: it no longer excludes anyone.
   */
  readonly signal: AbortSignal;
  /**
   * Stops the heartbeat, then removes the lock file only while it still
   * carries this owner's token. Never rejects, so it is safe in `finally`: a
   * lock it cannot remove is logged, and is reclaimed as stale later.
   */
  readonly release: () => Promise<void>;
}

/** Another owner took over a lock whose heartbeat looked overdue. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- @scientfactory/provider-runtime has no Effect runtime; callers catch it as a native error.
export class ManagedRuntimeMutationLockLostError extends Error {
  constructor() {
    super("Another owner took over the managed runtime mutation lock.");
    this.name = "ManagedRuntimeMutationLockLostError";
  }
}

export interface ManagedRuntimeMutationLockOptions {
  /** Overrides the heartbeat interval; the stale bound scales with it. */
  readonly heartbeatIntervalMs?: number;
}

const errorCode = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;

function decodeLock(raw: string): ManagedRuntimeMutationLockRecord | undefined {
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      value?.schemaVersion !== 1 ||
      typeof value.pid !== "number" ||
      !Number.isSafeInteger(value.pid) ||
      value.pid <= 0 ||
      typeof value.processId !== "string" ||
      typeof value.token !== "string" ||
      value.token.length === 0
    ) {
      return undefined;
    }
    const { heartbeatIntervalMs, ownerStartedAt, ...record } = value;
    // An unusable interval is treated like a legacy lock rather than as
    // unreadable, which would expire after only the short unreadable grace.
    const parsed = (typeof heartbeatIntervalMs === "number" &&
    Number.isSafeInteger(heartbeatIntervalMs) &&
    heartbeatIntervalMs > 0
      ? { ...record, heartbeatIntervalMs }
      : record) as unknown as ManagedRuntimeMutationLockRecord;
    return {
      ...parsed,
      ...(typeof ownerStartedAt === "string" && ownerStartedAt.length > 0
        ? { ownerStartedAt }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/** `kill(pid, 0)` semantics: EPERM means the process exists under another user. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return errorCode(cause) === "EPERM";
  }
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
/** Unknown identities fail closed: a live PID is never reclaimed on a failed probe. */
async function processStartIdentity(pid: number): Promise<string | undefined> {
  try {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- This Promise-based OS lock boundary has no Effect runtime.
    if (NodeOS.platform() === "win32") {
      const { stdout } = await execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
        ],
        { timeout: 3_000, windowsHide: true },
      );
      const ticks = stdout.trim();
      return /^\d+$/u.test(ticks) ? `windows:${ticks}` : undefined;
    }
    const { stdout } = await execFile("ps", ["-o", "lstart=", "-p", String(pid)], {
      timeout: 3_000,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    const started = stdout.trim().replace(/\s+/gu, " ");
    return started.length > 0 ? `ps:${started}` : undefined;
  } catch {
    return undefined;
  }
}

// Share the probe across contenders without starting ps or PowerShell on module import.
let ownStart: Promise<string | undefined> | undefined;
let retryIdentityAt = Infinity;
function ownStartIdentity(reason: "prepare" | "acquire" = "acquire") {
  if (ownStart && Date.now() < retryIdentityAt) return ownStart;
  retryIdentityAt = Infinity;
  ownStart = processStartIdentity(process.pid).then((identity) => {
    // A stalled startup can time out the speculative probe. Let the next lock retry,
    // but avoid repeatedly waiting for an unavailable OS command during reconciliation.
    if (identity === undefined) retryIdentityAt = reason === "prepare" ? 0 : Date.now() + 60_000;
    return identity;
  });
  return ownStart;
}

/** Start the process probe early when startup will reconcile managed runtimes. */
export function prepareManagedRuntimeLockIdentity(): void {
  void ownStartIdentity("prepare");
}

async function isReusedPid(pid: number, ownerStartedAt: string | undefined): Promise<boolean> {
  if (!ownerStartedAt) return false;
  const actual = await processStartIdentity(pid);
  return actual !== undefined && actual !== ownerStartedAt;
}

interface ObservedLock {
  readonly raw: string;
  readonly mtimeMs: number;
  /** Tells apart two locks with the same contents, such as two unreadable ones. */
  readonly ino: number;
}

const isSameLock = (left: ObservedLock | undefined, right: ObservedLock) =>
  left?.raw === right.raw && left.ino === right.ino;

/**
 * Read a file's contents and its last heartbeat (mtime) from the same
 * handle, so a file replaced mid-read never pairs one owner with another's age.
 */
async function readLock(lockPath: string): Promise<ObservedLock | undefined> {
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(lockPath, "r");
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const [raw, stat] = await Promise.all([handle.readFile("utf8"), handle.stat()]);
    return { raw, mtimeMs: stat.mtimeMs, ino: stat.ino };
  } finally {
    await handle.close();
  }
}

/**
 * Check token and touch mtime through one handle so replacement owners' locks cannot be touched or
 * absent locks recreated. Report ownership lost only with definitive evidence.
 */
async function refreshLock(lockPath: string, token: string): Promise<boolean> {
  // Absent (a removal renamed the root away) or unopenable: retry next beat.
  const handle = await NodeFSP.open(lockPath, "r+").catch(() => undefined);
  if (handle === undefined) return true;
  try {
    if (decodeLock(await handle.readFile("utf8"))?.token !== token) return false;
    const now = new Date();
    await handle.utimes(now, now);
    return true;
  } catch {
    return true;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Refresh the owner's lock every `intervalMs` until stopped or until the lock
 * is found to belong to someone else, which calls `onLost`. Beats never
 * overlap, and `stop` resolves only after any in-flight beat has settled, so
 * no refresh touches the path after release begins.
 */
function startHeartbeat(lockPath: string, token: string, intervalMs: number, onLost: () => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const schedule = () => {
    timer = setTimeout(() => {
      inFlight = refreshLock(lockPath, token).then((owned) => {
        if (!owned && !stopped) {
          stopped = true;
          onLost();
        }
        if (!stopped) schedule();
      });
    }, intervalMs);
    // The heartbeat must never keep the process alive on its own.
    timer.unref();
  };
  schedule();
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}

/**
 * Publish the complete record under `lockPath`, failing with EEXIST when it
 * is taken. A hard link is atomic and exclusive, so no reader can observe a
 * half-written lock. Filesystems without hard links fall back to an
 * exclusive create, whose brief empty window readers tolerate by age.
 */
async function publishLock(
  lockPath: string,
  record: ManagedRuntimeMutationLockRecord,
): Promise<ObservedLock> {
  const raw = `${JSON.stringify(record)}\n`;
  const temporary = `${lockPath}.${record.token}.tmp`;
  await NodeFSP.writeFile(temporary, raw, { mode: 0o600, flag: "wx" });
  try {
    await NodeFSP.link(temporary, lockPath);
    // A hard link shares the temporary file's inode.
    return { raw, mtimeMs: Date.now(), ino: (await NodeFSP.stat(temporary)).ino };
  } catch (cause) {
    const code = errorCode(cause);
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS" && code !== "EXDEV") {
      throw cause;
    }
    await NodeFSP.writeFile(lockPath, raw, { mode: 0o600, flag: "wx" });
    return { raw, mtimeMs: Date.now(), ino: (await NodeFSP.stat(lockPath)).ino };
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
}

interface TakeoverClaimRecord {
  readonly pid: number;
  readonly processId: string;
  readonly ownerStartedAt?: string;
}

/** A claim is reclaimable only after its contender exits. */
async function isStaleTakeoverClaim({ raw }: ObservedLock): Promise<boolean> {
  let claimant: TakeoverClaimRecord | undefined;
  try {
    claimant = JSON.parse(raw) as TakeoverClaimRecord;
  } catch {
    // Written with its contents in one call; empty only while being written.
    return false;
  }
  if (!claimant || !Number.isSafeInteger(claimant.pid) || typeof claimant.processId !== "string")
    return false;
  if (claimant.pid === process.pid) return claimant.processId !== PROCESS_INSTANCE_ID;
  return !isProcessAlive(claimant.pid) || isReusedPid(claimant.pid, claimant.ownerStartedAt);
}

/**
 * Every removal claims the exact observed lock file and rereads its path inside that claim. Publish
 * only to an empty path so stale takeover/release cannot remove a successor's lock.
 */
async function withTakeoverClaim(
  lockPath: string,
  target: ObservedLock,
  remove: () => Promise<void>,
  depth = 0,
): Promise<boolean> {
  if (depth >= 8) return false;
  const digest = NodeCrypto.createHash("sha256")
    .update(`${lockPath}\0${target.raw}\0${target.ino}`)
    .digest("hex");
  const claimPath = NodePath.join(NodePath.dirname(lockPath), `.mutation-claim-${digest}`);
  const ownerStartedAt = await ownStartIdentity();
  const claimant: ManagedRuntimeMutationLockRecord = {
    schemaVersion: 1,
    pid: process.pid,
    processId: PROCESS_INSTANCE_ID,
    token: NodeCrypto.randomUUID(),
    ...(ownerStartedAt ? { ownerStartedAt } : {}),
  };
  try {
    await publishLock(claimPath, claimant);
  } catch (cause) {
    if (errorCode(cause) !== "EEXIST") throw cause;
    const claim = await readLock(claimPath);
    // A contender that died inside its claim; the next attempt claims afresh.
    if (claim && (await isStaleTakeoverClaim(claim))) {
      await withTakeoverClaim(
        claimPath,
        claim,
        async () => {
          const current = await readLock(claimPath);
          if (current && isSameLock(current, claim) && (await isStaleTakeoverClaim(current))) {
            await removeLockFile(claimPath);
          }
        },
        depth + 1,
      );
    }
    return false;
  }
  try {
    await remove();
    return true;
  } finally {
    await NodeFSP.rm(claimPath, { force: true });
  }
}

async function removeLockFile(lockPath: string) {
  await NodeFSP.unlink(lockPath).catch((cause: unknown) => {
    if (errorCode(cause) !== "ENOENT") throw cause;
  });
}

/** Remove the observed lock if it is still at the path and still stale. */
async function removeStaleLock(lockPath: string, observed: ObservedLock) {
  await withTakeoverClaim(lockPath, observed, async () => {
    const current = await readLock(lockPath);
    if (current && isSameLock(current, observed) && !(await isHeldByLiveOwner(current))) {
      await removeLockFile(lockPath);
    }
  });
}

/**
 * A lock of this process is held exactly while its token is still held. A
 * lock of another process is held while that process is live. An overdue
 * heartbeat cannot distinguish a suspended owner from a reused pid. Favor
 * exclusive ownership over automatic recovery when that identity is unknown.
 */
async function isHeldByLiveOwner({ raw, mtimeMs }: ObservedLock): Promise<boolean> {
  const age = Date.now() - mtimeMs;
  const owner = decodeLock(raw);
  if (!owner) return age < UNREADABLE_LOCK_GRACE_MS;
  if (owner.processId === PROCESS_INSTANCE_ID) return heldTokens.has(owner.token);
  // An earlier process that happened to get this process's pid.
  if (owner.pid === process.pid) return false;
  return isProcessAlive(owner.pid) && !(await isReusedPid(owner.pid, owner.ownerStartedAt));
}

/**
 * Use filesystem ownership across runtime objects/processes. Reclaim only exited processes; honor
 * live PIDs with unknown identity even after overdue heartbeat, since stale time alone cannot prove
 * ownership ended.
 */
export async function tryAcquireManagedRuntimeMutationLock(
  lockPath: string,
  options: ManagedRuntimeMutationLockOptions = {},
): Promise<ManagedRuntimeMutationLock | undefined> {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const ownerStartedAt = await ownStartIdentity();
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
    const token = NodeCrypto.randomUUID();
    let published: ObservedLock;
    try {
      // Registered first, so a contender never sees the new lock as stale.
      heldTokens.add(token);
      published = await publishLock(lockPath, {
        schemaVersion: 1,
        pid: process.pid,
        processId: PROCESS_INSTANCE_ID,
        token,
        heartbeatIntervalMs,
        ...(ownerStartedAt ? { ownerStartedAt } : {}),
      });
    } catch (cause) {
      heldTokens.delete(token);
      if (errorCode(cause) !== "EEXIST") throw cause;
      const observed = await readLock(lockPath);
      if (observed === undefined) continue;
      if (await isHeldByLiveOwner(observed)) return undefined;
      await removeStaleLock(lockPath, observed);
      continue;
    }
    const lost = new AbortController();
    const heartbeat = startHeartbeat(lockPath, token, heartbeatIntervalMs, () =>
      lost.abort(new ManagedRuntimeMutationLockLostError()),
    );
    return {
      signal: lost.signal,
      release: async () => {
        try {
          await heartbeat.stop();
          await releaseManagedRuntimeMutationLock(lockPath, published);
        } catch (cause) {
          console.warn(`Scient could not release the managed runtime lock ${lockPath}.`, cause);
        } finally {
          heldTokens.delete(token);
        }
      },
    };
  }
  // Still contended after taking over stale locks: another owner is active.
  return undefined;
}

/**
 * Remove the owner's own lock file while it is still at the path. A removal
 * renames the whole root away with the lock inside it; a claim already held
 * on it means a contender judged it stale and is removing it.
 */
async function releaseManagedRuntimeMutationLock(lockPath: string, published: ObservedLock) {
  if (!isSameLock(await readLock(lockPath), published)) return;
  await withTakeoverClaim(lockPath, published, async () => {
    if (isSameLock(await readLock(lockPath), published)) await removeLockFile(lockPath);
  });
}
