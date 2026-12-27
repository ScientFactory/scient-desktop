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
  git("update-ref", "refs/remotes/origin/main", base);
  const queue = (head, baseSha = base, baseRef = "refs/heads/main") =>
    notesOnly({
      cwd,
      head,
      eventName: "merge_group",
      event: { merge_group: { head_sha: head, base_sha: baseSha, base_ref: baseRef } },
    });
  return { cwd, git, base, commit, queue };
}

test("a literal edit qualifies against the tested PR merge's first parent and the queue base", (t) => {
  const { cwd, base, commit, queue } = fixture(t);
  const branch = commit(updated, base);
  const head = commit(updated, base, branch);
  const event = { pull_request: { head: { sha: branch }, base: { sha: branch, ref: "main" } } };
  assert.equal(notesOnly({ cwd, head, eventName: "pull_request", event }), true);
  for (const eventName of ["push", "schedule", "workflow_dispatch"])
    assert.equal(notesOnly({ cwd, head, eventName, event }), false);
  assert.equal(notesOnly({ cwd, head: branch, eventName: "pull_request", event }), false);
  assert.equal(queue(head), true);
  assert.equal(queue(head, branch), false);
  assert.equal(queue(head, "unknown"), false);
  fs.writeFileSync(path.join(cwd, "other.ts"), "code");
  assert.equal(queue(commit(updated)), false);
});

test("a later HEADGREEN entry cannot qualify unmerged code with only a catalog check", (t) => {
  const { git, cwd, base, commit, queue } = fixture(t);
  const notes = commit(updated, base);
  fs.writeFileSync(path.join(cwd, "code.ts"), "export const change = true;");
  const ahead = commit(original, base);
  const combined = commit(updated, ahead, notes);
  assert.equal(queue(combined, ahead), false);
  git("update-ref", "refs/remotes/origin/main", ahead);
  assert.equal(queue(combined, ahead), true);
  git("update-ref", "-d", "refs/remotes/origin/main");
  assert.equal(queue(combined, ahead), false);
});

test("stable and other targets keep their required matrix checks", (t) => {
  const { cwd, base, commit, queue } = fixture(t);
  const branch = commit(updated, base);
  const head = commit(updated, base, branch);
  for (const ref of ["release/stable", "feature", ""]) {
    const event = { pull_request: { head: { sha: branch }, base: { ref, sha: base } } };
    assert.equal(notesOnly({ cwd, head, eventName: "pull_request", event }), false);
    assert.equal(queue(head, base, "refs/heads/" + ref), false);
  }
});

test("code, other exports, nonliteral bases and non-regular edits keep the normal tests", (t) => {
  const { git, base, commit, queue } = fixture(t);
  for (const body of [
    "[getNotes()]",
    "[...notes]",
    "[{title: `template`}]",
    '[{ title: "hi" + run() }]',
    '[{ [run()]: "x" }]',
    '[{ get title() { return "x" } }]',
    "[]",
  ])
    assert.equal(queue(commit(prefix + body + suffix)), false, body);
  const code = commit("run();\n" + updated);
  assert.equal(queue(code), false);
  assert.equal(queue(commit(updated + "run();\n")), false);
  git("update-ref", "refs/remotes/origin/main", code);
  assert.equal(queue(commit(updated), code), false);
  git("update-ref", "refs/remotes/origin/main", base);
  git("update-index", "--chmod=+x", CATALOG);
  assert.equal(queue(git("commit-tree", git("write-tree"), "-m", "mode")), false);
  const deleted = commit(null);
  assert.equal(queue(deleted), false);
  git("update-ref", "refs/remotes/origin/main", deleted);
  assert.equal(queue(base, deleted), false);
});
