// oxlint-disable effecttsgo/node-builtin-import -- Electron's packaged Node preload runs before Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface WindowsCacheEntry {
  readonly source: string;
  readonly key: string;
  readonly digest: string | undefined;
}

// Older format-1 bundles do not carry build-time fingerprints. An installer can replace the
// bytecode without changing the manifest, which names only the module and its path-based key.
function legacyFingerprint(source: string) {
  const stat = NodeFS.statSync(source, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

function readReceipt(file: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  } catch {
    // First launch, an older installation, or a damaged cache. Seed from resources again.
  }
  return {};
}

function unlinkIfPresent(path: string) {
  try {
    NodeFS.unlinkSync(path);
  } catch (error) {
    // The desktop and CLI can seed the same installation concurrently.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * A Windows hard link keeps the old inode alive across an in-place update. Node can also replace
 * a rejected entry with a regular file. Track what was seeded, not what Node left behind: keep
 * those replacements until the corresponding shipped bytes change. Stay in Node's existing
 * per-installation, per-engine directory so runtime-only entries and normal pruning still work.
 */
export function seedWindowsCache(active: string, entries: readonly WindowsCacheEntry[]): void {
  const receiptName = ".scient-prepared.json";
  const receipt = NodePath.join(active, receiptName);
  const files = new Set(
    NodeFS.readdirSync(active, { withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => file.name),
  );
  const previous = files.has(receiptName) ? readReceipt(receipt) : {};
  const next: Record<string, string> = {};
  let suffix: string | undefined;
  let copy = false;
  let stagedLinks = false;
  for (const { source, key, digest } of entries) {
    const fingerprint = digest ?? legacyFingerprint(source);
    next[key] = fingerprint;
    if (previous[key] === fingerprint && files.has(key)) continue;
    // An interrupted update followed by a rollback must not trust the old receipt either.
    if (!suffix) {
      suffix = `.${NodeCrypto.randomUUID()}.tmp`;
      if (files.has(receiptName)) unlinkIfPresent(receipt);
    }
    // Neither copies nor receipt writes may truncate through an old link into signed resources.
    const destination = NodePath.join(active, key);
    if (files.has(key) && previous[key] === undefined) {
      // A pre-receipt launch (or interrupted seed) may already have linked this exact file.
      const existing = NodeFS.lstatSync(destination, { bigint: true });
      if (existing.nlink > 1n && existing.ino !== 0n) {
        const shipped = NodeFS.statSync(source, { bigint: true });
        if (existing.dev === shipped.dev && existing.ino === shipped.ino) continue;
      }
    }
    const temporary = destination + suffix;
    if (!copy) {
      try {
        // A new hard link is already atomic. Stage replacements and copies beside the target.
        if (!files.has(key)) {
          NodeFS.linkSync(source, destination);
          continue;
        }
        NodeFS.linkSync(source, temporary);
        stagedLinks = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // A competing launch published the entry after the directory listing. Never follow a link.
        if (code === "EEXIST" && !files.has(key) && NodeFS.lstatSync(destination).isFile())
          continue;
        // TEMP may be on another volume, or permissions / the link count may rule out linking.
        if (
          code !== "EXDEV" &&
          code !== "EPERM" &&
          code !== "EACCES" &&
          code !== "EMLINK" &&
          code !== "ENOTSUP" &&
          code !== "ENOSYS"
        )
          throw error;
        copy = true;
      }
    }
    try {
      if (copy) NodeFS.copyFileSync(source, temporary, NodeFS.constants.COPYFILE_EXCL);
      NodeFS.renameSync(temporary, destination);
    } catch (error) {
      unlinkIfPresent(temporary);
      throw error;
    }
  }
  // Concurrent replacements onto the very same inode can make rename a no-op. One listing
  // for the batch avoids a synchronous probe after every successful replacement.
  if (stagedLinks && suffix) {
    for (const name of NodeFS.readdirSync(active)) {
      if (name.endsWith(suffix)) unlinkIfPresent(NodePath.join(active, name));
    }
  }
  // Retire old chunk names, never unrelated entries that Node compiled at runtime.
  for (const key of Object.keys(previous)) {
    if (!/^[a-f0-9]{8}$/.test(key) || Object.hasOwn(next, key)) continue;
    if (files.has(key)) unlinkIfPresent(NodePath.join(active, key));
    suffix ??= `.${NodeCrypto.randomUUID()}.tmp`;
  }
  if (suffix) {
    // Publish only after every entry succeeded, so a partial seed is retried on the next launch.
    const temporary = receipt + suffix;
    try {
      NodeFS.writeFileSync(temporary, JSON.stringify(next), { flag: "wx" });
      NodeFS.renameSync(temporary, receipt);
    } catch (error) {
      unlinkIfPresent(temporary);
      throw error;
    }
  }
}
