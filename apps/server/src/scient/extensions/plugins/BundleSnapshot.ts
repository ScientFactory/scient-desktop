// oxlint-disable effecttsgo/node-builtin-import -- Bundle snapshots are a Node filesystem boundary, like skill releases.
/**
 * Path checks are not race-free containment: an intermediate directory can be swapped/restored
 * around a child read; closing that window needs openat/no-follow traversal. Bound reads and
 * validate descriptor identity/size/times, not inode alone (it can be reused). Directory times may
 * change benignly.
 */
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { digestReleaseFiles } from "@scientfactory/scient-skills";
import * as Schema from "effect/Schema";

export interface BundleFile {
  readonly relativePath: string;
  readonly bytes: Uint8Array;
  /** Any execute bit was set: plugin servers and hooks are programs and must stay runnable. */
  readonly executable?: boolean;
}

export interface BundleSnapshot {
  /** Verified directories, including empty working directories that have no file entries. */
  readonly directories: ReadonlyArray<string>;
  readonly files: ReadonlyArray<BundleFile>;
  readonly digest: string;
  /** Links the snapshot leaves out, with `links: "inside"`. */
  readonly leftOutLinks: ReadonlyArray<LeftOutLink>;
}

export interface LeftOutLink {
  readonly path: string;
  /** It leads out of the bundle, to nothing, or back to a folder that holds it. */
  readonly reason: "outside" | "broken" | "loop";
}

export interface BundleLimits {
  /** Every directory entry seen, including directories and ignored names. */
  readonly entries: number;
  readonly files: number;
  readonly bytes: number;
  readonly fileBytes: number;
  readonly depth: number;
}

export const DEFAULT_BUNDLE_LIMITS: BundleLimits = {
  entries: 2_000,
  files: 1_000,
  bytes: 20 * 1024 * 1024,
  fileBytes: 5 * 1024 * 1024,
  depth: 16,
};

/**
 * Agent Plugins packages may carry their own programs (servers, hooks), so they get the folder
 * limits local connectors already have rather than the data-only bundle limits.
 */
export const AGENT_PLUGIN_BUNDLE_LIMITS: BundleLimits = {
  entries: 25_000,
  files: 20_000,
  bytes: 200 * 1024 * 1024,
  fileBytes: 100 * 1024 * 1024,
  depth: 32,
};

export interface SnapshotOptions {
  readonly signal?: AbortSignal;
  readonly limits?: BundleLimits;
  /** Read only the entries (and the folders' contents) this admits; skip the rest unread. */
  readonly include?: (relativePath: string) => boolean;
  /** Read version-control and Finder metadata too, to tell whether a tree holds anything more. */
  readonly everyEntry?: boolean;
  /**
   * `inside` takes a link that resolves within the bundle as a copy of what it points to, and
   * leaves out any other without reading its target. By default a link refuses the bundle.
   */
  readonly links?: "refuse" | "inside";
  /**
   * Test seam: runs after the requested root was checked and before it is
   * canonicalized ("root"), and just before a directory is verified and listed
   * or a file is opened.
   */
  readonly beforeRead?: (
    relativePath: string,
    kind: "root" | "directory" | "file",
  ) => Promise<void>;
}

export class BundleRejected extends Schema.TaggedError<BundleRejected>()("BundleRejected", {
  message: Schema.String,
}) {}

/** Version-control and Finder metadata never belong to a bundle snapshot. */
const IGNORED_ENTRY_NAMES: Readonly<Record<string, true>> = { ".git": true, ".DS_Store": true };
const READ_CHUNK_BYTES = 64 * 1024;
const OPEN_FLAGS =
  NodeFS.constants.O_RDONLY |
  (NodeFS.constants.O_NOFOLLOW ?? 0) |
  (NodeFS.constants.O_NONBLOCK ?? 0);

export const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export const isNodeError = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

interface Identity {
  readonly dev: number;
  readonly ino: number;
}

const identityOf = (stat: NodeFS.Stats): Identity => ({ dev: stat.dev, ino: stat.ino });

const sameIdentity = (left: Identity, right: Identity): boolean =>
  left.dev === right.dev && left.ino === right.ino;

