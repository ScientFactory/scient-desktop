// oxlint-disable effecttsgo/node-builtin-import -- Packages are real files in a temporary folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as Electron from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeBrowserExtensions } from "./BrowserExtensions.ts";
import { DARK_READER, type CatalogExtension } from "./catalog.ts";
import type { ChromeApi } from "./chromeApi.ts";
import { checkedManifest, installPackage } from "./package.ts";

/** A stored (uncompressed) zip, as small as one can be. */
function zip(files: Record<string, string>) {
  const crc = (data: Buffer) => {
    let value = ~0;
    for (const byte of data) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return ~value >>> 0;
  };
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const file = Buffer.from(name);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt32LE(crc(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(file.length, 22);
    const head = Buffer.concat([Buffer.from("PK\x03\x04"), shared, file, data]);
    central.push(
      Buffer.from("PK\x01\x02"),
      Buffer.from([20, 0]),
      shared,
      Buffer.alloc(10),
      Buffer.from(Uint32Array.of(offset).buffer),
      file,
    );
    local.push(head);
    offset += head.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(Object.keys(files).length, 4);
  end.writeUInt16LE(Object.keys(files).length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...local, directory, Buffer.from("PK\x05\x06"), end]);
}

const manifest = {
  version: "1.0",
  permissions: ["storage"],
  host_permissions: ["*://*/*"],
};
const entry = (archive: Buffer): CatalogExtension => ({
  ...DARK_READER,
  version: "1.0",
  permissions: ["storage"],
  optionalPermissions: [],
  package: {
    url: "https://packages.test/one.zip",
    bytes: archive.length,
    sha256: NodeCrypto.createHash("sha256").update(archive).digest("hex"),
  },
});
const good = zip({ "manifest.json": JSON.stringify(manifest), "ui/a.html": "<p>" });
const extension = entry(good);
const { id } = extension;

let folder: string;
beforeEach(async () => {
  folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-extensions-"));
});
afterEach(() => NodeFSP.rm(folder, { recursive: true, force: true }));

const answer = (archive: Buffer) => async () => new Response(new Uint8Array(archive));
const fakeSession = () =>
  ({ clearStorageData: vi.fn(async () => {}) }) as unknown as Electron.Session;

function setUp(options: { load?: () => Promise<void>; archive?: Buffer } = {}) {
  const loaded = new Map<Electron.Session, Set<string>>();
  const made: Electron.Session[] = [];
  const cleared: Electron.Session[] = [];
  const counts = { downloads: 0 };
  const make = () =>
    makeBrowserExtensions({
      stateDir: folder,
      preloadPath: "",
      catalog: [extension],
      download: async () => {
        counts.downloads++;
        return await answer(options.archive ?? good)();
      },
      openPage: () => {},
      onChange: () => {},
      warn: () => {},
      makeApi: async (session) => {
        made.push(session);
        const here = new Set<string>();
        loaded.set(session, here);
        return {
          load: async (each: string, from: string) => {
            await options.load?.();
            JSON.parse(await NodeFSP.readFile(NodePath.join(from, "manifest.json"), "utf8"));
            here.add(each);
          },
          unload: (each: string) => void here.delete(each),
          clearStorage: async () => void cleared.push(session),
          action: async () => ({ title: "One" }),
          activate: () => {},
        } satisfies ChromeApi;
      },
    });
  return {
    make,
    made,
    cleared,
    on: (session: Electron.Session) => loaded.get(session)?.has(id),
    get downloads() {
      return counts.downloads;
    },
  };
}
const main = { environmentId: "here", profileId: "default" };
const other = { environmentId: "here", profileId: "work" };

it("leaves a profile with nothing on alone, and keeps each profile's own choice", async () => {
  const app = setUp();
  const extensions = app.make();
  const [mainSession, otherSession] = [fakeSession(), fakeSession()];
  await extensions.prepare(mainSession, main);
  expect(app.made).toEqual([]);

  expect(await extensions.set(mainSession, main, id, "on")).toBe(true);
  await extensions.prepare(otherSession, other);
  expect(app.made).toEqual([mainSession]);
  expect(app.on(mainSession)).toBe(true);
  expect(await extensions.list(otherSession, other, undefined)).toMatchObject([
    { status: "absent" },
  ]);

  // Another start of the app finds the choice again, and an off one stays off.
  const later = fakeSession();
  const next = app.make();
  await next.prepare(later, main);
  expect(app.on(later)).toBe(true);
  expect(await next.set(later, main, id, "off")).toBe(true);
  expect(app.on(later)).toBe(false);
  const last = fakeSession();
  await app.make().prepare(last, main);
  expect(app.on(last)).toBeUndefined();
});

it("removes an extension that was off with its data, and its package once nobody has it", async () => {
  const app = setUp();
  const session = fakeSession();
  const extensions = app.make();
  await extensions.set(session, main, id, "on");
  await extensions.set(fakeSession(), other, id, "on");
  await extensions.set(session, main, id, "off");
  const unpacked = NodePath.join(folder, "browser-extensions", id);

  const restarted = app.make();
  const again = fakeSession();
  expect(await restarted.set(again, main, id, "absent")).toBe(true);
  expect(app.cleared).toEqual([again]);
  expect(app.on(again)).toBe(false);
  expect(again.clearStorageData).toHaveBeenCalledWith({ origin: `chrome-extension://${id}` });
  await NodeFSP.access(unpacked);
  await restarted.set(fakeSession(), other, id, "absent");
  await expect(NodeFSP.access(unpacked)).rejects.toThrow();
});

it("does not stay on when it can't start, and one that was on says so", async () => {
  let broken = true;
  const app = setUp({ load: async () => (broken ? Promise.reject(new Error("no")) : undefined) });
  const session = fakeSession();
  const extensions = app.make();
  expect(await extensions.set(session, main, id, "on")).toBe(false);
  expect(await extensions.list(session, main, undefined)).toMatchObject([{ status: "absent" }]);
  broken = false;
  expect(await extensions.set(session, main, id, "on")).toBe(true);
  broken = true;
  const later = fakeSession();
  const next = app.make();
  await next.prepare(later, main);
  expect(await next.list(later, main, undefined)).toMatchObject([{ status: "on", failed: true }]);
});

it("fetches a damaged or newly pinned package by itself, once, and removes one that can't start", async () => {
  await setUp().make().set(fakeSession(), main, id, "on");
  const versions = NodePath.join(folder, "browser-extensions", id);
  const file = NodePath.join(versions, "1.0", "manifest.json");
  await NodeFSP.writeFile(file, "{ broken");
  const offline = setUp({ archive: Buffer.from("no") });
  const session = fakeSession();
  const extensions = offline.make();
  await extensions.prepare(session, main);
  await extensions.prepare(session, main);
  expect(offline.on(session)).toBe(false);
  expect(offline.downloads).toBe(1);

  await NodeFSP.rename(NodePath.join(versions, "1.0"), NodePath.join(versions, "0.9"));
  const app = setUp();
  const later = fakeSession();
  await app.make().prepare(later, main);
  expect(app.on(later)).toBe(true);
  expect(await NodeFSP.readdir(versions)).toEqual(["1.0"]);

  await NodeFSP.writeFile(file, "{ broken");
  const last = fakeSession();
  expect(await app.make().set(last, main, id, "absent")).toBe(true);
  expect(app.cleared).toEqual([last]);
});

it("opens the page when an extension is slow, and an answer that comes after Off doesn't count", async () => {
  const app = setUp();
  await app.make().set(fakeSession(), main, id, "on");
  const { promise, resolve } = Promise.withResolvers<void>();
  const slow = setUp({ load: () => promise });
  const session = fakeSession();
  const extensions = slow.make();
  await extensions.prepare(session, main);
  expect(slow.on(session)).toBe(false);
  const off = extensions.set(session, main, id, "off");
  resolve();
  expect(await off).toBe(true);
  expect(slow.on(session)).toBe(false);
});

it("refuses a package that isn't the checked one, and leaves nothing behind", async () => {
  const changed = zip({ "manifest.json": JSON.stringify({ ...manifest, permissions: ["tabs"] }) });
  await expect(installPackage(folder, extension, answer(changed))).rejects.toThrow("checked");
  await expect(installPackage(folder, entry(changed), answer(changed))).rejects.toThrow("checked");
  const escaping = zip({ "manifest.json": JSON.stringify(manifest), "../out.js": "1" });
  await expect(installPackage(folder, entry(escaping), answer(escaping))).rejects.toThrow();
  expect(await NodeFSP.readdir(folder)).toEqual([]);

  const unpacked = await installPackage(folder, extension, answer(good));
  expect(JSON.parse(await NodeFSP.readFile(`${unpacked}/manifest.json`, "utf8")).key).toBe(
    DARK_READER.key,
  );
  expect(() => checkedManifest(extension, JSON.stringify({ ...manifest, version: "2.0" }))).toThrow(
    "checked",
  );
});
