// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { cacheKey } from "./server-compile-cache.ts";
import { seedWindowsCache } from "./windows-server-compile-cache.ts";

const helper = new URL("./server-compile-cache.ts", import.meta.url).href;

it("uses the original encoded ESM URL only when the Windows cache is on another drive", () => {
  const active = String.raw`C:\Temp\cache`;
  const module = String.raw`\Program Files\Scient#\resources\server.asar\apps\server\dist\server.mjs`;
  // Node 24's ESM CRC32 inputs: file:///D:/Program%20Files/Scient%23/... vs ..\..\Program Files\Scient#\...
  expect(cacheKey(active, `D:${module}`, NodePath.win32)).toBe("213954ec");
  expect(cacheKey(active, `C:${module}`, NodePath.win32)).toBe("20fd0e7a");
});

it("tolerates a second launch publishing and retiring the same entries mid-seed", () => {
  using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "scient-seed-race-"));
  const active = NodePath.join(home.path, "active");
  NodeFS.mkdirSync(active);
  const source = NodePath.join(home.path, "prepared");
  NodeFS.writeFileSync(source, "new bytes");
  const current = { source, key: "12345678", digest: undefined };
  const old = { ...current, key: "87654321" };
  seedWindowsCache(active, [old]);
  // The competing launch completes after the outer launch took its directory snapshot, so the
  // new entry already exists by the time the latter links it, and the old one is already gone.
  seedWindowsCache(active, [
    {
      ...current,
      get digest() {
        seedWindowsCache(active, [current]);
        return current.digest;
      },
    },
  ]);
  expect(NodeFS.readFileSync(NodePath.join(active, current.key), "utf8")).toBe("new bytes");
  expect(NodeFS.existsSync(NodePath.join(active, old.key))).toBe(false);
  expect(NodeFS.readdirSync(active).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("migrates legacy seeds and prunes only superseded prepared chunk names", () => {
  using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "scient-legacy-seed-"));
  const active = NodePath.join(home.path, "active");
  NodeFS.mkdirSync(active);
  const source = NodePath.join(home.path, "prepared");
  const server = { source, key: "12345678", digest: undefined };
  const retired = { source, key: "12345679", digest: undefined };
  const runtimeOnly = NodePath.join(active, "abcdef12");
  const destination = NodePath.join(active, server.key);
  NodeFS.writeFileSync(source, "v1");
  NodeFS.writeFileSync(destination, "old unmarked runtime file");
  NodeFS.writeFileSync(runtimeOnly, "runtime only");
  seedWindowsCache(active, [server, retired]);
  expect(NodeFS.readFileSync(destination, "utf8")).toBe("v1");

  NodeFS.renameSync(source, `${source}.old`);
  NodeFS.writeFileSync(source, "v2");
  seedWindowsCache(active, [server]);
  expect(NodeFS.readFileSync(destination, "utf8")).toBe("v2");
  expect(NodeFS.readFileSync(`${source}.old`, "utf8")).toBe("v1");
  expect(NodeFS.readFileSync(runtimeOnly, "utf8")).toBe("runtime only");
  expect(NodeFS.existsSync(NodePath.join(active, retired.key))).toBe(false);
});

