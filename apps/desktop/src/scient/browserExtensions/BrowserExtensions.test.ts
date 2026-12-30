// oxlint-disable effecttsgo/node-builtin-import -- Packages are real files in a temporary folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import type * as Electron from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { answerFor, eventFor, refusal, type Asker } from "./access.ts";
import { makeBrowserExtensions } from "./BrowserExtensions.ts";
import type { ChromeApi } from "./chromeApi.ts";
import { openCrx } from "./crx.ts";
import { installPackage, preparedManifest, refreshPageScript, removeFolder } from "./package.ts";
import { grantsOf, mayHave } from "./permissions.ts";
import { compareVersions, storeVersions } from "./store.ts";

/** A zip as small as one can be: files stored as they are, or deflated and said to be of some size. */
function zip(files: Record<string, string | { packed: Buffer; size: number }>) {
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
  for (const [name, entry] of Object.entries(files)) {
    const data = typeof entry === "string" ? Buffer.from(entry) : entry.packed;
    const file = Buffer.from(name);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    if (typeof entry !== "string") shared.writeUInt16LE(8, 4);
    shared.writeUInt32LE(crc(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(typeof entry === "string" ? data.length : entry.size, 18);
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

const sha256 = (data: Buffer) => NodeCrypto.createHash("sha256").update(data).digest();
const makeKey = () => {
  const pair = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { ...pair, der: pair.publicKey.export({ format: "der", type: "spki" }) };
};
const key = makeKey();
const idOf = (der: Buffer) =>
  [...sha256(der).subarray(0, 16)]
    .map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
    .join("");
const id = idOf(key.der);

const varint = (value: number): number[] =>
  value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
const part = (number: number, data: Buffer) =>
  Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(data.length)]), data]);
/** A package as the Chrome Web Store signs one: named after `named`, signed by `signer`. */
function pack(archive: Buffer, { named = key.der, signer = key } = {}) {
  const signedData = part(1, sha256(named).subarray(0, 16));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(signedData.length);
  const signature = NodeCrypto.sign(
    "sha256",
    Buffer.concat([Buffer.from("CRX3 SignedData\0"), size, signedData, archive]),
    signer.privateKey,
  );
  const proof = part(2, Buffer.concat([part(1, signer.der), part(2, signature)]));
  const header = Buffer.concat([proof, part(10_000, signedData)]);
  const start = Buffer.alloc(12);
  start.write("Cr24", "latin1");
  start.writeUInt32LE(3, 4);
  start.writeUInt32LE(header.length, 8);
  return Buffer.concat([start, header, archive]);
}

const manifest = {
  manifest_version: 3,
  name: "__MSG_appName__",
  default_locale: "en",
  version: "1.0",
  content_scripts: [
    { matches: ["<all_urls>"], js: ["page.js"] },
    { matches: ["<all_urls>"], js: ["main.js"], world: "MAIN" },
  ],
};
const files = (version: string) => ({
  "manifest.json": JSON.stringify({ ...manifest, version }),
  "_locales/en/messages.json": JSON.stringify({ appname: { message: "One" } }),
  "page.js": "1",
  "popup.html": "<!-- ours -->\n<!DOCTYPE html><html><script src=popup.js></script>",
});
const good = pack(zip(files("1.0")));

let folder: string;
beforeEach(async () => {
  folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-extensions-"));
});
afterEach(() => NodeFSP.rm(folder, { recursive: true, force: true }));

let made = 0;
const fakeSession = () =>
  ({
    storagePath: NodePath.join(folder, `partition-${made++}`),
    clearStorageData: vi.fn(async () => {}),
  }) as unknown as Electron.Session;

/** The store's two answers: what it offers, and that version's package. */
const store =
  (offer: () => { version: string; file: Buffer } | undefined, count: () => void) =>
  async (url: string) => {
    const now = offer();
    const answer = (body: Buffer) => ({ status: 200, body: [body] });
    if (url.includes("response=updatecheck"))
      return answer(
        Buffer.from(
          `<gupdate><app appid="${"a".repeat(32)}" status="error-unknownApplication"/>` +
            (now
              ? `<app appid="${id}" status="ok"><updatecheck codebase="https://clients2.googleusercontent.com/crx/${now.version}.crx" status="ok" version="${now.version}"/></app>`
              : "") +
            "</gupdate>",
        ),
      );
    count();
    return answer(now?.file ?? Buffer.from("no"));
  };

