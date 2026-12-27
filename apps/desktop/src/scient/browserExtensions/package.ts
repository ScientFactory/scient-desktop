// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A checked download unpacked into the state folder.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamConsumers from "node:stream/consumers";
import * as Yauzl from "yauzl";

import type { OpenedCrx } from "./crx.ts";
import { compareVersions } from "./store.ts";

/** Past any extension people use; a package that claims more is refused before it is unpacked. */
const MAX_FILES = 20_000;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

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

export interface InstalledPackage {
  readonly folder: string;
  readonly version: string;
  /** Its name as its default language gives it. */
  readonly name: string;
}

const VERSION = /^\d+(?:\.\d+){0,3}$/;
/** Beside each unpacked version, what Scient read from it once. */
const about = (folder: string) => `${folder}.json`;

/** The newest unpacked copy of an extension, or undefined. */
export async function installedPackage(
  root: string,
  id: string,
): Promise<InstalledPackage | undefined> {
  const versions = await NodeFSP.readdir(NodePath.join(root, id)).catch(() => [] as string[]);
  for (const version of versions
    .filter((name) => VERSION.test(name))
    .sort(compareVersions)
    .reverse()) {
    const folder = NodePath.join(root, id, version);
    try {
      await NodeFSP.access(NodePath.join(folder, "manifest.json"));
      const { name } = JSON.parse(await NodeFSP.readFile(about(folder), "utf8")) as {
        name: string;
      };
      return { folder, version, name };
    } catch {
      // Not a whole copy.
    }
  }
  return undefined;
}

export const deletePackage = (root: string, id: string) => removeFolder(NodePath.join(root, id));

/** Every copy but one version's: older ones, and what an interrupted unpacking left. */
export async function deleteOtherVersions(root: string, id: string, keep: string) {
  const names = await NodeFSP.readdir(NodePath.join(root, id)).catch(() => [] as string[]);
  for (const name of names)
    if (name !== keep && name !== `${keep}.json`)
      await NodeFSP.rm(NodePath.join(root, id, name), { recursive: true, force: true }).catch(
        () => undefined,
      );
}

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

type Manifest = Record<string, unknown>;

/** A name the manifest gives as `__MSG_key__` is in its default language's messages. */
function packageName(manifest: Manifest, files: ReadonlyMap<string, Buffer>): string {
  const name = typeof manifest.name === "string" ? manifest.name : "";
  const key = /^__MSG_(.+)__$/.exec(name)?.[1]?.toLowerCase();
  if (!key) return name;
  try {
    const locale = typeof manifest.default_locale === "string" ? manifest.default_locale : "en";
    const text = files.get(`_locales/${locale}/messages.json`)?.toString("utf8") ?? "{}";
    const messages = JSON.parse(text.replace(/^\uFEFF/, "")) as Record<
      string,
      { message?: string }
    >;
    const found = Object.entries(messages).find(([each]) => each.toLowerCase() === key)?.[1];
    return found?.message ?? name;
  } catch {
    return name;
  }
}

/**
 * Electron has no `chrome.storage.sync` or `.managed`. In an extension's own pages and worker the
 * library gives them the local area; this does the same in its scripts on web pages, which nothing
 * else of Scient's reaches. It runs first in each of them.
 */
const STORAGE_SCRIPT = `(() => {
  for (const api of [globalThis.chrome, globalThis.browser]) {
    const storage = api && api.storage;
    if (!storage || !storage.local) continue;
    for (const area of ["sync", "managed"])
      try {
        Object.defineProperty(storage, area, { value: storage.local, configurable: true, enumerable: true });
      } catch {}
  }
})();
`;

/**
 * The manifest as Scient loads it: with the key that gives the unpacked copy its store id, and the
 * storage script before the extension's own page scripts. Refuses what isn't a current extension.
 */
export function preparedManifest(manifest: Manifest, key: string, storageScript: string): Manifest {
  if (manifest.manifest_version !== 3 || manifest.theme !== undefined || manifest.app !== undefined)
    throw new Error("Not an extension this browser can run");
  if (typeof manifest.version !== "string" || !VERSION.test(manifest.version))
    throw new Error("The package has no version");
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : undefined;
  return {
    ...manifest,
    key,
    ...(scripts
      ? {
          content_scripts: scripts.map((entry: { js?: string[]; world?: string }) =>
            entry.world === "MAIN" || !entry.js?.length
              ? entry
              : { ...entry, js: [storageScript, ...entry.js] },
          ),
        }
      : {}),
  };
}

/** Unpacks a checked store package beside any other version of it. */
export async function installPackage(
  root: string,
  id: string,
  { key, archive }: OpenedCrx,
): Promise<InstalledPackage> {
  const files = await readZip(archive);
  const raw = files.get("manifest.json");
  if (!raw) throw new Error("The package has no manifest");
  const original = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")) as Manifest;
  let storageScript = "scient-storage.js";
  while (files.has(storageScript)) storageScript = `scient-${storageScript}`;
  const manifest = preparedManifest(original, key, storageScript);
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)));
  files.set(storageScript, Buffer.from(STORAGE_SCRIPT));
  const version = manifest.version as string;
  const name = packageName(original, files) || id;

  const folder = NodePath.join(root, id, version);
  await NodeFSP.mkdir(NodePath.dirname(folder), { recursive: true });
  const staging = await NodeFSP.mkdtemp(`${folder}.`);
  try {
    for (const [file, content] of files) {
      const target = NodePath.join(staging, file);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, content);
    }
    await deleteFolder(folder);
    await moveFolder(staging, folder);
    await NodeFSP.writeFile(about(folder), JSON.stringify({ name }));
  } catch (error) {
    await deleteFolder(staging).catch(() => undefined);
    throw error;
  }
  return { folder, version, name };
}
