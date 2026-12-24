// oxlint-disable effecttsgo/node-builtin-import -- exercises the real CLI in isolated Git directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, assert, it } from "@effect/vitest";

function setup() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-changed-check-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", env });
  const write = (file: string, text: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, file), text);
  };
  git("init", "--quiet");
  // An empty commit on a remote's main is the base, so every fixture file counts as changed.
  git("commit", "--quiet", "--allow-empty", "--message", "base");
  git("remote", "add", "origin", NodePath.join(root, "missing"));
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(
    "scripts/check-changed.ts",
    NodeFS.readFileSync(new URL("./check-changed.ts", import.meta.url), "utf8"),
  );
  write(
    "scripts/check-changed-command.ts",
    NodeFS.readFileSync(new URL("./check-changed-command.ts", import.meta.url), "utf8"),
  );
  write(
    ".github/scripts/ci-changes.cjs",
    NodeFS.readFileSync(new URL("../.github/scripts/ci-changes.cjs", import.meta.url), "utf8"),
  );
  write("pnpm-workspace.yaml", "packages:\n");
  write(
    "package.json",
    '{"type":"module","scripts":{"knip:check:files":"knip --include files","knip:check:exports":"knip --exports"}}\n',
  );
  NodeFS.mkdirSync(NodePath.join(root, "node_modules"), { recursive: true });
  // The script's own dependencies (Effect, typescript-legacy) resolve beside it.
  NodeFS.symlinkSync(
    NodeURL.fileURLToPath(new URL("./node_modules/", import.meta.url)),
    NodePath.join(root, "scripts/node_modules"),
    "junction",
  );
  write(
    ".git/info/exclude",
    "/scripts/\n/node_modules/\n/pnpm-workspace.yaml\n/package.json\n/preload.mjs\n/calls.jsonl\n/.github/scripts/ci-changes.cjs\n",
  );
  // Only the expensive vp gates are replaced. The base lookup and path output
  // come from real Git; Node-runner tests execute in a real child process.
  write(
    "preload.mjs",
    `
import ChildProcess from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const spawn = ChildProcess.spawn;
// Stand-ins are real child processes, so the Effect spawner sees ordinary exits.
const exitWith = (stdout, options) =>
  spawn(process.execPath, ["-e", \`process.stdout.write(\${JSON.stringify(stdout)})\`], options);
ChildProcess.spawn = (command, args, options) => {
  if (command !== "vp") return spawn(command, args, options);
  fs.appendFileSync(new URL("./calls.jsonl", import.meta.url), JSON.stringify(args) + "\\n");
  return exitWith("", options);
};
syncBuiltinESMExports();
`,
  );
  return {
    write,
    git,
    run: () =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--import",
          NodePath.join(root, "preload.mjs"),
          NodePath.join(root, "scripts/check-changed.ts"),
        ],
        { cwd: root, encoding: "utf8", env },
      ),
    calls: () => {
      const file = NodePath.join(root, "calls.jsonl");
      return NodeFS.existsSync(file)
        ? NodeFS.readFileSync(file, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[])
        : [];
    },
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

it.each([
  ["cjs", false],
  ["mjs", true],
] as const)("propagates the actual Node %s test outcome: passes=%s", (extension, passes) => {
  using fixture = setup();
  const file = `.github/scripts/fixture.test.${extension}`;
  fixture.write(
    file,
    `${extension === "cjs" ? 'const { test } = require("node:test");' : 'import { test } from "node:test";'}
test("node fixture", () => { ${passes ? "" : 'throw new Error("synthetic failure");'} });\n`,
  );
  const result = fixture.run();
  assert.strictEqual(result.status, passes ? 0 : 1, result.stdout + result.stderr);
  assert.include(result.stdout, "node fixture");
  assert.isFalse(fixture.calls().some((args) => args[0] === "test" && args.includes(file)));
});

it("invalidates a passing cache when a real Node suite starts failing and never caches that failure", () => {
  using fixture = setup();
  const file = ".github/scripts/cache.test.mjs";
  fixture.write(file, 'import { test } from "node:test";\ntest("cache transition", () => {});\n');
  fixture.git("add", "--", file);
  const first = fixture.run();
  assert.strictEqual(first.status, 0, first.stdout + first.stderr);
  assert.include(first.stdout, "cache transition");
  const cached = fixture.run();
  assert.strictEqual(cached.status, 0, cached.stdout + cached.stderr);
  assert.include(cached.stdout, "Nothing changed since the last passing run.");

  fixture.write(
    file,
    'import { test } from "node:test";\ntest("cache transition", () => { throw new Error("changed suite fails"); });\n',
  );
  for (const result of [fixture.run(), fixture.run()]) {
    assert.strictEqual(result.status, 1, result.stdout + result.stderr);
    assert.include(result.stdout, "changed suite fails");
    assert.notInclude(result.stdout, "Nothing changed since the last passing run.");
  }
});

// Hooks export GIT_DIR and GIT_INDEX_FILE, and user config or the default
// ~/.config/git/ignore can ignore or sign fixture files.
// Git for Windows rejects the null device as a config path, so use an empty file.
const emptyConfigDir = NodeFS.mkdtempSync(
  NodePath.join(NodeOS.tmpdir(), "t3-check-changed-config-"),
);
const emptyConfig = NodePath.join(emptyConfigDir, "empty.gitconfig");
NodeFS.writeFileSync(emptyConfig, "");
afterAll(() => NodeFS.rmSync(emptyConfigDir, { recursive: true, force: true }));
const fixtureConfig = {
  "core.excludesFile": emptyConfig,
  "user.name": "Fixture",
  "user.email": "fixture@example.invalid",
};
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: String(Object.keys(fixtureConfig).length),
  ...Object.fromEntries(
    Object.entries(fixtureConfig).flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ),
};
