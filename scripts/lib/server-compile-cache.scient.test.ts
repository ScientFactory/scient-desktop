// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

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
      NodeFS.writeFileSync(NodePath.join(dist, "server-fixture.mjs"), "export const answer = 43;");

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
        ["binCli-fixture.mjs", ...chunks.slice(0, keptChunks), "server-fixture.mjs"].map(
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
