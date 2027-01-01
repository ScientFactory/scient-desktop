import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { GATES, runGates } from "./ci-gates.mjs";

const test = NodeTest.default;
const assert = NodeAssert.default;

test("a gate whose tests or detection fail reports nothing, and the others still do", async (t) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ci-gates-test-"));
  t.after(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
  const file = (name, text) => NodeFS.writeFileSync(NodePath.join(directory, name), text);
  file("pass.test.mjs", "");
  file("fail.test.mjs", "process.exit(1);");
  const write = (line) =>
    `require("node:fs").appendFileSync(process.env.GITHUB_OUTPUT, ${JSON.stringify(line)});`;
  file("says-no.cjs", write("changed=false\nplatforms=none\n"));
  file("breaks.cjs", `${write("changed=false\n")} process.exit(1);`);
  const gate = (name, tests, script, rest = {}) => ({
    name,
    title: name,
    test: tests,
    detect: [script],
    ...rest,
  });
  // Node skips a nested `node --test` that inherits this.
  const { NODE_TEST_CONTEXT: _, ...inherited } = process.env;
  const results = await runGates(
    [
      gate("good", "pass.test.mjs", "says-no.cjs"),
      gate("untested", "fail.test.mjs", "says-no.cjs"),
      gate("broken", "pass.test.mjs", "breaks.cjs"),
      gate("other-event", "pass.test.mjs", "says-no.cjs", { events: ["push"] }),
    ],
    { directory, env: { ...inherited, GITHUB_EVENT_NAME: "pull_request" } },
  );
  assert.deepEqual(
    results.map(({ gate: { name }, ok, outputs }) => [name, ok, outputs]),
    [
      ["good", true, ["changed=false", "platforms=none"]],
      ["untested", false, []],
      ["broken", false, []],
    ],
  );
  assert.deepEqual(
    GATES.filter((entry) => entry.advisory).map((entry) => entry.name),
    ["macos_overleaf", "mobile_compiler", "notes"],
  );
});

// A moved file keeps its old name in a gate, which then silently stops selecting its lanes. Git's
// list is compared, not the disk: a Mac's ignores case.
test("every repository path a gate names exists", () => {
  const root = NodePath.resolve(import.meta.dirname, "../..");
  const files = NodeChildProcess.execFileSync("git", ["ls-files"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\n");
  const missing = NodeFS.readdirSync(import.meta.dirname)
    .filter((name) => /\.[cm]js$/.test(name) && !name.includes(".test."))
    .flatMap((name) => {
      const source = NodeFS.readFileSync(NodePath.join(import.meta.dirname, name), "utf8");
      const named = source.matchAll(
        /"((?:apps|packages|scripts|infra|native|patches|\.github)\/[^"*${}\s]+)"/g,
      );
      return Array.from(named, ([, path]) => path)
        .filter((path) => !files.some((file) => file.startsWith(path)))
        .map((path) => `${name}: ${path}`);
    });
  assert.deepEqual(missing, []);
});