function setUp(
  options: { load?: (version: string) => Promise<void>; file?: Buffer; version?: string } = {},
) {
  const loaded = new Map<Electron.Session, Map<string, string>>();
  /** Every version Electron was asked to load, in order. */
  const asked: string[] = [];
  const made: Electron.Session[] = [];
  const cleared: Electron.Session[] = [];
  const offered: Electron.Session[] = [];
  const offer = { version: options.version ?? "1.0", file: options.file ?? good };
  const counts = { downloads: 0 };
  const make = () =>
    makeBrowserExtensions({
      stateDir: folder,
      preloadPath: "",
      chromeVersion: "152.0.0.0",
      recommended: [{ id, name: "Recommended" }],
      offerStore: (session) => void offered.push(session),
      download: store(
        () => offer,
        () => counts.downloads++,
      ),
      openPage: () => {},
      onChange: () => {},
      warn: () => {},
      makeApi: async (session) => {
        made.push(session);
        const here = new Map<string, string>();
        loaded.set(session, here);
        return {
          load: async (each: string, from: string) => {
            asked.push(NodePath.basename(from));
            await options.load?.(NodePath.basename(from));
            const read = await NodeFSP.readFile(NodePath.join(from, "manifest.json"), "utf8");
            here.set(each, (JSON.parse(read) as { version: string }).version);
          },
          unload: (each: string) => void here.delete(each),
          clearStorage: async () => void cleared.push(session),
          action: async () => ({ title: "One" }),
          activate: () => {},
          dispose: () => {},
        } satisfies ChromeApi;
      },
    });
  return {
    make,
    made,
    asked,
    cleared,
    offered,
    offer,
    on: (session: Electron.Session) => loaded.get(session)?.has(id),
    version: (session: Electron.Session) => loaded.get(session)?.get(id),
    get downloads() {
      return counts.downloads;
    },
  };
}
const main = { environmentId: "here", profileId: "default" };
const other = { environmentId: "here", profileId: "work" };
const versions = () => NodePath.join(folder, "browser-extensions", id);

it("leaves a profile with nothing on alone, and keeps each profile's own choice", async () => {
  const app = setUp();
  const extensions = app.make();
  const [mainSession, otherSession] = [fakeSession(), fakeSession()];
  await extensions.prepare(mainSession, main);
  await extensions.prepare(mainSession, main);
  expect(app.made).toEqual([]);
  expect(app.offered).toEqual([mainSession]);
  expect(await extensions.list(mainSession, main, undefined)).toEqual([
    { id, name: "Recommended", status: "absent" },
  ]);

  expect(await extensions.set(mainSession, main, id, "on")).toBe(true);
  await extensions.prepare(otherSession, other);
  expect(app.made).toEqual([mainSession]);
  expect(app.on(mainSession)).toBe(true);
  // Its own name, from its default language.
  expect(await extensions.list(mainSession, main, undefined)).toMatchObject([
    { name: "One", status: "on" },
  ]);
  expect(await extensions.added(mainSession, main)).toEqual([
    { id, name: "One", version: "1.0", on: true },
  ]);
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
  const again = app.make();
  await again.prepare(last, main);
  expect(app.on(last)).toBeUndefined();
  expect(await again.list(last, main, undefined)).toMatchObject([{ name: "One", status: "off" }]);
});

it("removes an extension that was off with its data, and its package once nobody has it", async () => {
  const app = setUp();
  const session = fakeSession();
  const extensions = app.make();
  await extensions.set(session, main, id, "on");
  await extensions.set(fakeSession(), other, id, "on");
  await extensions.set(session, main, id, "off");

  const restarted = app.make();
  const again = fakeSession();
  expect(await restarted.set(again, main, id, "absent")).toBe(true);
  expect(app.on(again)).toBeUndefined();
  expect(again.clearStorageData).toHaveBeenCalledWith({ origin: `chrome-extension://${id}` });
  await NodeFSP.access(versions());
  await restarted.set(fakeSession(), other, id, "absent");
  await expect(NodeFSP.access(versions())).rejects.toThrow();
});

