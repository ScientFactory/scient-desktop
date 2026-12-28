// oxlint-disable effecttsgo/node-builtin-import -- Exercise the electron-builder hook with real files and ZIP streams.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";
import { createPackageWithOptions } from "@electron/asar";
import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import JSZip from "jszip";
import { parse } from "yaml";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { createBuildConfig } from "../build-desktop-artifact.ts";
import { assertBlockmapDescribesPayload } from "../lib/update-blockmap.ts";
import artifactBuildCompleted from "./macUpdateZip.ts";

const member = "Scient.app/Contents/Resources/app.asar";
const executable = "Scient.app/Contents/MacOS/Scient";
const link = "Scient.app/Contents/Frameworks/Example.framework/Versions/Current";
const desktop = NodeModule.createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);
const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
const { buildBlockMap } = builder("app-builder-lib/out/targets/blockmap/blockmap.js") as {
  buildBlockMap(
    file: string,
    format: "gzip",
    path: string,
  ): Promise<{ sha512: string; size: number }>;
};

async function fixture(file: string, asar: Buffer, compression: "STORE" | "DEFLATE" = "DEFLATE") {
  const zip = new JSZip();
  zip.file(executable, "binary", { unixPermissions: 0o100755 });
  zip.file(member, asar, { unixPermissions: 0o100644, compression });
  zip.file(link, "A", { unixPermissions: 0o120777 });
  const original = await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" });
  // 7-Zip puts the Unix host byte in the extraction version too, unlike JSZip.
  const central = original.readUInt32LE(original.length - 6);
  original.writeUInt8(3, central + 7);
  original.writeUInt8(3, 5);
  await NodeFSP.writeFile(file, original);
  const updateInfo = await buildBlockMap(file, "gzip", `${file}.blockmap`);
  const event = {
    file,
    isWriteUpdateInfo: true,
    target: { name: "zip" },
    packager: {
      platform: { buildConfigurationKey: "mac" },
      appInfo: { productFilename: "Scient" },
    },
    updateInfo,
  };
  return { original, event };
}

async function chunks(file: string) {
  const map = NodeZlib.gunzipSync(await NodeFSP.readFile(`${file}.blockmap`));
  const { files } = JSON.parse(map.toString()) as {
    files: [{ sizes: number[]; checksums: string[] }];
  };
  return files[0].checksums.map((hash, i) => ({ hash, size: files[0].sizes[i] ?? 0 }));
}

interface Block {
  hash: string;
  size: number;
}

function reusableBytes(old: Block[], next: Block[]) {
  const known = new Map(old.map(({ hash, size }) => [hash, size]));
  return next.reduce((sum, { hash, size }) => sum + (known.get(hash) === size ? size : 0), 0);
}