export async function snapshotBundle(
  root: string,
  options: SnapshotOptions = {},
): Promise<BundleSnapshot> {
  const limits = options.limits ?? DEFAULT_BUNDLE_LIMITS;
  const checkAborted = () => {
    if (options.signal?.aborted)
      throw new BundleRejected({ message: "Reading the bundle was cancelled." });
  };
  let requestedStat;
  try {
    requestedStat = await NodeFSP.lstat(root);
  } catch (error) {
    if (isNodeError(error, "ENOENT"))
      throw new BundleRejected({ message: "No directory exists at that path." });
    throw error;
  }
  if (requestedStat.isSymbolicLink() || !requestedStat.isDirectory()) {
    throw new BundleRejected({
      message: "The plugin path must be a real directory, not a link or a file.",
    });
  }
  const rootIdentity = identityOf(requestedStat);
  await options.beforeRead?.("", "root");
  const rootPath = await NodeFSP.realpath(root);
  const files: BundleFile[] = [];
  const directories: string[] = [];
  const leftOutLinks: LeftOutLink[] = [];
  let entryCount = 0;
  let totalBytes = 0;

  const describe = (relativePath: string) =>
    relativePath === "" ? "The bundle root" : `'${relativePath}'`;

  /** The directory is a real directory at exactly its expected path, with the expected inode. */
  async function verifyDirectory(
    absolutePath: string,
    relativePath: string,
    expected: Identity | undefined,
  ): Promise<Identity> {
    let stat;
    try {
      stat = await NodeFSP.lstat(absolutePath);
    } catch {
      throw new BundleRejected({
        message: `${describe(relativePath)} disappeared while the bundle was read.`,
      });
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BundleRejected({ message: `${describe(relativePath)} is not a real directory.` });
    }
    if (expected !== undefined && !sameIdentity(stat, expected)) {
      throw new BundleRejected({
        message: `${describe(relativePath)} changed while the bundle was read.`,
      });
    }
    if ((await NodeFSP.realpath(absolutePath)) !== absolutePath) {
      throw new BundleRejected({
        message: `${describe(relativePath)} resolves outside the bundle.`,
      });
    }
    return identityOf(stat);
  }

  async function readFile(
    absolutePath: string,
    relativePath: string,
    listed: NodeFS.Stats,
  ): Promise<Uint8Array> {
    if (listed.nlink > 1) {
      throw new BundleRejected({
        message: `Bundle file '${relativePath}' is a hard link; copy it instead.`,
      });
    }
    if (listed.size > limits.fileBytes) {
      throw new BundleRejected({
        message: `Bundle file '${relativePath}' exceeds the per-file limit.`,
      });
    }
    await options.beforeRead?.(relativePath, "file");
    let handle;
    try {
      handle = await NodeFSP.open(absolutePath, OPEN_FLAGS);
    } catch (error) {
      throw new BundleRejected({
        message: isNodeError(error, "ELOOP")
          ? `Bundle entry '${relativePath}' is a symbolic link.`
          : `Bundle file '${relativePath}' could not be opened.`,
      });
    }
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) {
        throw new BundleRejected({
          message: `Bundle entry '${relativePath}' is not a regular file.`,
        });
      }
      if (
        !sameIdentity(opened, listed) ||
        opened.size !== listed.size ||
        opened.mtimeMs !== listed.mtimeMs ||
        opened.ctimeMs !== listed.ctimeMs
      ) {
        throw new BundleRejected({
          message: `Bundle file '${relativePath}' changed while the bundle was read.`,
        });
      }
      if (opened.nlink > 1) {
        throw new BundleRejected({
          message: `Bundle file '${relativePath}' is a hard link; copy it instead.`,
        });
      }
      const budget = Math.min(limits.fileBytes, limits.bytes - totalBytes);
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        checkAborted();
        const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
        const { bytesRead } = await handle.read(chunk, 0, READ_CHUNK_BYTES, null);
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > budget) {
          throw new BundleRejected({
            message:
              size > limits.fileBytes
                ? `Bundle file '${relativePath}' exceeds the per-file limit.`
                : "The bundle exceeds the total size limit.",
          });
        }
        chunks.push(chunk.subarray(0, bytesRead));
      }
      return new Uint8Array(Buffer.concat(chunks, size));
    } finally {
      await handle.close();
    }
  }

  /** Where a link leads, when that is within the bundle and not a folder being read now. */
  async function resolveLink(
    absolutePath: string,
    open: ReadonlyArray<string>,
  ): Promise<
    | { readonly path: string; readonly stat: NodeFS.Stats }
    | { readonly reason: LeftOutLink["reason"] }
  > {
    let path;
    try {
      path = await NodeFSP.realpath(absolutePath);
    } catch (error) {
      return { reason: isNodeError(error, "ELOOP") ? "loop" : "broken" };
    }
    const inside = NodePath.relative(rootPath, path);
    if (inside === "") return { reason: "loop" };
    if (inside === ".." || inside.startsWith(`..${NodePath.sep}`) || NodePath.isAbsolute(inside))
      return { reason: "outside" };
    if (open.includes(path)) return { reason: "loop" };
    try {
      return { path, stat: await NodeFSP.lstat(path) };
    } catch {
      return { reason: "broken" };
    }
  }

  async function walk(
    directoryPath: string,
    prefix: string,
    depth: number,
    identity: Identity | undefined,
    /** The folders being read, outermost first: a link back to one would never end. */
    parents: ReadonlyArray<string>,
  ): Promise<void> {
    const open = [...parents, directoryPath];
    checkAborted();
    if (depth > limits.depth) {
      throw new BundleRejected({
        message: `The bundle nests directories deeper than ${limits.depth}.`,
      });
    }
    await options.beforeRead?.(prefix, "directory");
    const verified = await verifyDirectory(directoryPath, prefix, identity);
    const names: string[] = [];
    const directory = await NodeFSP.opendir(directoryPath);
    try {
      for (let entry = await directory.read(); entry !== null; entry = await directory.read()) {
        checkAborted();
        entryCount += 1;
        if (entryCount > limits.entries) {
          throw new BundleRejected({
            message: `The bundle contains more than ${limits.entries} entries.`,
          });
        }
        names.push(entry.name);
      }
    } finally {
      await directory.close();
    }
    await verifyDirectory(directoryPath, prefix, verified);

    for (const name of names.sort(compareStrings)) {
      checkAborted();
      if (options.everyEntry !== true && IGNORED_ENTRY_NAMES[name] === true) continue;
      const relativePath = prefix === "" ? name : `${prefix}/${name}`;
      if (options.include !== undefined && !options.include(relativePath)) continue;
      if (name.includes("\\")) {
        throw new BundleRejected({
          message: `Bundle entry '${relativePath}' must use a portable file name.`,
        });
      }
      let absolutePath = NodePath.join(directoryPath, name);
      let stat;
      try {
        stat = await NodeFSP.lstat(absolutePath);
      } catch {
        throw new BundleRejected({
          message: `Bundle entry '${relativePath}' disappeared while it was read.`,
        });
      }
      if (stat.isSymbolicLink()) {
        if (options.links !== "inside")
          throw new BundleRejected({
            message: `Bundle entry '${relativePath}' is a symbolic link.`,
          });
        const target = await resolveLink(absolutePath, open);
        if ("reason" in target) {
          leftOutLinks.push({ path: relativePath, reason: target.reason });
          continue;
        }
        // From here it is read where it really is, with the same checks as any other entry.
        ({ path: absolutePath, stat } = target);
      }
      if (stat.isDirectory()) {
        directories.push(relativePath);
        await walk(absolutePath, relativePath, depth + 1, identityOf(stat), open);
        continue;
      }
      if (!stat.isFile()) {
        throw new BundleRejected({
          message: `Bundle entry '${relativePath}' is not a regular file.`,
        });
      }
      if (files.length >= limits.files) {
        throw new BundleRejected({
          message: `The bundle contains more than ${limits.files} files.`,
        });
      }
      const bytes = await readFile(absolutePath, relativePath, stat);
      // The parent is still the directory that was listed. This does not rule
      // out the swap-and-restore window described in the module header.
      await verifyDirectory(directoryPath, prefix, verified);
      totalBytes += bytes.byteLength;
      files.push({
        relativePath,
        bytes,
        ...((stat.mode & 0o111) !== 0 ? { executable: true } : {}),
      });
    }
  }

  // The canonical root must be the directory that was checked, not one swapped in.
  await walk(rootPath, "", 0, rootIdentity, []);
  let finalRoot;
  try {
    finalRoot = await NodeFSP.lstat(root);
  } catch {
    throw new BundleRejected({ message: "The bundle root disappeared while the bundle was read." });
  }
  if (finalRoot.isSymbolicLink() || !sameIdentity(finalRoot, rootIdentity)) {
    throw new BundleRejected({ message: "The bundle root changed while the bundle was read." });
  }
  files.sort((left, right) => compareStrings(left.relativePath, right.relativePath));
  return { directories, files, digest: digestReleaseFiles(files), leftOutLinks };
}