it.each([false, true])(
  "refreshes Windows bytecode after an in-place update, without churning Node replacements (EXDEV: %s)",
  (crossVolume) => {
    using home = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "scient-seed-"));
    const root = NodeFS.realpathSync(home.path);
    const resources = NodePath.join(root, "resources");
    const dist = NodePath.join(resources, "server.asar/apps/server/dist");
    const prepared = NodePath.join(resources, "server-compile-cache");
    const active = NodePath.join(root, "active");
    NodeFS.mkdirSync(dist, { recursive: true });
    NodeFS.mkdirSync(active);
    const run = (code: string) => {
      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import fs from "node:fs";
           import { syncBuiltinESMExports } from "node:module";
           import { generatePreparedServerCache, seedPreparedCache, runtimeIdentity } from ${JSON.stringify(helper)};
           Object.defineProperty(process, "platform", { value: "win32" });
           if (${crossVolume}) {
             fs.linkSync = () => { throw Object.assign(new Error("different drive"), { code: "EXDEV" }); };
             syncBuiltinESMExports();
           }
           const resources = ${JSON.stringify(resources)};
           const seed = () => seedPreparedCache(${JSON.stringify(prepared)}, ${JSON.stringify(active)}, runtimeIdentity());
           ${code}`,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            NODE_COMPILE_CACHE: undefined,
            NODE_DISABLE_COMPILE_CACHE: undefined,
          },
        },
      );
      expect(result.status, result.stderr).toBe(0);
    };
    const cli = NodePath.join(dist, "binCli-fixture.mjs");
    const server = NodePath.join(dist, "server.mjs");
    const installedCli = NodePath.join(active, cacheKey(active, cli));
    const installedServer = NodePath.join(active, cacheKey(active, server));
    const install = (answer: number) => {
      // Old hard links survive the installer replacing the resources tree at the same path.
      NodeFS.rmSync(prepared, { recursive: true, force: true });
      for (const file of [cli, server]) {
        NodeFS.writeFileSync(file, `export const answer = ${answer};`);
      }
      run("await generatePreparedServerCache(resources);");
    };
    const seed = () => run('if (!seed()) throw Error("not seeded");');
    const replaceCli = () => {
      NodeFS.unlinkSync(installedCli);
      NodeFS.writeFileSync(installedCli, "runtime replacement");
    };

    install(42);
    seed();
    const oldBytes = NodeFS.readFileSync(installedServer);
    replaceCli();
    seed();
    expect(NodeFS.readFileSync(installedCli, "utf8")).toBe("runtime replacement");
    install(43);
    const manifest: { entries: { file: string; module: string; digest: string }[] } = JSON.parse(
      NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
    );
    run(
      `if (seedPreparedCache(${JSON.stringify(prepared)}, ${JSON.stringify(active)}, "wrong-engine")) throw Error("wrong engine");`,
    );
    expect(NodeFS.readFileSync(installedServer)).toEqual(oldBytes);
    seed();
    expect(NodeFS.readFileSync(installedServer)).not.toEqual(oldBytes);
    for (const { module, file, digest } of manifest.entries) {
      const source = NodePath.join(prepared, file);
      expect(digest).toBe(NodeCrypto.hash("sha256", NodeFS.readFileSync(source)));
      const destination = NodePath.join(active, cacheKey(active, NodePath.join(resources, module)));
      expect(NodeFS.readFileSync(destination)).toEqual(NodeFS.readFileSync(source));
      expect(NodeFS.statSync(destination).ino === NodeFS.statSync(source).ino).toBe(!crossVolume);
    }
    replaceCli();
    NodeFS.unlinkSync(installedServer);
    seed();
    expect(NodeFS.readFileSync(installedCli, "utf8")).toBe("runtime replacement");
    expect(NodeFS.readFileSync(installedServer)).not.toEqual(oldBytes);
  },
);

it.each([
  { platform: "win32", keptChunks: 61 },
  { platform: "linux", keptChunks: 62 },
])(
  "keeps both server entrypoints and respects the bytecode budget on $platform",
  ({ platform, keptChunks }) => {
    const resources = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-cache-budget-")),
    );
    try {
      const dist = NodePath.join(resources, "server.asar/apps/server/dist");
      NodeFS.mkdirSync(dist, { recursive: true });
      const chunks = Array.from(
        { length: 62 },
        (_, index) => `chunk-${String(index).padStart(2, "0")}.mjs`,
      );
      for (const chunk of [...chunks, "a-uncached.mjs"]) {
        NodeFS.writeFileSync(NodePath.join(dist, chunk), "export const answer = 42;");
      }
      NodeFS.writeFileSync(
        NodePath.join(dist, "binCli-fixture.mjs"),
        chunks.map((chunk) => `import "./${chunk}";`).join("\n"),
      );
      NodeFS.writeFileSync(NodePath.join(dist, "server.mjs"), "export const answer = 43;");

      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import fs from "node:fs";
         import { syncBuiltinESMExports } from "node:module";
         Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
         const readdirSync = fs.readdirSync;
         fs.readdirSync = (path, ...args) => {
           const entries = readdirSync(path, ...args);
           return path === ${JSON.stringify(dist)} ? entries.sort().reverse() : entries;
         };
         syncBuiltinESMExports();
         const { generatePreparedServerCache } = await import(${JSON.stringify(new URL("./server-compile-cache.ts", import.meta.url).href)});
         await generatePreparedServerCache(${JSON.stringify(resources)});`,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            NODE_COMPILE_CACHE: undefined,
            NODE_DISABLE_COMPILE_CACHE: undefined,
          },
        },
      );
      expect(result.status, result.stderr).toBe(0);

      const prepared = NodePath.join(resources, "server-compile-cache");
      const manifest: { entries: { module: string; file: string }[] } = JSON.parse(
        NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
      );
      expect(manifest.entries.map((entry) => entry.module).sort()).toEqual(
        ["binCli-fixture.mjs", ...chunks.slice(0, keptChunks), "server.mjs"].map(
          (file) => `server.asar/apps/server/dist/${file}`,
        ),
      );
      expect(NodeFS.readdirSync(prepared).sort()).toEqual(
        ["manifest.json", ...manifest.entries.map((entry) => entry.file)].sort(),
      );
    } finally {
      NodeFS.rmSync(resources, { recursive: true, force: true });
    }
  },
);
