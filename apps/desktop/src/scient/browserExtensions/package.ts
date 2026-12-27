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

/** The whole unpacked copies of an extension, newest first. */
export async function installedPackages(
  root: string,
  id: string,
): Promise<ReadonlyArray<InstalledPackage>> {
  const versions = await NodeFSP.readdir(NodePath.join(root, id)).catch(() => [] as string[]);
  const found: InstalledPackage[] = [];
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
      found.push({ folder, version, name });
    } catch {
      // Not a whole copy.
    }
  }
  return found;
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
  /** As a disk that ignores case has them: there, a second `Manifest.json` would replace the first. */
  const taken = new Set<string>();
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", resolve);
    zip.on("entry", (item: Yauzl.Entry) => {
      // yauzl itself refuses absolute names, "..", and backslashes.
      if (item.fileName.endsWith("/")) return zip.readEntry();
      bytes += item.uncompressedSize;
      if (taken.size >= MAX_FILES || bytes > MAX_UNPACKED_BYTES)
        return reject(new Error("The package is too large"));
      const name = item.fileName.toLowerCase();
      if (taken.has(name)) return reject(new Error("The package has one file twice"));
      taken.add(name);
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
 * Runs first in an extension's scripts on web pages and in its own pages, where no preload of
 * Scient's does: `chrome.storage.sync` and `.managed` are the local area, `chrome.extension` exists.
 * An offscreen document gets no camera or microphone: asking stops Electron whole
 * (`VerifyMediaAccessPermission` in its `electron_extension_host_delegate.cc`).
 */
const PAGE_SCRIPT = `(() => {
  for (const api of [globalThis.chrome, globalThis.browser]) {
    if (!api) continue;
    const give = (owner, name, value) => {
      try {
        Object.defineProperty(owner, name, { value, configurable: true, enumerable: true });
      } catch {}
    };
    if (!api.extension) give(api, "extension", { inIncognitoContext: false });
    const storage = api.storage;
    if (storage && storage.local) for (const area of ["sync", "managed"]) give(storage, area, storage.local);
  }
  const media = globalThis.navigator && navigator.mediaDevices;
  const runtime = globalThis.chrome && chrome.runtime;
  if (!media || location.protocol !== "chrome-extension:" || !runtime) return;
  // Such a page has no size and few APIs, from its first moment; elsewhere Chromium lists it.
  const here = location.href;
  const listed = !runtime.getContexts || runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }).then(
    (found) => found.some((each) => each.documentUrl === here),
    () => true,
  );
  const offscreen = async () => (outerWidth === 0 && outerHeight === 0) || (await listed);
  const { getUserMedia, enumerateDevices } = media;
  media.getUserMedia = async (...given) => {
    if (await offscreen()) throw new DOMException("Not available in an offscreen document", "NotAllowedError");
    return getUserMedia.apply(media, given);
  };
  media.enumerateDevices = async () => ((await offscreen()) ? [] : enumerateDevices.call(media));
})();
`;

const names = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/**
 * The manifest as Scient loads it: with the key that gives the unpacked copy its store id, and the
 * page script before the extension's own. One that can add scripts to pages later gets it in every
 * page, as those scripts share its world. Refuses what isn't a current extension.
 */
export function preparedManifest(manifest: Manifest, key: string, pageScript: string): Manifest {
  if (manifest.manifest_version !== 3 || manifest.theme !== undefined || manifest.app !== undefined)
    throw new Error("Not an extension this browser can run");
  if (typeof manifest.version !== "string" || !VERSION.test(manifest.version))
    throw new Error("The package has no version");
  const scripts = names(manifest.content_scripts) as ReadonlyArray<{
    js?: string[];
    world?: string;
  }>;
  const addsScripts = [
    ...names(manifest.permissions),
    ...names(manifest.optional_permissions),
  ].includes("scripting");
  const everywhere = {
    matches: ["<all_urls>"],
    js: [pageScript],
    run_at: "document_start",
    all_frames: true,
    match_about_blank: true,
  };
  const prepared = [
    ...(addsScripts ? [everywhere] : []),
    ...scripts.map((entry) =>
      entry.world === "MAIN" || !entry.js?.length
        ? entry
        : { ...entry, js: [pageScript, ...entry.js] },
    ),
  ];
  return { ...manifest, key, ...(prepared.length > 0 ? { content_scripts: prepared } : {}) };
}

const DOCTYPE = /<!doctype[^>]*>/iy;
/**
 * A page of the extension's with the page script as its first: after the doctype it starts with,
 * or else at its very start, behind a byte order mark.
 */
function withPageScript(page: Buffer, pageScript: string): Buffer {
  // Byte for byte: a page need not be UTF-8.
  const text = page.toString("latin1");
  const top = text.startsWith("\xEF\xBB\xBF") ? 3 : 0;
  let at = top;
  // Spaces and comments may come before a doctype; each is passed once.
  for (;;) {
    while (/\s/.test(text.charAt(at))) at++;
    const end = text.startsWith("<!--", at) ? text.indexOf("-->", at + 4) : -1;
    if (end < 0) break;
    at = end + 3;
  }
  DOCTYPE.lastIndex = at;
  const doctype = DOCTYPE.exec(text);
  const start = doctype ? at + doctype[0].length : top;
  return Buffer.from(
    `${text.slice(0, start)}<script src="/${pageScript}"></script>${text.slice(start)}`,
    "latin1",
  );
}

/**
 * Unpacks a checked store package beside any other version of it. It must be the version the store
 * named: one that says otherwise could land on a copy that is running.
 */
export async function installPackage(
  root: string,
  id: string,
  offered: string,
  { key, archive }: OpenedCrx,
): Promise<InstalledPackage> {
  const files = await readZip(archive);
  const raw = files.get("manifest.json");
  if (!raw) throw new Error("The package has no manifest");
  const original = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")) as Manifest;
  let pageScript = "scient-page.js";
  while (files.has(pageScript)) pageScript = `scient-${pageScript}`;
  const manifest = preparedManifest(original, key, pageScript);
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)));
  files.set(pageScript, Buffer.from(PAGE_SCRIPT));
  // Sandboxed pages have no extension APIs to complete, and may not load the script.
  const sandboxed = names((original.sandbox as { pages?: unknown } | undefined)?.pages);
  for (const [file, content] of files)
    if (/\.html?$/i.test(file) && !sandboxed.includes(file) && !sandboxed.includes(`/${file}`))
      files.set(file, withPageScript(content, pageScript));
  const version = manifest.version as string;
  if (compareVersions(version, offered) !== 0)
    throw new Error("The package is not the version the store named");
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
    // The store's own manifest stays beside it, for a later Scient that prepares it differently.
    await NodeFSP.writeFile(about(folder), JSON.stringify({ name, manifest: original }));
  } catch (error) {
    await deleteFolder(staging).catch(() => undefined);
    throw error;
  }
  return { folder, version, name };
}