it("does not stay on when it can't start, and one that was on says so", async () => {
  let broken = true;
  const app = setUp({ load: async () => (broken ? Promise.reject(new Error("no")) : undefined) });
  const session = fakeSession();
  const extensions = app.make();
  expect(await extensions.set(session, main, id, "on")).toBe(false);
  expect(await extensions.list(session, main, undefined)).toMatchObject([{ status: "absent" }]);
  await expect(NodeFSP.access(versions())).rejects.toThrow();
  // Nor one the store doesn't have, or an id that isn't one.
  expect(await extensions.set(session, main, "b".repeat(32), "on")).toBe(false);
  expect(await extensions.set(session, main, "../x", "on")).toBe(false);
  broken = false;
  expect(await extensions.set(session, main, id, "on")).toBe(true);
  broken = true;
  const later = fakeSession();
  const next = app.make();
  await next.prepare(later, main);
  expect(await next.list(later, main, undefined)).toMatchObject([{ status: "on", failed: true }]);
});

it("fetches a damaged package by itself, once, and removes one offline", async () => {
  await setUp().make().set(fakeSession(), main, id, "on");
  const file = NodePath.join(versions(), "1.0", "manifest.json");
  await NodeFSP.writeFile(file, "{ broken");
  const offline = setUp({ file: Buffer.from("no") });
  const session = fakeSession();
  const extensions = offline.make();
  await extensions.prepare(session, main);
  await extensions.prepare(session, main);
  expect(offline.on(session)).toBe(false);
  expect(offline.downloads).toBe(1);

  // What an interrupted unpacking left is no copy: the package is fetched, and the rest goes.
  await NodeFSP.rename(NodePath.join(versions(), "1.0"), NodePath.join(versions(), "1.0.aB3"));
  const app = setUp();
  const later = fakeSession();
  await app.make().prepare(later, main);
  expect(app.on(later)).toBe(true);
  expect(await NodeFSP.readdir(versions())).toEqual(["1.0", "1.0.json"]);

  // Removing needs no connection and starts nothing, whatever state the package is in.
  await NodeFSP.writeFile(file, "{ broken");
  const last = fakeSession();
  const settings = NodePath.join(last.storagePath!, "Local Extension Settings", id);
  await NodeFSP.mkdir(settings, { recursive: true });
  expect(await offline.make().set(last, main, id, "absent")).toBe(true);
  expect(offline.on(last)).toBeUndefined();
  await expect(NodeFSP.access(settings)).rejects.toThrow();
});

it("fetches a newer version beside the one running, and uses it from the next start", async () => {
  const app = setUp();
  const session = fakeSession();
  const extensions = app.make();
  await extensions.set(session, main, id, "on");
  await extensions.update();
  expect(app.downloads).toBe(1);

  Object.assign(app.offer, { version: "1.10", file: pack(zip(files("1.10"))) });
  await extensions.update();
  await extensions.update();
  expect(app.downloads).toBe(2);
  expect(app.version(session)).toBe("1.0");
  expect((await NodeFSP.readdir(versions())).sort()).toEqual(
    ["1.0", "1.0.json", "1.10", "1.10.json"].sort(),
  );

  // Turned off and removed meanwhile, it clears its storage in the copy that ran, not the new one.
  await extensions.set(session, main, id, "off");
  await extensions.set(session, main, id, "on");
  expect(app.version(session)).toBe("1.10");
  await extensions.set(fakeSession(), other, id, "on");
  await extensions.set(session, main, id, "off");
  Object.assign(app.offer, { version: "1.11", file: pack(zip(files("1.11"))) });
  await extensions.update();
  await extensions.set(session, main, id, "absent");
  expect(app.cleared).toEqual([session]);
  expect(app.asked).toEqual(["1.0", "1.10", "1.10", "1.10"]);

  // A package that is not the version the store named never lands, least of all on the one running.
  const running = fakeSession();
  const next = app.make();
  await next.prepare(running, other);
  Object.assign(app.offer, { version: "1.12" });
  await next.update();
  expect(app.version(running)).toBe("1.11");
  expect((await NodeFSP.readdir(versions())).sort()).toEqual(["1.11", "1.11.json"]);

  // A newer copy Electron won't load leaves the older one to run, and is not fetched again.
  Object.assign(app.offer, { version: "2.0", file: pack(zip(files("2.0"))) });
  await next.update();
  const refusing = setUp({
    version: "2.0",
    file: app.offer.file,
    load: async (version) => (version === "2.0" ? Promise.reject(new Error("no")) : undefined),
  });
  const later = fakeSession();
  const last = refusing.make();
  await last.prepare(later, other);
  expect(refusing.version(later)).toBe("1.11");
  await last.update();
  expect(refusing.downloads).toBe(0);
  expect((await NodeFSP.readdir(versions())).sort()).toEqual(["1.11", "1.11.json"]);
  expect([compareVersions("1.10", "1.9"), compareVersions("2", "2.0.0")]).toEqual([1, 0]);

  // One fetched while an older copy is still loading stays, for the next start.
  const { promise, resolve } = Promise.withResolvers<void>();
  const slow = setUp({ version: "3.0", file: pack(zip(files("3.0"))), load: () => promise });
  const waiting = slow.make();
  const loading = fakeSession();
  const started = waiting.set(loading, other, id, "on");
  await vi.waitFor(() => expect(slow.asked).toEqual(["1.11"]));
  await waiting.update();
  resolve();
  expect(await started).toBe(true);
  expect(slow.version(loading)).toBe("1.11");
  expect((await NodeFSP.readdir(versions())).sort()).toEqual(
    ["1.11", "1.11.json", "3.0", "3.0.json"].sort(),
  );
});

