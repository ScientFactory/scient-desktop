// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A checked download unpacked into the state folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamConsumers from "node:stream/consumers";
import * as Yauzl from "yauzl";

import type { CatalogExtension } from "./catalog.ts";

const MAX_FILES = 2_000;
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;

/**
 * Windows refuses to move or delete what is open, as a scanner's file may be for a moment. Two
 * seconds in all: Node's own `maxRetries` starts again in every folder, and can take minutes.
 */
async function patiently<A>(work: () => Promise<A>): Promise<A> {
  for (let left = 20; ; left--)
    try {
      return await work();
    } catch (error) {
      const { code = "" } = error as NodeJS.ErrnoException;
      if (left === 0 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
const moveFolder = (from: string, to: string) => patiently(() => NodeFSP.rename(from, to));
const deleteFolder = (folder: string) =>
  patiently(() => NodeFSP.rm(folder, { recursive: true, force: true }));

/** Whole or not at all: a database Chromium still has open would be broken by losing some files. */
export async function removeFolder(folder: string) {
  const aside = `${folder}.removed`;
  await deleteFolder(aside);
  const found = await moveFolder(folder, aside).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (found) await deleteFolder(aside);
}

const entry = (root: string, extension: CatalogExtension) =>
  NodePath.join(root, extension.id, extension.version);

/** Its folder once it is unpacked and checked, or undefined. */
export async function installedPackage(root: string, extension: CatalogExtension) {
  const folder = entry(root, extension);
  const present = await NodeFSP.access(NodePath.join(folder, "manifest.json")).then(
    () => true,
    () => false,
  );
  return present ? folder : undefined;
}

export const deletePackage = (root: string, extension: CatalogExtension) =>
  removeFolder(NodePath.join(root, extension.id));

/** Every file of a zip, refused whole if one would land outside its folder. */
async function readZip(archive: Buffer) {
  const zip = await new Promise<Yauzl.ZipFile>((resolve, reject) =>
    Yauzl.fromBuffer(archive, { lazyEntries: true }, (error, opened) =>
      opened ? resolve(opened) : reject(error ?? new Error("Unreadable package")),
    ),
  );
  const files = new Map<string, Buffer>();
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", resolve);
    zip.on("entry", (item: Yauzl.Entry) => {
      // yauzl itself refuses absolute names, "..", and backslashes.
      if (item.fileName.endsWith("/")) return zip.readEntry();
      bytes += item.uncompressedSize;
      if (files.size >= MAX_FILES || bytes > MAX_UNPACKED_BYTES)
        return reject(new Error("The package is too large"));
      zip.openReadStream(item, (error, stream) => {
        if (!stream) return reject(error ?? new Error("Unreadable package"));
        NodeStreamConsumers.buffer(stream).then((content) => {
          files.set(item.fileName, content);
          zip.readEntry();
        }, reject);
      });
    });
    zip.readEntry();
  });
  return files;
}

const sameSet = (value: unknown, allowed: ReadonlyArray<string>) =>
  JSON.stringify([...(Array.isArray(value) ? value : [])].sort()) ===
  JSON.stringify([...allowed].sort());

/** The package's manifest with its store identity, or a refusal if it isn't the one pinned. */
export function checkedManifest(extension: CatalogExtension, raw: string): string {
  const manifest = JSON.parse(raw) as Record<string, unknown>;
  if (
    manifest.version !== extension.version ||
    !sameSet(manifest.permissions, extension.permissions) ||
    !sameSet(manifest.optional_permissions, extension.optionalPermissions) ||
    !sameSet(manifest.host_permissions, extension.hosts) ||
    !sameSet(manifest.optional_host_permissions, [])
  )
    throw new Error("The package is not the one Scient checked");
  return JSON.stringify({ ...manifest, key: extension.key }, null, 2);
}

/** Downloads, checks and unpacks the pinned package, in place of any copy or version. */
export async function installPackage(
  root: string,
  extension: CatalogExtension,
  download: (url: string) => Promise<Response>,
): Promise<string> {
  const response = await download(extension.package.url);
  if (!response.ok) throw new Error(`The package answered ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > extension.package.bytes)
    throw new Error("The package is not the one Scient checked");
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
  if (digest !== extension.package.sha256)
    throw new Error("The package is not the one Scient checked");
  const files = await readZip(archive);
  const manifest = files.get("manifest.json");
  if (!manifest) throw new Error("The package has no manifest");
  files.set("manifest.json", Buffer.from(checkedManifest(extension, manifest.toString("utf8"))));

  const folder = entry(root, extension);
  await NodeFSP.mkdir(NodePath.dirname(folder), { recursive: true });
  const staging = await NodeFSP.mkdtemp(`${folder}.`);
  try {
    for (const [name, content] of files) {
      const target = NodePath.join(staging, name);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, content);
    }
    await deleteFolder(folder);
    await moveFolder(staging, folder);
  } catch (error) {
    await deleteFolder(staging).catch(() => undefined);
    throw error;
  }
  const versions = NodePath.dirname(folder);
  for (const name of await NodeFSP.readdir(versions))
    if (name !== extension.version)
      await NodeFSP.rm(NodePath.join(versions, name), { recursive: true, force: true }).catch(
        () => undefined,
      );
  return folder;
}
