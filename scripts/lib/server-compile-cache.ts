/* oxlint-disable t3code/no-global-process-runtime -- Runs in the packaged engine before an Effect runtime exists. */
// oxlint-disable effecttsgo/node-builtin-import -- drives Node's compile cache with node:module, v8 and zlib before an Effect runtime exists
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeV8 from "node:v8";
import * as NodeZlib from "node:zlib";
import * as NodeURL from "node:url";
import { enableRuntimeCompileCache } from "./compile-cache.ts";
// SCIENT-FORK:START — use the same file budget as payload validation.
import * as NodeCrypto from "node:crypto";
import { WINDOWS_SERVER_COMPILE_CACHE_FILE_LIMIT } from "./windows-payload.ts";
import { seedWindowsCache, type WindowsCacheEntry } from "./windows-server-compile-cache.ts";
// SCIENT-FORK:END

export const runtimeIdentity = () =>
  [
    process.versions.electron,
    process.version,
    process.platform,
    process.arch,
    NodeV8.cachedDataVersionTag(),
  ].join("-");

// Node 24's portable key is CRC32 of the one-byte ESM type followed by the relative filename.
// Generation verifies this against files produced by the packaged engine before shipping them.
// SCIENT-FORK:START — across Windows drives, compile_cache.cc's lexically_relative is empty,
// so GetOrInsert retains the original ESM URL passed by module_wrap.cc, not an absolute path.
export const cacheKey = (
  active: string,
  filename: string,
  paths: NodePath.PlatformPath = NodePath,
) => {
  const relative = paths.relative(active, filename);
  const portable = paths.isAbsolute(relative)
    ? NodeURL.pathToFileURL(filename, { windows: true }).href
    : relative;
  return NodeZlib.crc32(portable, NodeZlib.crc32(Buffer.from([1])))
    .toString(16)
    .padStart(8, "0");
};
// SCIENT-FORK:END

export function seedPreparedCache(prepared: string, active: string, runtime: string): boolean {
  try {
    const manifest: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
    );
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      !("format" in manifest) ||
      manifest.format !== 1 ||
      !("runtime" in manifest) ||
      manifest.runtime !== runtime ||
      !("entries" in manifest) ||
      !Array.isArray(manifest.entries) ||
      manifest.entries.length === 0
    )
      return false;
    // SCIENT-FORK:START — validate Windows manifest syntax before changing any cached bytes.
    const windows: WindowsCacheEntry[] | undefined = process.platform === "win32" ? [] : undefined;
    // SCIENT-FORK:END
    let checkExisting = false;
    for (const entry of manifest.entries) {
      if (
        typeof entry?.module !== "string" ||
        typeof entry?.file !== "string" ||
        !/^[a-f0-9]{8}$/.test(entry.file) ||
        !/^(app|server)\.asar\/apps\/server\/dist\/[^/\\]+\.mjs$/.test(entry.module)
      )
        return false;
      const source = NodePath.join(prepared, entry.file);
      // SCIENT-FORK:START — stable portable keys are not build identities on Windows.
      const key = cacheKey(active, NodePath.join(NodePath.dirname(prepared), entry.module));
      if (windows) {
        const digest: unknown = entry.digest;
        if (digest !== undefined && (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)))
          return false;
        windows.push({ source, key, digest });
        continue;
      }
      const destination = NodePath.join(active, key);
      // SCIENT-FORK:END
      if (checkExisting && NodeFS.existsSync(destination)) continue;
      try {
        // Node replaces cache files atomically. A directory link would instead allow writes into signed resources.
        NodeFS.symlinkSync(source, destination); // SCIENT-FORK: Windows links are published below.
      } catch {
        // Once a link already exists, check the remaining destinations before trying to create them.
        checkExisting = true;
      }
      if (!NodeFS.existsSync(destination)) return false;
    }
    // SCIENT-FORK: Windows links and volume-crossing copies share the same update receipt.
    if (windows) seedWindowsCache(active, windows);
    return true;
  } catch {
    return false;
  }
}