it("holds for the data a Clear keeps for Undo too, and forgets a removed profile", async () => {
  const app = setUp();
  const extensions = app.make();
  const [before, after] = [fakeSession(), fakeSession()];
  await extensions.set(before, main, id, "on");
  await extensions.prepare(after, main);
  expect([app.on(before), app.on(after)]).toEqual([true, true]);
  await extensions.set(after, main, id, "off");
  expect([app.on(before), app.on(after)]).toEqual([false, false]);

  await extensions.set(after, main, id, "on");
  await extensions.release(before, main, false);
  expect(await extensions.list(after, main, undefined)).toMatchObject([{ status: "on" }]);
  const settings = NodePath.join(after.storagePath!, "Local Extension Settings", id);
  await NodeFSP.mkdir(settings, { recursive: true });
  await extensions.release(after, main, true);
  expect(app.on(after)).toBe(false);
  await expect(NodeFSP.access(settings)).rejects.toThrow();
  expect(await NodeFSP.readdir(NodePath.join(folder, "browser-extensions"))).toEqual([]);
});

it("fetches one package for two profiles starting together, and takes changes in order", async () => {
  const app = setUp();
  const extensions = app.make();
  const [mainSession, otherSession] = [fakeSession(), fakeSession()];
  const both = [extensions.set(mainSession, main, id, "on")];
  both.push(extensions.set(otherSession, other, id, "on"));
  expect(await Promise.all(both)).toEqual([true, true]);
  expect(app.downloads).toBe(1);

  const removed = extensions.set(mainSession, main, id, "absent");
  const added = extensions.set(mainSession, main, id, "on");
  expect(await Promise.all([removed, added])).toEqual([true, true]);
  await extensions.set(mainSession, main, id, "off");
  await extensions.set(mainSession, main, id, "absent");
  // It ran since the start, so it clears its own open storage.
  expect(app.cleared).toEqual([mainSession, mainSession]);
  expect(await extensions.list(mainSession, main, undefined)).toMatchObject([{ status: "absent" }]);
  expect(app.on(otherSession)).toBe(true);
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

it("opens only a package signed by the key it is named after, and unpacks it for Electron", async () => {
  const archive = zip(files("1.0"));
  const stranger = makeKey();
  expect(openCrx(good).id).toBe(id);
  // Another key's signature under this name, a changed file, and something that is no package.
  expect(() => openCrx(pack(archive, { signer: stranger }))).toThrow("named after");
  const changed = Buffer.from(good);
  changed[changed.length - 1]! ^= 1;
  expect(() => openCrx(changed)).toThrow("does not hold");
  expect(() => openCrx(archive)).toThrow("Not a Chrome extension package");

  const escaping = zip({ ...files("1.0"), "../out.js": "1" });
  const install = (archive: Buffer) => installPackage(folder, id, "1.0", openCrx(pack(archive)));
  await expect(install(escaping)).rejects.toThrow();
  const old = zip({ "manifest.json": JSON.stringify({ ...manifest, manifest_version: 2 }) });
  await expect(install(old)).rejects.toThrow("can run");
  // A second manifest that a disk without case would write over the checked one.
  await expect(install(zip({ ...files("1.0"), "Manifest.JSON": "{}" }))).rejects.toThrow("twice");
  // Nor two names that are one file once on a disk.
  await expect(install(zip({ ...files("1.0"), "./page.js": "2" }))).rejects.toThrow("plain name");
  await expect(install(zip({ ...files("1.0"), "a//b.js": "2" }))).rejects.toThrow("plain name");
  // Node refuses such a name before it opens the file, not while it writes.
  await expect(install(zip({ ...files("1.0"), "a\0b.js": "2" }))).rejects.toThrow("plain name");
  // A file that is not the size it says ends the install, in whichever folder it was to go.
  const lie = { packed: NodeZlib.deflateRawSync(Buffer.alloc(4096, "a")), size: 10 };
  await expect(install(zip({ ...files("1.0"), "deep/down/big.js": lie }))).rejects.toThrow("bytes");
  await expect(install(zip(files("1.1")))).rejects.toThrow("store named");
  expect(await NodeFSP.readdir(folder)).toEqual([]);

  const unpacked = await installPackage(folder, id, "1.0", openCrx(good));
  expect(unpacked).toMatchObject({ version: "1.0", name: "One" });
  const read = JSON.parse(await NodeFSP.readFile(`${unpacked.folder}/manifest.json`, "utf8"));
  expect(read.key).toBe(key.der.toString("base64"));
  // Scient's page script runs first where the extension's own scripts share its world,
  // and in every page for one that can add scripts later.
  const scripts = (from: { content_scripts: Array<{ js: string[] }> }) =>
    from.content_scripts.map((each) => each.js);
  expect(scripts(read)).toEqual([["scient-page.js", "page.js"], ["main.js"]]);
  await NodeFSP.access(`${unpacked.folder}/scient-page.js`);
  expect(await NodeFSP.readFile(`${unpacked.folder}/popup.html`, "utf8")).toBe(
    '<!-- ours -->\n<!DOCTYPE html><script src="/scient-page.js"></script><html><script src=popup.js></script>',
  );
  // One that an earlier Scient unpacked gets today's script before it runs again.
  const pageScript = `${unpacked.folder}/scient-page.js`;
  const today = await NodeFSP.readFile(pageScript, "utf8");
  await NodeFSP.writeFile(pageScript, "an earlier script");
  await refreshPageScript(unpacked.folder);
  expect(await NodeFSP.readFile(pageScript, "utf8")).toBe(today);
  // A page with no doctype gets it at its start, behind a byte order mark, however it begins.
  const comments = `\uFEFF${"<!-- a -->".repeat(50_000)}<p>`;
  const odd = await installPackage(
    folder,
    id,
    "1.0",
    openCrx(pack(zip({ ...files("1.0"), "odd.html": comments }))),
  );
  expect(await NodeFSP.readFile(`${odd.folder}/odd.html`, "utf8")).toBe(
    `\uFEFF<script src="/scient-page.js"></script>${comments.slice(1)}`,
  );
  const adding = { ...manifest, content_scripts: undefined, optional_permissions: ["scripting"] };
  expect(preparedManifest(adding, "key", "p.js")).toMatchObject({
    content_scripts: [{ matches: ["<all_urls>"], js: ["p.js"], run_at: "document_start" }],
  });
});

it("reads the store's offers by id, and grants only what a manifest names", async () => {
  const offers = await storeVersions(
    [id, "a".repeat(32), "not an id"],
    "152.0.0.0",
    store(
      () => ({ version: "2.1", file: good }),
      () => {},
    ),
  );
  expect([...offers]).toEqual([
    [id, { version: "2.1", url: "https://clients2.googleusercontent.com/crx/2.1.crx" }],
  ]);

  const asks = {
    permissions: ["storage"],
    optional_permissions: ["tabs"],
    host_permissions: ["https://*.example.com/*"],
    optional_host_permissions: ["*://*/*"],
  };
  expect(mayHave(asks, { permissions: ["tabs"], origins: ["https://a.test/*"] })).toBe(true);
  expect(mayHave(asks, { permissions: ["history"] })).toBe(false);
  // Desktop apps are never connected, so an extension that only may ask for them is told no.
  expect(
    mayHave({ optional_permissions: ["nativeMessaging"] }, { permissions: ["nativeMessaging"] }),
  ).toBe(false);
  expect(mayHave(asks, { origins: ["file:///*"] })).toBe(false);
  const narrow = { host_permissions: ["https://*.example.com/*"] };
  expect(mayHave(narrow, { origins: ["https://www.example.com/*"] })).toBe(true);
  expect(mayHave(narrow, { origins: ["https://example.com.evil.test/*"] })).toBe(false);
  // Chrome names the sites an extension's scripts run on too, never those of Scient's page script.
  const sites = (scripts: ReadonlyArray<object>) =>
    grantsOf({ host_permissions: ["<all_urls>"], content_scripts: scripts }).origins;
  expect(
    sites([
      { matches: ["https://other.test/*"], js: ["scient-page.js"] },
      { matches: ["http://*/*", "https://*/*"], js: ["scient-page.js", "content.js"] },
      { matches: ["file:///*", "https://*/*"], css: ["page.css"] },
    ]),
  ).toEqual(["<all_urls>", "http://*/*", "https://*/*", "file:///*"]);
  // Every site is every web site, not the browser's own pages.
  const all = { host_permissions: ["<all_urls>"] };
  expect(mayHave(all, { origins: ["https://a.test/*", "*://*/*"] })).toBe(true);
  expect(mayHave(all, { origins: ["chrome://settings/*"] })).toBe(false);

  // The store's address is sent on only to another of Google's: the download asks before it goes.
  const sentOn = (to: string) => async (_url: string, follows: (url: string) => boolean) => {
    if (!follows(to)) throw new Error("elsewhere");
    return { status: 200, body: [Buffer.from("<gupdate/>")] };
  };
  const ask = (to: string) => storeVersions([id], "152.0.0.0", sentOn(to));
  await expect(ask("https://other.test/")).rejects.toThrow("elsewhere");
  await expect(ask("https://google.com.other.test/")).rejects.toThrow("elsewhere");
  expect((await ask("https://dl.google.com/crx")).size).toBe(0);
});

it("gives an extension, of what the library answers, only what its manifest names", () => {
  const asker = (manifest: object, usedOn: Array<[number, string]> = []): Asker => ({
    manifest: manifest as Record<string, unknown>,
    usedOn: new Map(usedOn),
  });
  const none = asker({});
  const one = asker({
    permissions: ["cookies", "activeTab"],
    host_permissions: ["https://*.example.com/*"],
  });
  const tab = (url: string) => ({ id: 7, windowId: 1, url, title: "Private", active: true });
  const [mine, bank] = [tab("https://www.example.com/a"), tab("https://bank.test/account")];
  const cookie = (domain: string) => ({ name: "sid", value: "secret", domain, secure: true });
  const get = (url: string) => [{ url, name: "sid" }];

  // Calls: cookies need the permission and the site; the rest goes through.
  expect(refusal(none, "cookies.get", get("https://bank.test/"))).toContain("cookies");
  expect(refusal(none, "cookies.getAll", [{}])).toContain("cookies");
  expect(refusal(none, "webNavigation.getAllFrames", [{ tabId: 7 }])).toContain("webNavigation");
  expect(refusal(one, "cookies.set", get("https://bank.test/"))).toContain("site");
  expect(refusal(one, "cookies.remove", [{}])).toContain("site");
  expect(refusal(one, "cookies.get", get("https://www.example.com/"))).toBeUndefined();
  expect(refusal(none, "tabs.query", [{}])).toBeUndefined();

  // Answers: only its sites' cookies, and a tab's page only where it has the site.
  expect(answerFor(one, "cookies.getAll", [cookie(".example.com"), cookie("bank.test")])).toEqual([
    cookie(".example.com"),
  ]);
  const hidden = { id: 7, windowId: 1, active: true };
  expect(answerFor(none, "tabs.query", [mine, bank])).toEqual([hidden, hidden]);
  expect(answerFor(one, "tabs.query", [mine, bank])).toEqual([mine, hidden]);
  expect(answerFor(one, "windows.getAll", [{ id: 1, tabs: [bank] }])).toEqual([
    { id: 1, tabs: [hidden] },
  ]);
  expect(answerFor(asker({ optional_permissions: ["tabs"] }), "tabs.get", bank)).toEqual(bank);
  // Used on that tab, it knows the page for as long as the tab stays on that site.
  const used = asker({ permissions: ["activeTab"] }, [[7, "https://bank.test"]]);
  expect(answerFor(used, "tabs.get", bank)).toEqual(bank);
  expect(answerFor(used, "tabs.get", tab("https://other.test/"))).toEqual(hidden);
  // Not used at all, or on a page without a site of its own, it knows none.
  const unused = asker({ permissions: ["activeTab"] }, [[8, "null"]]);
  expect(answerFor(unused, "tabs.get", tab("not an address"))).toEqual(hidden);
  expect(answerFor(unused, "tabs.get", { ...tab("data:text/html,x"), id: 8 })).toEqual({
    ...hidden,
    id: 8,
  });
  // A site it has is the whole site, whatever path its pattern ends in; a port it names is that one.
  const whole = asker({ host_permissions: ["https://example.com/", "http://localhost:8080/*"] });
  const [deep, port] = [tab("https://example.com/account?a=1"), tab("http://localhost:8080/a")];
  expect(answerFor(whole, "tabs.query", [deep, port])).toEqual([deep, port]);
  expect(answerFor(whole, "tabs.get", tab("http://localhost:9090/a"))).toEqual(hidden);

  // Events: the same, and one that would say nothing is not sent.
  const changed = (domain: string) => [{ removed: false, cookie: cookie(domain) }];
  expect(eventFor(none, "cookies.onChanged", changed("www.example.com"))).toBeUndefined();
  expect(eventFor(one, "cookies.onChanged", changed("bank.test"))).toBeUndefined();
  expect(eventFor(one, "cookies.onChanged", changed("www.example.com"))).toBeDefined();
  expect(eventFor(none, "webNavigation.onCommitted", [{ url: bank.url }])).toBeUndefined();
  expect(eventFor(none, "tabs.onUpdated", [7, { url: bank.url }, bank])).toBeUndefined();
  expect(eventFor(none, "tabs.onUpdated", [7, { status: "complete", title: "x" }, bank])).toEqual([
    7,
    { status: "complete" },
    hidden,
  ]);
  expect(eventFor(none, "browserAction.onClicked", [bank])).toEqual([hidden]);
  expect(eventFor(used, "contextMenus.onClicked", [{}, bank])).toBeUndefined();
});

it("finishes a removal that left settings before the extension starts again, or doesn't start", async () => {
  const app = setUp();
  const session = fakeSession();
  const extensions = app.make();
  await extensions.set(session, main, id, "on");
  const settings = NodePath.join(session.storagePath!, "Local Extension Settings", id);
  await NodeFSP.mkdir(settings, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(settings, "CURRENT"), "");
  const parent = NodePath.dirname(settings);
  // The folder around it refuses the move, as Windows does for an open file.
  await NodeFSP.chmod(parent, 0o500);
  await extensions.set(session, main, id, "absent");
  const kept = await NodeFSP.access(settings).then(
    () => true,
    () => false,
  );
  // Windows ignores the folder's mode, and removes it.
  if (kept) {
    expect(await extensions.set(session, main, id, "on")).toBe(false);
    expect(app.on(session)).toBe(false);
    expect(await extensions.list(session, main, undefined)).toMatchObject([{ status: "absent" }]);
  }
  await NodeFSP.chmod(parent, 0o700);
  expect(await extensions.set(session, main, id, "on")).toBe(true);
  expect(app.on(session)).toBe(true);
  expect(await NodeFSP.readdir(parent)).toEqual([]);
});

it("keeps a settings folder whole when it can't be removed", async () => {
  const settings = NodePath.join(folder, "settings", id);
  await NodeFSP.mkdir(settings, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(settings, "CURRENT"), "");
  await NodeFSP.writeFile(NodePath.join(settings, "LOCK"), "");
  // The folder around it refuses the move, as Windows does for an open file.
  await NodeFSP.chmod(NodePath.dirname(settings), 0o500);
  const refused = await removeFolder(settings).then(
    () => false,
    () => true,
  );
  await NodeFSP.chmod(NodePath.dirname(settings), 0o700);
  // Windows ignores the folder's mode, and removes it.
  if (refused) expect(await NodeFSP.readdir(settings)).toEqual(["CURRENT", "LOCK"]);
  await removeFolder(settings);
  await removeFolder(settings);
  expect(await NodeFSP.readdir(NodePath.dirname(settings))).toEqual([]);
});
