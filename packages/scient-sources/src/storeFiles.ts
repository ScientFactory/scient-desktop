// oxlint-disable effecttsgo/node-builtin-import -- Shared filesystem rules of the project and library stores.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

export function assertSafeIdentifier(value: string, label: string): void {
  if (!SAFE_IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`${label} is not a safe portable identifier.`);
  }
}

/** `id` itself as a file name when it is a safe identifier, else a hash of it. */
export function safeFileName(id: string): string {
  return SAFE_IDENTIFIER_PATTERN.test(id)
    ? id
    : `id-${NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
}

export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** A slash-separated path under `base`, in this platform's form. */
export const absolute = (base: string, relative: string) =>
  NodePath.join(base, ...relative.split("/"));

/** The file's SHA-256, or null when it is not there. */
export async function hashFile(filePath: string): Promise<string | null> {
  const hash = NodeCrypto.createHash("sha256");
  try {
    for await (const chunk of NodeFS.createReadStream(filePath)) hash.update(chunk as Buffer);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return null;
    throw error;
  }
  return hash.digest("hex");
}

export type JsonObject = Readonly<Record<string, unknown>>;

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields of a JSON object that this version does not know, kept as they were. */
export function extraFields(value: unknown, known: ReadonlyArray<string>): JsonObject {
  if (!isJsonObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.includes(key)));
}

export function sortedExtra(extra: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.keys(extra)
      .toSorted()
      .map((key) => [key, extra[key]]),
  );
}

function boundedJson(value: unknown, maximumBytes: number, label: string): string {
  const serialized = formatJson(value);
  if (Buffer.byteLength(serialized, "utf8") > maximumBytes) {
    throw new Error(`${label} exceeds the safe size limit.`);
  }
  return serialized;
}

export async function snapshot(
  filePath: string,
): Promise<"missing" | "file" | "directory" | "unsafe"> {
  try {
    const value = await NodeFSP.lstat(filePath);
    if (value.isSymbolicLink()) return "unsafe";
    if (value.isFile()) return "file";
    if (value.isDirectory()) return "directory";
    return "unsafe";
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return "missing";
    throw error;
  }
}

/** Whether anything is at the path, a link or folder included. */
export async function pathExists(filePath: string): Promise<boolean> {
  return (await snapshot(filePath)) !== "missing";
}

export async function readBoundedJson<S extends Schema.ConstraintDecoder<unknown>>(
  filePath: string,
  maximumBytes: number,
  schema: S,
): Promise<S["Type"]> {
  const stats = await NodeFSP.lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`${NodePath.basename(filePath)} is not a safe regular file.`);
  }
  if (stats.size > maximumBytes) {
    throw new Error(`${NodePath.basename(filePath)} exceeds the safe size limit.`);
  }
  const value: unknown = JSON.parse(await NodeFSP.readFile(filePath, "utf8"));
  return Schema.decodeUnknownSync(schema)(value);
}

export async function ensureDirectory(filePath: string): Promise<void> {
  await NodeFSP.mkdir(filePath, { recursive: true });
  if ((await snapshot(filePath)) !== "directory") {
    throw new Error(`${NodePath.basename(filePath)} is not a safe directory.`);
  }
}

/**
 * Replaces a file with new contents so a reader sees the old file or the new one, never a part:
 * written beside it, flushed, then renamed over it. The folder must exist and be safe.
 */
export async function replaceFileAtomically(
  filePath: string,
  contents: string | Uint8Array,
): Promise<void> {
  const temporaryPath = `${filePath}.tmp-${NodeCrypto.randomUUID()}`;
  let handle: NodeFSP.FileHandle | null = null;
  try {
    handle = await NodeFSP.open(temporaryPath, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await NodeFSP.rename(temporaryPath, filePath);
  } finally {
    await handle?.close();
    await NodeFSP.rm(temporaryPath, { force: true });
  }
}

export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  maximumBytes: number,
): Promise<void> {
  const serialized = boundedJson(value, maximumBytes, NodePath.basename(filePath));
  await ensureDirectory(NodePath.dirname(filePath));
  await replaceFileAtomically(filePath, serialized);
}

export async function atomicCreateJson(
  filePath: string,
  value: unknown,
  maximumBytes: number,
): Promise<boolean> {
  const serialized = boundedJson(value, maximumBytes, NodePath.basename(filePath));
  await ensureDirectory(NodePath.dirname(filePath));
  const temporaryPath = `${filePath}.tmp-${NodeCrypto.randomUUID()}`;
  let handle: NodeFSP.FileHandle | null = null;
  try {
    handle = await NodeFSP.open(temporaryPath, "wx", 0o600);
    await handle.writeFile(serialized, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    return await linkOrCopyExclusive(temporaryPath, filePath);
  } finally {
    await handle?.close();
    await NodeFSP.rm(temporaryPath, { force: true });
  }
}

/**
 * Creates `target` with `source`'s bytes unless it exists (false): a hard link, or an exclusive
 * copy where the file system cannot link.
 */
export async function linkOrCopyExclusive(source: string, target: string): Promise<boolean> {
  try {
    await NodeFSP.link(source, target);
    return true;
  } catch (error) {
    if (isNodeError(error, "EEXIST")) return false;
    if (!isNodeError(error, "EPERM") && !isNodeError(error, "ENOTSUP")) throw error;
    try {
      await NodeFSP.copyFile(source, target, NodeFSP.constants.COPYFILE_EXCL);
      return true;
    } catch (copyError) {
      if (isNodeError(copyError, "EEXIST")) return false;
      throw copyError;
    }
  }
}

/**
 * Sorted keys at every level, so equal content compares equal whatever order wrote it. Join
 * fingerprints are hashes of it, kept in Libraries: its bytes must not change.
 */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