export function enablePreparedServerCache(entry: string, cacheRoot: string): boolean {
  try {
    const archive = entry.match(/^(.*[\\/](?:app|server)\.asar)[\\/]/)?.[1];
    if (!archive) return false;
    const resources = NodeFS.realpathSync(NodePath.dirname(archive));
    // Keep different installations and builds separate without reading or copying their source files.
    const prepared = NodePath.join(resources, "server-compile-cache");
    if (process.env.APPIMAGE && !NodeFS.existsSync(NodePath.join(prepared, "manifest.json")))
      return false;
    const identity = NodeZlib.crc32(resources).toString(16);
    NodeFS.mkdirSync(NodePath.join(cacheRoot, "server"), { recursive: true });
    if (process.env.APPIMAGE) {
      try {
        for (const candidate of NodeFS.readdirSync(NodePath.join(cacheRoot, "server"), {
          withFileTypes: true,
        })) {
          if (!candidate.isDirectory() || !candidate.name.startsWith("appimage-")) continue;
          const abandoned = NodePath.join(cacheRoot, "server", candidate.name);
          let hasStaleLink = false;
          // Node nests files under an engine/UID directory and can replace links with regular files.
          const removable = NodeFS.readdirSync(abandoned, { withFileTypes: true }).every(
            (engine) =>
              engine.isDirectory() &&
              NodeFS.readdirSync(NodePath.join(abandoned, engine.name), {
                withFileTypes: true,
              }).every((file) => {
                if (!/^[a-f0-9]{8}$/.test(file.name)) return false;
                if (!file.isSymbolicLink()) return file.isFile();
                const target = NodeFS.readlinkSync(
                  NodePath.join(abandoned, engine.name, file.name),
                );
                const mount = target.match(/^(.*[\\/]\.mount_[^/\\]+)[\\/]/)?.[1];
                if (
                  !mount ||
                  !NodePath.isAbsolute(target) ||
                  NodePath.basename(NodePath.dirname(target)) !== "server-compile-cache" ||
                  !/^[a-f0-9]{8}$/.test(NodePath.basename(target))
                )
                  return false;
                if (NodeFS.lstatSync(mount, { throwIfNoEntry: false })) return false;
                hasStaleLink = true;
                return true;
              }),
          );
          if (removable && hasStaleLink) NodeFS.rmSync(abandoned, { recursive: true, force: true });
        }
      } catch {
        // Concurrent removal or restricted permissions must not prevent enabling this launch's cache.
      }
    }
    const directory = process.env.APPIMAGE
      ? NodeFS.mkdtempSync(NodePath.join(cacheRoot, "server", "appimage-"))
      : NodePath.join(cacheRoot, "server", identity);
    if (process.env.APPIMAGE) {
      // Each mount has different module paths; discard its links rather than accumulating caches.
      process.once("exit", () => {
        try {
          NodeFS.rmSync(directory, { recursive: true, force: true });
        } catch {}
      });
    }
    const active = enableRuntimeCompileCache(cacheRoot, directory);
    if (!active) return false;
    const seeded = seedPreparedCache(prepared, active, runtimeIdentity());
    if (seeded) Reflect.set(globalThis, Symbol.for("t3code.preparedServerCache"), true);
    return true;
  } catch {
    return false;
  }
}

export async function generatePreparedServerCache(resourcesInput: string): Promise<void> {
  const resources = NodeFS.realpathSync(resourcesInput);
  const prepared = NodePath.join(resources, "server-compile-cache");
  const archive = NodeFS.existsSync(NodePath.join(resources, "server.asar"))
    ? "server.asar"
    : "app.asar";
  const dist = NodePath.join(resources, archive, "apps/server/dist");
  NodeFS.mkdirSync(prepared, { recursive: true });
  const result = NodeModule.enableCompileCache({ directory: prepared, portable: true });
  if (result.status !== NodeModule.constants.compileCacheStatus.ENABLED)
    throw new Error("Cannot enable release compile cache");
  const files = NodeFS.readdirSync(dist);
  const clis = files.filter((file) => /^binCli-.*\.mjs$/.test(file));
  if (clis.length > 1) throw new Error("Ambiguous bundled CLI entry");
  const cli = clis[0];
  if (!cli) throw new Error("Missing bundled server CLI");
  const server = "server.mjs";
  if (!files.includes(server)) throw new Error("Missing bundled server entry");
  await import(NodeURL.pathToFileURL(NodePath.join(dist, cli)).href);
  // The CLI loads the server dynamically; importing its declarative layers does not launch them.
  await import(NodeURL.pathToFileURL(NodePath.join(dist, server)).href);
  NodeModule.flushCompileCache();
  const active = NodeModule.getCompileCacheDir()!;
  // SCIENT-FORK:START — reserve one Windows payload file for manifest.json.
  const isWindows = process.platform === "win32";
  const candidates = isWindows ? new Set([cli, server, ...files.toSorted()]) : files;
  // Fingerprint the prepared bytes once at packaging time, never on the user's startup path.
  const entries: Array<{ module: string; file: string; digest?: string }> = [];
  for (const file of candidates) {
    if (!file.endsWith(".mjs")) continue;
    const key = cacheKey(active, NodePath.join(dist, file));
    const source = NodePath.join(active, key);
    if (!NodeFS.existsSync(source)) continue;
    NodeFS.copyFileSync(source, NodePath.join(prepared, key));
    entries.push({
      module: `${archive}/apps/server/dist/${file}`,
      file: key,
      ...(isWindows ? { digest: NodeCrypto.hash("sha256", NodeFS.readFileSync(source)) } : {}),
    });
    if (isWindows && entries.length === WINDOWS_SERVER_COMPILE_CACHE_FILE_LIMIT - 1) break;
  }
  // SCIENT-FORK:END
  if (![cli, server].every((file) => entries.some((entry) => entry.module.endsWith(`/${file}`))))
    throw new Error("Packaged engine cache key format is unsupported");
  NodeFS.writeFileSync(
    NodePath.join(prepared, "manifest.json"),
    JSON.stringify({ format: 1, runtime: runtimeIdentity(), entries }),
  );
  NodeFS.rmSync(active, { recursive: true });
}
