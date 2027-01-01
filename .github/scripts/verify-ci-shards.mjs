// SCIENT-FORK:START — verify the configured sequencers against Vitest's real file discovery.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { createVitest } from "vite-plus/test/node";

import ciQueueReuse from "./ci-queue-reuse.cjs";
import { LISTS } from "./shared-test-files.mjs";

const { SHARDS } = ciQueueReuse;

const root = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
const summary = {};
const relativeTo = (cwd) => (file) => NodePath.relative(cwd, file.moduleId).replaceAll("\\", "/");

// A file that no project includes would otherwise run nowhere without a word.
function assertEveryFileDiscovered(workspace, cwd, files) {
  const discovered = new Set(files.map(relativeTo(cwd)));
  const tracked = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => /\.(?:test|spec|story)\.[cm]?[jt]sx?$/u.test(file))
    .filter((file) => NodeFS.existsSync(NodePath.join(cwd, file)));
  NodeAssert.deepEqual(
    tracked.filter((file) => !discovered.has(file)),
    [],
    `${workspace}: test files that no project runs`,
  );
}

async function withVitest(cwd, use) {
  process.chdir(cwd);
  const ctx = await createVitest({
    root: cwd,
    config: NodePath.join(cwd, "vite.config.ts"),
    watch: false,
  });
  try {
    await use(ctx, await ctx.globTestSpecifications());
  } finally {
    await ctx.close();
  }
}

try {
  // The suites that run on one runner: each file in one project, the listed ones in `unit-pure`.
  for (const workspace of Object.keys(LISTS).filter((dir) => !SHARDS[NodePath.basename(dir)])) {
    const cwd = NodePath.join(root, workspace);
    await withVitest(cwd, (_ctx, files) => {
      const key = relativeTo(cwd);
      assertEveryFileDiscovered(workspace, cwd, files);
      NodeAssert.equal(
        new Set(files.map(key)).size,
        files.length,
        `${workspace}: a file runs in two projects`,
      );
      const shared = files.filter((file) => file.project.name === "unit-pure").map(key);
      NodeAssert.deepEqual(
        shared.sort(),
        JSON.parse(NodeFS.readFileSync(NodePath.join(root, LISTS[workspace]), "utf8")),
      );
      summary[workspace] = { files: files.length, shared: shared.length };
    });
  }
  // Printed for files without a recorded time; the sequencers estimate those from their cases.
  for (const [suite, fallback] of [
    ["server", 0.6],
    ["web", 1],
  ]) {
    const count = SHARDS[suite];
    const cwd = NodePath.join(root, "apps", suite);
    await withVitest(cwd, async (ctx, files) => {
      const Sequencer = ctx.config.sequence.sequencer;
      const sequencer = new Sequencer(ctx);
      const weights = JSON.parse(
        NodeFS.readFileSync(NodePath.join(cwd, "src/testUtils/shardWeights.json"), "utf8"),
      );
      const key = relativeTo(cwd);
      assertEveryFileDiscovered(suite, cwd, files);
      const seen = new Map();
      const shards = [];
      for (let index = 1; index <= count; index++) {
        ctx.config.shard = { index, count };
        const picked = await sequencer.shard([...files]);
        const reversed = await sequencer.shard(files.toReversed());
        NodeAssert.deepEqual(
          picked.map(key).sort(),
          reversed.map(key).sort(),
          `${suite}: discovery order changed the partition`,
        );
        for (const file of picked) seen.set(file, (seen.get(file) ?? 0) + 1);
        shards.push({
          index,
          files: picked.length,
          seconds: Number(
            picked.reduce((sum, file) => sum + (weights[key(file)] ?? fallback), 0).toFixed(3),
          ),
        });
      }
      NodeAssert.equal(seen.size, files.length, `${suite}: omitted or invented specifications`);
      for (const file of files)
        NodeAssert.equal(seen.get(file), 1, `${suite}: ${key(file)} must run exactly once`);
      summary[suite] = { files: files.length, shards };
    });
  }
} finally {
  process.chdir(root);
}
console.log(JSON.stringify(summary, null, 2));
// SCIENT-FORK:END
