import "./git-fixture-env.cjs";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { needsMobileCompiler } from "./mobile-compiler-ci-gate.mjs";

const script = NodeURL.fileURLToPath(new URL("./mobile-compiler-ci-gate.mjs", import.meta.url));

NodeTest.test("everything the React Compiler check reads runs it, and nothing else does", () => {
  for (const path of [
    "apps/mobile/src/features/threads/ThreadFeed.tsx",
    "apps/mobile/src/reactCompilerCoverage.worker.mts",
    "apps/mobile/babel.config.js",
    "apps/mobile/metro.base.js",
    "apps/mobile/gt.config.json",
    "packages/client-runtime/package.json",
    "packages/shared/src/testing/providerEnv.ts",
    "patches/expo-audio@58.0.12.patch",
    // Without both revisions nobody can tell whose dependencies changed.
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package.json",
    "tsconfig.base.json",
    "vite.package.config.ts",
    ".github/workflows/ci.yml",
  ])
    NodeAssert.equal(needsMobileCompiler(["docs/README.md", path]), true, path);
  NodeAssert.equal(
    needsMobileCompiler([
      "apps/web/src/components/ChatView.tsx",
      "apps/mobile-nitro/src/App.tsx",
      "packages/client-runtime/src/state/threads.ts",
      "packages/shared/src/HostProcess.ts",
      "docs/operations/mobile-release.md",
      "scripts/check-changed.ts",
    ]),
    false,
  );
});

NodeTest.test("a run skips it only for a change that was fully seen", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mobile-compiler-gate-"));
  try {
    const git = (...args) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=CI", "-c", "user.email=ci@example.invalid", ...args],
        { cwd, encoding: "utf8" },
      ).trim();
    const commit = (file, ...parents) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cwd, file), file);
      git("add", "-A");
      const on = parents.flatMap((parent) => ["-p", parent]);
      return git("commit-tree", git("write-tree"), ...on, "-m", "test");
    };
    const event = NodePath.join(cwd, ".git", "event.json");
    const output = NodePath.join(cwd, ".git", "output");
    const gate = (eventName, head, payload) => {
      NodeFS.writeFileSync(event, JSON.stringify(payload));
      NodeFS.rmSync(output, { force: true });
      const result = NodeChildProcess.spawnSync(process.execPath, [script], {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: eventName,
          GITHUB_EVENT_PATH: event,
          GITHUB_OUTPUT: output,
          GITHUB_SHA: head,
        },
      });
      NodeAssert.equal(result.status, 0, result.stderr);
      return NodeFS.readFileSync(output, "utf8");
    };
    const queue = (head, base) =>
      gate("merge_group", head, { merge_group: { head_sha: head, base_sha: base } });
    git("init", "-q");
    const main = commit("README.md");
    const web = commit("apps/web/src/a.ts", main);
    const merge = commit("apps/web/src/a.ts", main, web);
    const pull = { pull_request: { head: { sha: web }, base: { sha: main } } };
    NodeAssert.equal(gate("pull_request", merge, pull), "changed=false\n");
    NodeAssert.equal(queue(web, main), "changed=false\n");
    // Main, nightly and manual runs are what catches an input this list misses.
    for (const eventName of ["push", "schedule", "workflow_dispatch"])
      NodeAssert.equal(gate(eventName, web, { before: main }), "changed=true\n", eventName);
    const mobile = commit("apps/mobile/src/b.tsx", main);
    NodeAssert.equal(queue(mobile, main), "changed=true\n");
    NodeAssert.equal(queue(web, "0".repeat(40)), "changed=true\n");
    NodeAssert.equal(gate("pull_request", merge, {}), "changed=true\n");
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