it.effect(
  "preserves bundle bytes and modes while reusing shifted 256 KiB files in real blockmaps",
  () =>
    Effect.gen(function* () {
      const zip = yield* createBuildConfig("mac", "zip", "0.6.45", false, true, 3333, undefined);
      const dmg = yield* createBuildConfig("mac", "dmg", "0.6.45", false, true, 3333, undefined);
      yield* Effect.promise(() =>
        verifyReuse(zip.artifactBuildCompleted, dmg.artifactBuildCompleted),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

async function verifyReuse(zipHook: unknown, dmgHook: unknown) {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-zip-"));
  const input = NodePath.join(root.path, "inputs");
  await NodeFSP.mkdir(input);
  // A reproducible 256 KiB text asset with enough entropy to span many updater blocks.
  const stable = Buffer.from(
    NodeCrypto.createHash("shake256", { outputLength: 192 * 1024 })
      .update("asset")
      .digest("base64"),
  );
  await NodeFSP.writeFile(NodePath.join(input, "b"), stable);
  await NodeFSP.writeFile(NodePath.join(input, "c"), "tail");
  await NodeFSP.writeFile(NodePath.join(input, "d.node"), Buffer.alloc(500_000));
  const versions = [];
  for (const [prefix, hook] of [
    [111, zipHook],
    [17_321, dmgHook],
  ] as const) {
    const file = NodePath.join(root.path, `${prefix}.zip`);
    await NodeFSP.writeFile(NodePath.join(input, "a"), Buffer.alloc(prefix, 42));
    await createPackageWithOptions(input, `${file}.asar`, { unpack: "**/*.node" });
    const asar = await NodeFSP.readFile(`${file}.asar`);
    const { event } = await fixture(file, asar);
    const before = await chunks(file);
    // Exercise both ways the release builder can produce this ZIP, including the configured hook.
    if (typeof hook !== "string") throw new Error("Missing Mac update ZIP hook");
    const { default: optimize }: { default: typeof artifactBuildCompleted } = await import(
      NodeURL.pathToFileURL(hook).href
    );
    await optimize(event);
    const bytes = await NodeFSP.readFile(file);
    assert.deepStrictEqual(event.updateInfo, {
      size: bytes.length,
      sha512: NodeCrypto.createHash("sha512").update(bytes).digest("base64"),
    });
    assertBlockmapDescribesPayload(`${file}.blockmap`, file);
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const packed = zip.file(member);
    assert.isNotNull(packed);
    assert.isTrue(asar.equals(await packed.async("nodebuffer")));
    assert.equal(packed.unixPermissions, 0o100644);
    assert.equal(zip.file(executable)?.unixPermissions, 0o100755);
    assert.equal(await zip.file(executable)?.async("string"), "binary");
    assert.equal(zip.file(link)?.unixPermissions, 0o120777);
    assert.equal(await zip.file(link)?.async("string"), "A");
    versions.push({ before, after: await chunks(file) });
  }
  const [old, next] = versions;
  assert.isDefined(old);
  assert.isDefined(next);
  assert.isAbove(reusableBytes(old.after, next.after), 0.5 * stable.length);
  assert.isAbove(reusableBytes(old.after, next.after), reusableBytes(old.before, next.before));
}

// Exercise the real ArchiveTarget → PublishManager handoff, not just the hook's event.
// This runs Apple's ditto on the native Mac build; other hosts cover the hook above.
it.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "writes the final ZIP's hashes to the actual update feed",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-feed-"));
    const contents = NodePath.join(root.path, "Scient.app", "Contents");
    const input = NodePath.join(root.path, "inputs");
    await NodeFSP.mkdir(NodePath.join(contents, "Resources"), { recursive: true });
    await NodeFSP.mkdir(input);
    const asset = Buffer.alloc(350_000, 42);
    await NodeFSP.writeFile(NodePath.join(input, "asset"), asset);
    const asar = NodePath.join(contents, "Resources", "app.asar");
    await createPackageWithOptions(input, asar, {});
    await NodeFSP.writeFile(
      NodePath.join(contents, "Info.plist"),
      "<plist><dict><key>CFBundleName</key><string>Scient</string></dict></plist>",
    );
    await NodeFSP.writeFile(
      NodePath.join(root.path, "package.json"),
      JSON.stringify({
        name: "scient-fixture",
        version: "0.0.1",
        type: "module",
        main: "index.js",
        build: {
          productName: "Scient",
          appId: "local.scient.fixture",
          electronVersion: desktop("electron/package.json").version,
          mac: { target: ["zip"], identity: null },
          publish: [{ provider: "github", owner: "local", repo: "fixture" }],
          artifactBuildCompleted: NodeURL.fileURLToPath(
            new URL("./macUpdateZip.ts", import.meta.url),
          ),
        },
      }),
    );
    NodeChildProcess.execFileSync(
      process.execPath,
      [
        desktop.resolve("electron-builder/cli.js"),
        "--mac",
        "zip",
        "--prepackaged",
        NodePath.join(root.path, "Scient.app"),
        "--publish",
        "never",
      ],
      {
        cwd: root.path,
        env: { PATH: process.env.PATH, HOME: root.path, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
        timeout: 20_000,
      },
    );
    const dist = NodePath.join(root.path, "dist");
    const feed = parse(await NodeFSP.readFile(NodePath.join(dist, "latest-mac.yml"), "utf8"));
    const file = NodePath.join(dist, feed.path);
    const bytes = await NodeFSP.readFile(file);
    // A feed for the untouched builder output would also be self-consistent. Require the
    // last asset to be independently decompressible after the ASAR header's full flush.
    const boundary = bytes.indexOf(
      Buffer.from([0, 0, 255, 255]),
      bytes.indexOf(member) + member.length,
    );
    assert.isAbove(boundary, 0);
    assert.isTrue(NodeZlib.inflateRawSync(bytes.subarray(boundary + 4)).equals(asset));
    const sha512 = NodeCrypto.createHash("sha512").update(bytes).digest("base64");
    assert.equal(feed.sha512, sha512);
    expect(feed.files[0]).toMatchObject({ url: feed.path, size: bytes.length, sha512 });
    assertBlockmapDescribesPayload(`${file}.blockmap`, file);
    const extracted = NodePath.join(root.path, "extracted");
    NodeChildProcess.execFileSync("/usr/bin/ditto", ["-x", "-k", file, extracted]);
    assert.isTrue(
      (await NodeFSP.readFile(asar)).equals(
        await NodeFSP.readFile(NodePath.join(extracted, member)),
      ),
    );
  },
);

it("does not relocate split or ZIP64 entries even with a classic end record", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-layout-"));
  const file = NodePath.join(root.path, "Scient.zip");
  const input = NodePath.join(root.path, "inputs");
  await NodeFSP.mkdir(input);
  await NodeFSP.writeFile(NodePath.join(input, "asset"), Buffer.alloc(350_000, 42));
  await createPackageWithOptions(input, `${file}.asar`, {});
  const asar = await NodeFSP.readFile(`${file}.asar`);
  const { event } = await fixture(file, asar);
  const zip = new JSZip().file(member, asar, { compression: "DEFLATE", createFolders: false });
  const classic = await zip.generateAsync({ type: "nodebuffer" });
  const central = classic.readUInt32LE(classic.length - 6);
  // Insert one extra field into the only member, adjusting the directory location or length.
  function extraField(local: boolean) {
    const at = (local ? 30 : central + 46) + member.length;
    const data = Buffer.concat([
      classic.subarray(0, at),
      Buffer.from([1, 0, 0, 0]),
      classic.subarray(at),
    ]);
    data.writeUInt16LE(4, local ? 28 : central + 30);
    const field = data.length - (local ? 6 : 10);
    data.writeUInt32LE(data.readUInt32LE(field) + 4, field);
    return data;
  }
  const split = Buffer.from(classic);
  split.writeUInt16LE(1, central + 34);
  const local45 = Buffer.from(classic);
  local45.writeUInt8(45, 4);
  for (const original of [split, local45, extraField(false), extraField(true)]) {
    await NodeFSP.writeFile(file, original);
    event.updateInfo = await buildBlockMap(file, "gzip", `${file}.blockmap`);
    await artifactBuildCompleted(event);
    assert.isTrue(original.equals(await NodeFSP.readFile(file)));
    assertBlockmapDescribesPayload(`${file}.blockmap`, file);
  }
});

it("preserves the original ZIP on fallback or when the original blockmap is missing", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-zip-"));
  const file = NodePath.join(root.path, "Scient.zip");
  const input = NodePath.join(root.path, "inputs");
  await NodeFSP.mkdir(input);
  const opaque = Buffer.alloc(300_000, 42);
  await NodeFSP.writeFile(NodePath.join(input, "large"), opaque);
  await createPackageWithOptions(input, `${file}.asar`, {});
  const asar = await NodeFSP.readFile(`${file}.asar`);
  await NodeFSP.writeFile(NodePath.join(input, "a"), Buffer.alloc(160_000, 1));
  await NodeFSP.writeFile(NodePath.join(input, "b"), Buffer.alloc(160_000, 2));
  await createPackageWithOptions(input, `${file}.small.asar`, { unpack: "large" });
  const small = await NodeFSP.readFile(`${file}.small.asar`);
  const fallbacks = [
    [opaque, "DEFLATE"],
    [asar, "STORE"],
    [small, "DEFLATE"],
    [asar.subarray(0, asar.length - 1), "DEFLATE"],
  ] as const;
  for (const [payload, compression] of fallbacks) {
    const { event, original } = await fixture(file, payload, compression);
    await artifactBuildCompleted(event);
    assert.isTrue(original.equals(await NodeFSP.readFile(file)));
    assertBlockmapDescribesPayload(`${file}.blockmap`, file);
  }
  const { event, original } = await fixture(file, asar);
  await artifactBuildCompleted({ ...event, target: { name: "dmg" } });
  await artifactBuildCompleted({
    ...event,
    packager: { ...event.packager, platform: { buildConfigurationKey: "linux" } },
  });
  assert.isTrue(original.equals(await NodeFSP.readFile(file)));
  await NodeFSP.unlink(`${file}.blockmap`);
  await expect(artifactBuildCompleted(event)).rejects.toThrow(/ENOENT/);
  assert.isTrue(original.equals(await NodeFSP.readFile(file)));
  const files = await NodeFSP.readdir(root.path);
  assert.isFalse(files.some((entry) => entry.startsWith(".mac-update-zip-")));
});
