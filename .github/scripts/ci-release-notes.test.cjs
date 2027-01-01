require("./git-fixture-env.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CATALOG, notesOnly } = require("./ci-release-notes.cjs");

const prefix =
  'import type { ScientReleaseNote } from "./model";\nexport const SCIENT_RELEASE_NOTES = ';
const suffix = " as const satisfies readonly ScientReleaseNote[];\n";
const original = prefix + '[{version: "1.0.0",},]' + suffix;
const updated =
  prefix + '[{version: "1.0.1", highlights: [{ title: "Quote \\" and },", }], },]' + suffix;

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ci-notes-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@example.com", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const file = path.join(cwd, CATALOG);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  git("init", "-q");
  const commit = (text, ...parents) => {
    if (text === null) fs.unlinkSync(file);
    else fs.writeFileSync(file, text);
    git("add", "-A");
    return git(
      "commit-tree",
      git("write-tree"),
      ...parents.flatMap((p) => ["-p", p]),
      "-m",
      "test",
    );
  };
  const base = commit(original);
  // A pull request run of this content on `baseSha`: GitHub's merge of a branch that made it.
  const pull = (content, baseSha = base, baseRef = "main") => {
    const tree = `${content}^{tree}`;
    const branch = git("commit-tree", tree, "-p", baseSha, "-m", "branch");
    const head = git("commit-tree", tree, "-p", baseSha, "-p", branch, "-m", "merge");
    return notesOnly({
      cwd,
      head,
      eventName: "pull_request",
      event: { pull_request: { head: { sha: branch }, base: { sha: baseSha, ref: baseRef } } },
    });
  };
  return { cwd, git, base, commit, pull };
}

test("a literal edit qualifies against the tested PR merge's first parent", (t) => {
  const { cwd, base, commit, pull } = fixture(t);
  const branch = commit(updated, base);
  const head = commit(updated, base, branch);
  const event = { pull_request: { head: { sha: branch }, base: { sha: branch, ref: "main" } } };
  assert.equal(notesOnly({ cwd, head, eventName: "pull_request", event }), true);
  for (const eventName of ["push", "schedule", "workflow_dispatch"])
    assert.equal(notesOnly({ cwd, head, eventName, event }), false);
  assert.equal(notesOnly({ cwd, head: branch, eventName: "pull_request", event }), false);
  fs.writeFileSync(path.join(cwd, "other.ts"), "code");
  assert.equal(pull(commit(updated)), false);
});

test("stable and other targets keep their required matrix checks", (t) => {
  const { base, commit, pull } = fixture(t);
  const notes = commit(updated);
  assert.equal(pull(notes), true);
  for (const ref of ["release/stable", "feature", ""])
    assert.equal(pull(notes, base, ref), false, ref);
});

test("code, other exports, nonliteral bases and non-regular edits keep the normal tests", (t) => {
  const { git, base, commit, pull } = fixture(t);
  for (const body of [
    "[getNotes()]",
    "[...notes]",
    "[{title: `template`}]",
    '[{ title: "hi" + run() }]',
    '[{ [run()]: "x" }]',
    '[{ get title() { return "x" } }]',
    "[]",
  ])
    assert.equal(pull(commit(prefix + body + suffix)), false, body);
  const code = commit("run();\n" + updated);
  assert.equal(pull(code), false);
  assert.equal(pull(commit(updated + "run();\n")), false);
  assert.equal(pull(commit(updated), code), false);
  git("update-index", "--chmod=+x", CATALOG);
  assert.equal(pull(git("commit-tree", git("write-tree"), "-m", "mode")), false);
  const deleted = commit(null);
  assert.equal(pull(deleted), false);
  assert.equal(pull(base, deleted), false);
});
