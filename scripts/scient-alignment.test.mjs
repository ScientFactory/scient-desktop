import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  alignmentFacts,
  extendAlignment,
  inspectAlignment,
  prepareOwnedConflicts,
  runAlignment,
  resolveReplaced,
  startAlignment,
} from "./scient-alignment.mjs";

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

function fixture({ conflict = true, cleanOverlap = false } = {}) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-alignment-test-"));
  directories.push(directory);
  const root = NodePath.join(directory, "repo");
  NodeFS.mkdirSync(root);
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("remote", "add", "origin", root);
  git("remote", "add", "upstream", root);
  git("config", "remote.upstream.pushurl", "DISABLED");
  NodeFS.writeFileSync(
    NodePath.join(root, "shared.txt"),
    cleanOverlap ? "first\na\nb\nc\nlast\n" : "base\n",
  );
  NodeFS.writeFileSync(
    NodePath.join(root, "package.json"),
    JSON.stringify({ scripts: { check: "old" }, dependencies: { example: "1.0.0" } }),
  );
  git("add", ".");
  git("commit", "-qm", "initial");
  const previous = git("rev-parse", "HEAD");
  git("branch", "official");
  git("switch", "-q", "official");
  NodeFS.writeFileSync(
    NodePath.join(root, "shared.txt"),
    cleanOverlap ? "official\na\nb\nc\nlast\n" : "official\n",
  );
  git("add", ".");
  git("commit", "-qm", "upstream behavior");
  const target = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/upstream/main", target);
  git("switch", "-q", "main");
  NodeFS.writeFileSync(
    NodePath.join(root, "upstream-state.json"),
    JSON.stringify({ updateMode: "thin-fork-merge", integrationBase: previous }),
  );
  if (conflict) NodeFS.writeFileSync(NodePath.join(root, "shared.txt"), "scient\n");
  if (cleanOverlap) {
    NodeFS.writeFileSync(NodePath.join(root, "shared.txt"), "first\na\nb\nc\nscient\n");
  }
  git("add", ".");
  git("commit", "-qm", "owned behavior");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  return { directory, root, git, previous, base, target };
}

describe("alignment workflow", () => {
  it("derives receipt facts from the committed merge, its tag and later owned-main catch-ups", () => {
    const f = fixture();
    f.git("tag", "v1.0.0-nightly", f.target);
    f.git("switch", "-q", "-c", "codex/facts");
    expect(
      NodeChildProcess.spawnSync("git", ["merge", "--no-ff", "--no-commit", f.target], {
        cwd: f.root,
      }).status,
    ).toBe(1);
    NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "composed\n");
    f.git("add", "shared.txt");
    f.git("commit", "-qm", "align");
    const merge = f.git("rev-parse", "HEAD");
    f.git("switch", "-q", "main");
    NodeFS.writeFileSync(NodePath.join(f.root, "owned.txt"), "later owned work\n");
    f.git("add", "owned.txt");
    f.git("commit", "-qm", "owned main advances");
    const ownedMain = f.git("rev-parse", "HEAD");
    f.git("switch", "-q", "codex/facts");
    f.git("merge", "-q", "--no-ff", "-m", "catch up", ownedMain);
    const catchUp = f.git("rev-parse", "HEAD");
    f.git("switch", "-q", "official");
    NodeFS.writeFileSync(NodePath.join(f.root, "official-later.txt"), "later upstream work\n");
    NodeFS.mkdirSync(NodePath.join(f.root, "apps", "web"), { recursive: true });
    const file = NodePath.join(f.root, "apps", "web", "save.ts");
    NodeFS.writeFileSync(file, "function save(){write(x, true)}");
    f.git("add", "official-later.txt", "apps");
    f.git("commit", "-qm", "later upstream behavior");
    const laterTarget = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/remotes/upstream/main", laterTarget);
    f.git("switch", "-q", "codex/facts");
    f.git("merge", "-q", "--no-ff", "-m", "extend", laterTarget);
    const extension = f.git("rev-parse", "HEAD");
    // Main lands the alignment and moves on; catching up with it is still an owned merge.
    f.git("switch", "-q", "main");
    f.git("merge", "-q", "--no-ff", "-m", "land alignment", extension);
    NodeFS.writeFileSync(NodePath.join(f.root, "owned-later.txt"), "owned work after landing\n");
    f.git("add", "owned-later.txt");
    f.git("commit", "-qm", "owned main after landing");
    const landedMain = f.git("rev-parse", "HEAD");
    f.git("switch", "-q", "codex/facts");
    f.git("merge", "-q", "--no-ff", "-m", "catch up after landing", landedMain);
    const laterCatchUp = f.git("rev-parse", "HEAD");

    const facts = alignmentFacts(merge, { cwd: f.root });
    expect(facts).toMatchObject({
      base: f.base,
      previous: f.previous,
      target: f.target,
      tagsAtTarget: ["v1.0.0-nightly"],
      commitCount: 1,
      incomingPaths: 1,
      overlappingPaths: 1,
      initiallyUnmerged: ["shared.txt"],
      merge,
      tree: f.git("rev-parse", `${merge}^{tree}`),
      laterMerges: [
        { merge: catchUp, merged: ownedMain, kind: "owned-main-catch-up" },
        { merge: extension, merged: laterTarget, kind: "official-extension" },
        { merge: laterCatchUp, merged: landedMain, kind: "owned-main-catch-up" },
      ],
    });
    expect(() => alignmentFacts(f.base, { cwd: f.root })).toThrow(/exactly two parents/u);
    expect(() => alignmentFacts(catchUp, { cwd: f.root })).toThrow(/not official history/u);
    // An extension change lost after the catch-up is reported even from a subdirectory.
    NodeFS.writeFileSync(file, "function save(){writeOwned(x)}");
    f.git("commit", "-qam", "lose priority");
    const run = (...args) =>
      NodeChildProcess.execFileSync(
        process.execPath,
        [
          NodePath.join(import.meta.dirname, "scient-alignment.mjs"),
          "facts",
          "--merge",
          merge,
          ...args,
        ],
        { cwd: NodePath.dirname(file), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    expect(run()).toContain("1 unclassified");
    const pending = JSON.parse(run("--pending"));
    const [key] = Object.keys(pending);
    expect(pending[key]).toMatchObject({
      kind: "open",
      scope: "module.save",
      path: "apps/web/save.ts",
    });
    NodeFS.mkdirSync(NodePath.join(f.root, "scripts"), { recursive: true });
    const decisions = NodePath.join(f.root, "scripts", "scient-alignment-decisions.json");
    NodeFS.writeFileSync(
      decisions,
      JSON.stringify({ [key]: { ...pending[key], kind: "tracked", reason: "issue #42" } }),
    );
    expect(run()).not.toContain("issue #42");
    f.git("add", "scripts");
    f.git("commit", "-qm", "track loss");
    expect(run()).toContain("tracked apps/web/save.ts");
    expect(run("--full")).toContain("issue #42");
    // On main the alignment arrived through a second parent, so its continuation is elsewhere.
    f.git("switch", "-q", "main");
    expect(() => alignmentFacts(merge, { cwd: f.root })).toThrow(/not on its mainline/u);
  });

  it("freezes ancestry, lists overlaps, and simulates conflicts without touching the checkout", () => {
    const f = fixture();
    NodeFS.writeFileSync(NodePath.join(f.root, "local-note.txt"), "keep");
    const before = f.git("status", "--porcelain=v1");
    const objectsBefore = f.git("count-objects", "-v");
    const temporaryBefore = NodeFS.readdirSync(NodeOS.tmpdir())
      .filter((name) => name.startsWith("scient-alignment-plan-"))
      .sort();
    const plan = inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
      cwd: f.root,
    });
    expect(plan.previous).toBe(f.previous);
    expect(plan.commits).toHaveLength(1);
    expect(plan.overlappingPaths).toEqual(["shared.txt"]);
    expect(plan.predictedConflicts).toEqual(["shared.txt"]);
    expect(plan.predictedCleanMerge).toBe(false);
    expect(plan.impactSignals).toEqual([]);
    expect(f.git("status", "--porcelain=v1")).toBe(before);
    expect(f.git("count-objects", "-v")).toBe(objectsBefore);
    expect(
      NodeFS.readdirSync(NodeOS.tmpdir())
        .filter((name) => name.startsWith("scient-alignment-plan-"))
        .sort(),
    ).toEqual(temporaryBefore);
  });

  it("prepares only untouched Help and release conflicts and keeps the index unmerged", () => {
    const f = fixture({ conflict: false });
    const help = "docs/user/topic.md";
    const release = ".github/workflows/release.yml";
    const other = ".github/workflows/ci.yml";
    const clean = "docs/user/clean.md";
    const removed = "docs/user/removed.md";
    const files = [help, release, other, clean, removed];
    const write = (path, first, last) => {
      const file = NodePath.join(f.root, path);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(
        file,
        [first, "1", "2", "3", "4", "5", "6", "7", "8", last, ""].join("\n"),
      );
    };
    f.git("switch", "-q", "official");
    for (const path of files) write(path, "old", "old");
    f.git("add", ".");
    f.git("commit", "-qm", "common");
    const previous = f.git("rev-parse", "HEAD");
    for (const path of files) write(path, "incoming", "clean change");
    f.git("commit", "-qam", "improve help and builds");
    const target = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/remotes/upstream/main", target);
    f.git("switch", "-q", "main");
    f.git("merge", "-q", "--no-edit", previous);
    for (const path of [help, release, other]) write(path, "local", "old");
    f.git("rm", removed);
    NodeFS.writeFileSync(
      NodePath.join(f.root, "upstream-state.json"),
      JSON.stringify({ updateMode: "thin-fork-merge", integrationBase: previous }),
    );
    f.git("commit", "-qam", "local wording");
    const base = f.git("rev-parse", "HEAD");
    const worktree = NodePath.join(f.directory, "candidate");
    const plan = inspectAlignment(
      [
        "start",
        "--base",
        base,
        "--target",
        target,
        "--worktree",
        worktree,
        "--branch",
        "codex/prepare",
      ],
      { cwd: f.root },
    );
    expect(plan.releaseChanges).toEqual([expect.stringContaining("improve help and builds")]);
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const { result } = runAlignment(
      [
        "start",
        "--base",
        base,
        "--target",
        target,
        "--worktree",
        worktree,
        "--branch",
        "codex/prepare",
      ],
      { cwd: f.root },
    );
    const printed = output.mock.calls.flat().join("");
    output.mockRestore();
    expect(printed).toContain(`git diff AUTO_MERGE -- '${release}'`);
    expect(f.git("-C", worktree, "diff", "AUTO_MERGE", "--", release)).toContain("-incoming");
    const read = (path) => NodeFS.readFileSync(NodePath.join(worktree, path), "utf8");
    expect(result.ownedConflicts).toEqual({ prepared: [release, help], manual: [removed] });
    expect(result.unmergedPaths).toEqual([other, release, removed, help]);
    for (const path of [help, release]) {
      expect(read(path)).toMatch(/^local\n[\s\S]*\nclean change\n$/u);
      expect(read(path)).not.toContain("<<<<<<<");
    }
    expect(read(other)).toContain("<<<<<<<");
    expect(read(clean)).toContain("incoming");
    expect(read(removed)).toContain("incoming");
    const edited = f.git("-C", worktree, "show", `AUTO_MERGE:${help}`) + "\nedited\n";
    expect(edited).toContain("<<<<<<< HEAD");
    NodeFS.writeFileSync(NodePath.join(worktree, help), edited);
    expect(prepareOwnedConflicts(worktree).prepared).toEqual([]);
    expect(read(help)).toBe(edited);
  });

  it("starts a history-preserving merge in a new worktree and leaves conflicts for review", () => {
    const f = fixture();
    const worktree = NodePath.join(f.directory, "candidate");
    const branch = "codex/test-alignment";
    const plan = inspectAlignment(
      ["start", "--base", f.base, "--target", f.target, "--worktree", worktree, "--branch", branch],
      { cwd: f.root },
    );
    const result = startAlignment(plan);
    expect(result.status).toBe("needs-resolution");
    expect(result.unmergedPaths).toEqual(["shared.txt"]);
    expect(NodeFS.existsSync(NodePath.join(worktree, ".git"))).toBe(true);
    expect(
      NodeChildProcess.execFileSync("git", ["rev-parse", "MERGE_HEAD"], {
        cwd: worktree,
        encoding: "utf8",
      }).trim(),
    ).toBe(f.target);
    expect(f.git("rev-parse", "main")).toBe(f.base);
  });

  it("keeps a rerere-reused resolution unstaged for explicit review", () => {
    const f = fixture();
    f.git("config", "rerere.enabled", "true");
    f.git("switch", "-q", "-c", "learning");
    const learningMerge = NodeChildProcess.spawnSync("git", ["merge", "--no-commit", f.target], {
      cwd: f.root,
      encoding: "utf8",
    });
    expect(learningMerge.status).toBe(1);
    NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "reviewed resolution\n");
    f.git("rerere");
    f.git("add", "shared.txt");
    f.git("commit", "-qm", "teach disposable fixture resolution");
    f.git("switch", "-q", "main");

    const worktree = NodePath.join(f.directory, "candidate");
    const plan = inspectAlignment(
      [
        "start",
        "--base",
        f.base,
        "--target",
        f.target,
        "--worktree",
        worktree,
        "--branch",
        "codex/rerere-alignment",
      ],
      { cwd: f.root },
    );
    const result = startAlignment(plan);
    expect(result.status).toBe("needs-resolution");
    expect(result.unmergedPaths).toEqual(["shared.txt"]);
    expect(NodeFS.readFileSync(NodePath.join(worktree, "shared.txt"), "utf8")).toBe(
      "reviewed resolution\n",
    );
  });

  it("reports a clean textual merge as an overlapping path requiring semantic review", () => {
    const f = fixture({ conflict: false, cleanOverlap: true });
    const plan = inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
      cwd: f.root,
    });
    expect(plan.predictedCleanMerge).toBe(true);
    expect(plan.predictedConflicts).toEqual([]);
    expect(plan.overlappingPaths).toEqual(["shared.txt"]);
  });

  it("flags script changes but not dependency-only package changes", () => {
    const f = fixture({ conflict: false });
    f.git("switch", "-q", "official");
    const packagePath = NodePath.join(f.root, "package.json");
    NodeFS.writeFileSync(
      packagePath,
      JSON.stringify({ scripts: { check: "old" }, dependencies: { example: "2.0.0" } }),
    );
    f.git("add", "package.json");
    f.git("commit", "-qm", "update dependency");
    const dependencyTarget = f.git("rev-parse", "HEAD");
    NodeFS.writeFileSync(
      packagePath,
      JSON.stringify({ scripts: { check: "new" }, dependencies: { example: "2.0.0" } }),
    );
    f.git("add", "package.json");
    f.git("commit", "-qm", "change check script");
    const scriptTarget = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/remotes/upstream/main", scriptTarget);
    f.git("switch", "-q", "main");
    expect(
      inspectAlignment(["plan", "--base", f.base, "--target", dependencyTarget], {
        cwd: f.root,
      }).impactSignals,
    ).toEqual([]);
    expect(
      inspectAlignment(["plan", "--base", f.base, "--target", scriptTarget], {
        cwd: f.root,
      }).impactSignals[0].paths,
    ).toEqual(["package.json"]);
  });

  it("treats a removed root manifest as an advisory signal instead of breaking the plan", () => {
    const f = fixture({ conflict: false });
    f.git("switch", "-q", "official");
    NodeFS.rmSync(NodePath.join(f.root, "package.json"));
    f.git("add", "-u");
    f.git("commit", "-qm", "remove root manifest");
    const target = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/remotes/upstream/main", target);
    f.git("switch", "-q", "main");
    expect(
      inspectAlignment(["plan", "--base", f.base, "--target", target], {
        cwd: f.root,
      }).impactSignals[0].paths,
    ).toEqual(["package.json"]);
  });

  it("plans a committed alignment extension in the same worktree while main is ahead", () => {
    const f = fixture({ conflict: false });
    const worktree = NodePath.join(f.directory, "candidate");
    const run = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
    startAlignment(
      inspectAlignment(
        [
          "start",
          "--base",
          f.base,
          "--target",
          f.target,
          "--worktree",
          worktree,
          "--branch",
          "codex/existing-alignment",
        ],
        { cwd: f.root },
      ),
    );
    expect(() =>
      inspectAlignment(["plan", "--existing", "--base", "HEAD", "--target", f.target], {
        cwd: worktree,
      }),
    ).toThrow(/Finish the current merge/u);
    run("commit", "-qm", "merge official target");
    const merge = run("rev-parse", "HEAD");
    NodeFS.writeFileSync(
      NodePath.join(worktree, "upstream-state.json"),
      JSON.stringify({
        updateMode: "thin-fork-merge",
        integrationBase: f.target,
        lastRefreshMerge: merge,
        lastRefreshBranch: "codex/existing-alignment",
      }),
    );
    run("add", "upstream-state.json");
    run("commit", "-qm", "record alignment");

    f.git("switch", "-q", "official");
    NodeFS.writeFileSync(NodePath.join(f.root, "next.txt"), "next official change\n");
    f.git("add", "next.txt");
    f.git("commit", "-qm", "next official change");
    const nextTarget = f.git("rev-parse", "HEAD");
    f.git("update-ref", "refs/remotes/upstream/main", nextTarget);
    f.git("switch", "-q", "main");
    NodeFS.writeFileSync(NodePath.join(f.root, "owned.txt"), "new owned change\n");
    f.git("add", "owned.txt");
    f.git("commit", "-qm", "advance owned main");
    f.git("update-ref", "refs/remotes/origin/main", f.git("rev-parse", "HEAD"));

    const head = run("rev-parse", "HEAD");
    const plan = inspectAlignment(
      ["plan", "--existing", "--base", "HEAD", "--target", nextTarget],
      { cwd: worktree },
    );
    expect(plan.existingBranch).toBe(true);
    expect(plan.ownedMainCatchUpRequired).toBe(true);
    expect(plan.previous).toBe(f.target);
    expect(plan.commits).toHaveLength(1);
    expect(run("rev-parse", "HEAD")).toBe(head);
    expect(run("status", "--porcelain=v1")).toBe("");
    expect(() =>
      inspectAlignment(
        [
          "start",
          "--existing",
          "--base",
          head,
          "--target",
          nextTarget,
          "--worktree",
          NodePath.join(f.directory, "another"),
          "--branch",
          "codex/another",
        ],
        { cwd: worktree },
      ),
    ).toThrow(/plan-only/u);
    NodeFS.writeFileSync(
      NodePath.join(worktree, "upstream-state.json"),
      JSON.stringify({
        updateMode: "thin-fork-merge",
        integrationBase: f.target,
        lastRefreshMerge: merge,
        lastRefreshBranch: "codex/a-different-pr",
      }),
    );
    run("add", "upstream-state.json");
    run("commit", "-qm", "record different PR branch");
    expect(() =>
      inspectAlignment(["plan", "--existing", "--base", "HEAD", "--target", nextTarget], {
        cwd: worktree,
      }),
    ).toThrow(/recorded codex\/ alignment branch/u);
  });

  it("rejects stale or untrusted boundaries before creating a worktree", () => {
    const f = fixture();
    const worktree = NodePath.join(f.directory, "candidate");
    expect(() =>
      inspectAlignment(
        [
          "start",
          "--base",
          "origin/main",
          "--target",
          f.target,
          "--worktree",
          worktree,
          "--branch",
          "codex/test",
        ],
        { cwd: f.root },
      ),
    ).toThrow(/frozen full/u);
    f.git("update-ref", "refs/remotes/upstream/main", f.previous);
    expect(() =>
      inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
        cwd: f.root,
      }),
    ).toThrow(/not on official/u);
    expect(NodeFS.existsSync(worktree)).toBe(false);
  });

  it("rejects a writable upstream or an owned base behind origin/main", () => {
    const f = fixture();
    f.git("config", "remote.upstream.pushurl", f.root);
    expect(() =>
      inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
        cwd: f.root,
      }),
    ).toThrow(/push URL must be DISABLED/u);
    f.git("config", "remote.upstream.pushurl", "DISABLED");
    NodeFS.writeFileSync(NodePath.join(f.root, "new-main.txt"), "later\n");
    f.git("add", ".");
    f.git("commit", "-qm", "new main");
    f.git("update-ref", "refs/remotes/origin/main", f.git("rev-parse", "HEAD"));
    expect(() =>
      inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
        cwd: f.root,
      }),
    ).toThrow(/behind origin\/main/u);
    const replay = inspectAlignment(
      ["plan", "--historical", "--base", f.base, "--target", f.target],
      { cwd: f.root },
    );
    expect(replay.historicalReplay).toBe(true);
    expect(replay.predictedConflicts).toEqual(["shared.txt"]);
    expect(() =>
      inspectAlignment(
        [
          "start",
          "--historical",
          "--base",
          f.base,
          "--target",
          f.target,
          "--worktree",
          NodePath.join(f.directory, "candidate"),
          "--branch",
          "codex/test",
        ],
        { cwd: f.root },
      ),
    ).toThrow(/plan-only/u);
  });

  it("refuses to reuse an existing worktree path", () => {
    const f = fixture();
    const worktree = NodePath.join(f.directory, "candidate");
    NodeFS.mkdirSync(worktree);
    const plan = inspectAlignment(
      [
        "start",
        "--base",
        f.base,
        "--target",
        f.target,
        "--worktree",
        worktree,
        "--branch",
        "codex/test",
      ],
      { cwd: f.root },
    );
    expect(() => startAlignment(plan)).toThrow(/Worktree path already exists/u);
    expect(f.git("branch", "--list", "codex/test")).toBe("");
  });
});

describe("replaced T3 areas and translation catalogs", () => {
  const FILES = "apps/web/src/components/files";
  const PDF = `${FILES}/PdfViewer.tsx`;
  // Listed in `remove`; T3 adds it back here.
  const PDF_LAYOUT = `${FILES}/pdfLayout.ts`;
  // Matches the review patterns but is not listed: a surviving file imports it.
  const PDF_METADATA = `${FILES}/pdfMetadata.ts`;
  const CATALOG = "apps/web/src/i18n/translations/de.json";
  const HEBREW = "apps/web/src/i18n/translations/he.json";
  const FRENCH = "apps/web/src/i18n/translations/fr.json";
  const SWEDISH = "apps/web/src/i18n/translations/sv.json";
  const DRIVER_CONFIG = "merge.scient-i18n-catalog.driver";
  const script = (name) => NodeFS.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

  /**
   * T3 changes its PDF viewer and catalogs; Scient deleted the viewer and changed one catalog key.
   * French and Swedish are as in the base on Scient's side: T3 drops a French key and the Swedish
   * catalog, so Git takes T3's files whole.
   */
  function divergedFixture() {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-alignment-test-"));
    directories.push(directory);
    const root = NodePath.join(directory, "repo");
    NodeFS.mkdirSync(root);
    const run = (cwd, ...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const git = (...args) => run(root, ...args);
    const write = (file, text, cwd = root) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cwd, file), text);
    };
    const commit = (message, cwd = root) => {
      run(cwd, "add", "--all");
      run(cwd, "commit", "-qm", message);
      return run(cwd, "rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("remote", "add", "origin", root);
    git("remote", "add", "upstream", root);
    git("config", "remote.upstream.pushurl", "DISABLED");
    write(PDF, "export const viewer = 1;\n");
    write(`${FILES}/FileInfo.ts`, "export const info = 1;\n");
    write(CATALOG, '{\n  "a": "Umbenennen",\n  "b": "Vorschau"\n}\n');
    write(FRENCH, '{\n  "x": "Renommer",\n  "gone": "Aperçu"\n}\n');
    write(SWEDISH, '{\n  "x": "Byt namn"\n}\n');
    write("docs/user/pdf.md", "# PDFs\n");
    const previous = commit("initial");
    git("switch", "-q", "-c", "official");
    write(PDF, "export const viewer = 2;\n");
    commit("fix(web): go to the previous PDF match with Shift+Enter");
    write(PDF_LAYOUT, "export const layout = 1;\n");
    write(PDF_METADATA, "export const metadata = 1;\n");
    write(
      `${FILES}/FileInfo.ts`,
      'import { metadata } from "./pdfMetadata";\nexport const info = metadata;\n',
    );
    write(CATALOG, '{\n  "a": "Neu benennen",\n  "b": "Vorschau"\n}\n');
    write(FRENCH, '{\n  "x": "Renommer (T3)"\n}\n');
    NodeFS.rmSync(NodePath.join(root, SWEDISH));
    const target = commit("perf(web): faster PDF search");
    write("docs/user/pdf.md", "# PDFs\n\nShift+Enter finds the previous match.\n");
    write("docs/user/t3-json.md", "# t3.json\n");
    const helpTarget = commit("docs: document PDF find and t3.json");
    git("update-ref", "refs/remotes/upstream/main", helpTarget);
    git("switch", "-q", "main");
    write(
      "upstream-state.json",
      JSON.stringify({ updateMode: "thin-fork-merge", integrationBase: previous }),
    );
    write(".gitattributes", "apps/web/src/i18n/translations/*.json merge=scient-i18n-catalog\n");
    write("scripts/merge-i18n-catalogs.ts", script("merge-i18n-catalogs.ts"));
    write("scripts/lib/i18n-catalog-merge.ts", script("lib/i18n-catalog-merge.ts"));
    write("scripts/i18n-scient-terms.json", script("i18n-scient-terms.json"));
    write(CATALOG, '{\n  "s": "Scient",\n  "a": "Umbenennen (Scient)",\n  "b": "Vorschau"\n}\n');
    write(HEBREW, '{\n  "a": "שינוי שם",\n  "b": "תצוגה מקדימה"\n}\n');
    NodeFS.rmSync(NodePath.join(root, PDF));
    const base = commit("Scient replaces the PDF viewer");
    git("update-ref", "refs/remotes/origin/main", base);
    return { directory, root, run, git, write, commit, previous, base, target, helpTarget };
  }

  const startIn = (f, worktree, branch = "codex/t") =>
    startAlignment(
      inspectAlignment(
        [
          "start",
          "--base",
          f.base,
          "--target",
          f.target,
          "--worktree",
          worktree,
          "--branch",
          branch,
        ],
        { cwd: f.root },
      ),
    );
  const driverConfigured = (cwd) =>
    NodeChildProcess.spawnSync("git", ["config", "--get", DRIVER_CONFIG], { cwd }).status === 0;
  const read = (cwd, file) => NodeFS.readFileSync(NodePath.join(cwd, file), "utf8");

  it("plans the replaced-area checklist and the catalog disputes without changing config", () => {
    const f = divergedFixture();
    const plan = inspectAlignment(["plan", "--base", f.base, "--target", f.target], {
      cwd: f.root,
    });
    expect(plan.predictedConflicts).toEqual([PDF]);
    expect(plan.replacedConflicts).toEqual([PDF]);
    expect(plan.replacedUnclassified).toEqual([PDF_METADATA]);
    expect(plan.replacedChanges).toMatchObject([
      {
        id: "pdf-viewer",
        commits: [
          expect.stringMatching(/ fix\(web\): go to the previous PDF match with Shift\+Enter$/u),
          expect.stringMatching(/ perf\(web\): faster PDF search$/u),
        ],
      },
    ]);
    expect(plan.helpChanges).toEqual([]);
    expect(
      inspectAlignment(["plan", "--base", f.base, "--target", f.helpTarget], { cwd: f.root })
        .helpChanges,
    ).toEqual([
      {
        commit: expect.stringMatching(/ docs: document PDF find and t3\.json$/u),
        pages: [
          { path: "docs/user/pdf.md", inScient: true },
          { path: "docs/user/t3-json.md", inScient: false },
        ],
      },
    ]);
    expect(plan.catalogMergeLog).toContain("- `a`: took incoming (incoming wording wins)");
    expect(plan.catalogMergeLog).toContain("  - ours (");
    expect(driverConfigured(f.root)).toBe(false);
  });

  it("starts with the catalog driver for that merge only and keeps the replaced files deleted", () => {
    const f = divergedFixture();
    const worktree = NodePath.join(f.directory, "candidate");
    const result = startIn(f, worktree);
    expect(result).toMatchObject({
      status: "awaiting-review",
      unmergedPaths: [],
      keptDeleted: [PDF, PDF_LAYOUT],
      replacedKept: [],
      replacedUnclassified: [PDF_METADATA],
    });
    expect(NodeFS.existsSync(NodePath.join(worktree, PDF))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(worktree, PDF_LAYOUT))).toBe(false);
    expect(read(worktree, PDF_METADATA)).toBe("export const metadata = 1;\n");
    expect(JSON.parse(read(worktree, CATALOG))).toEqual({
      s: "Scient",
      a: "Neu benennen",
      b: "Vorschau",
    });
    expect(NodeFS.readFileSync(result.catalogMergeLog, "utf8")).toContain(
      '  - ours (HEAD): "Umbenennen (Scient)"',
    );
    expect(driverConfigured(worktree)).toBe(false);
  });

  it("reports catalogs Git took whole from T3 and leaves them as Git merged them", () => {
    const f = divergedFixture();
    const worktree = NodePath.join(f.directory, "candidate");
    const result = startIn(f, worktree);
    expect(result.catalogs).toEqual({
      invalid: [],
      takenWhole: [{ path: FRENCH, dropped: ["gone"] }],
      deletedWhole: [SWEDISH],
    });
    expect(read(worktree, FRENCH)).toBe('{\n  "x": "Renommer (T3)"\n}\n');
    expect(NodeFS.existsSync(NodePath.join(worktree, SWEDISH))).toBe(false);
    const log = NodeFS.readFileSync(result.catalogMergeLog, "utf8");
    expect(log).toContain('- `gone`: "Aperçu"');
    expect(log).toContain(`### ${SWEDISH}\n\nT3 deleted or renamed this catalog`);
  });

  it("fails start with a non-zero exit when a staged catalog is not a JSON object", () => {
    const f = divergedFixture();
    f.git("switch", "-q", "official");
    f.git("reset", "-q", "--hard", f.target);
    f.write(FRENCH, '{\n<<<<<<< broken\n  "x": "Renommer (T3)"\n}\n');
    const broken = f.commit("T3 commits a broken catalog");
    f.git("update-ref", "refs/remotes/upstream/main", broken);
    f.git("switch", "-q", "main");
    const worktree = NodePath.join(f.directory, "broken");
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [
        NodePath.join(import.meta.dirname, "scient-alignment.mjs"),
        "start",
        "--base",
        f.base,
        "--target",
        broken,
        "--worktree",
        worktree,
        "--branch",
        "codex/broken",
      ],
      { cwd: f.root, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`not a JSON object; resolve it: ${FRENCH}`);
    expect(result.stdout).toContain("needs-resolution; 0 unmerged paths");
  });

  it("leaves ordinary rebases in a linked worktree to Git's own conflicts", () => {
    const f = divergedFixture();
    startIn(f, NodePath.join(f.directory, "candidate"));
    // A feature branch from main; main then rewords `a` in German and Hebrew and drops `b`.
    const feature = NodePath.join(f.directory, "feature");
    f.git("worktree", "add", "-q", "-b", "feature", feature, f.base);
    f.write(
      CATALOG,
      '{\n  "s": "Scient",\n  "a": "Umbenennen (Feature)",\n  "b": "Vorschau"\n}\n',
      feature,
    );
    f.write(HEBREW, '{\n  "a": "שינוי שם (פיצ\'ר)",\n  "b": "תצוגה מקדימה"\n}\n', feature);
    f.commit("feature wording", feature);
    f.write(CATALOG, '{\n  "s": "Scient",\n  "a": "Umbenennen (main)"\n}\n');
    f.write(HEBREW, '{\n  "a": "שינוי שם (main)"\n}\n');
    f.commit("main wording");
    const rebase = () =>
      NodeChildProcess.spawnSync("git", ["rebase", "main"], { cwd: feature, encoding: "utf8" });
    const expectGitConflicts = () => {
      const result = rebase();
      expect(result.status).not.toBe(0);
      expect(f.run(feature, "diff", "--name-only", "--diff-filter=U").split("\n").sort()).toEqual(
        [CATALOG, HEBREW].sort(),
      );
      expect(read(feature, CATALOG)).toContain("<<<<<<<");
      expect(read(feature, CATALOG)).toContain("Umbenennen (main)");
      expect(read(feature, HEBREW)).toContain("שינוי שם (main)");
      f.run(feature, "rebase", "--abort");
    };
    expect(driverConfigured(feature)).toBe(false);
    expectGitConflicts();
    // A clone where an earlier version registered the driver persistently behaves the same.
    f.git(
      "config",
      "--local",
      DRIVER_CONFIG,
      "node scripts/merge-i18n-catalogs.ts driver %O %A %B %P %X %Y",
    );
    expectGitConflicts();
  });

  /** `start`, then the merge and the alignment record committed, as `extend` expects. */
  function committedAlignment(f) {
    const worktree = NodePath.join(f.directory, "candidate");
    startIn(f, worktree);
    const merge = f.commit("Merge T3", worktree);
    f.write(
      "upstream-state.json",
      JSON.stringify({
        updateMode: "thin-fork-merge",
        integrationBase: f.target,
        lastRefreshBranch: "codex/t",
        lastRefreshMerge: merge,
      }),
      worktree,
    );
    f.commit("Record the alignment", worktree);
    /** A new official commit with `files` written, published as upstream/main. */
    const officialCommit = (files) => {
      f.git("switch", "-q", "official");
      for (const [file, text] of Object.entries(files)) f.write(file, text);
      const next = f.commit("fix(web): more");
      f.git("update-ref", "refs/remotes/upstream/main", next);
      f.git("switch", "-q", "main");
      return next;
    };
    return { worktree, officialCommit };
  }

  it("refuses to extend over untracked or ignored files where T3 writes", () => {
    const f = divergedFixture();
    const { worktree, officialCommit } = committedAlignment(f);
    const next = officialCommit({ "notes/local.txt": "T3\n", "tools/run.sh": "echo T3\n" });
    const exclude = f.run(
      worktree,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "info/exclude",
    );
    NodeFS.mkdirSync(NodePath.dirname(exclude), { recursive: true });
    NodeFS.appendFileSync(exclude, "notes/\n");
    f.write("notes/local.txt", "mine, ignored\n", worktree);
    f.write("tools", "mine, untracked\n", worktree);
    expect(() => extendAlignment(next, { cwd: worktree })).toThrow(
      /Move them away, then retry:\n {2}notes\/local\.txt\n {2}tools$/u,
    );
    expect(read(worktree, "notes/local.txt")).toBe("mine, ignored\n");
    expect(read(worktree, "tools")).toBe("mine, untracked\n");
    expect(
      NodeChildProcess.spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], {
        cwd: worktree,
      }).status,
    ).toBe(1);
  });

  it("extends a committed alignment with the driver for that merge only", () => {
    const f = divergedFixture();
    const worktree = NodePath.join(f.directory, "candidate");
    startIn(f, worktree);
    const merge = f.commit("Merge T3", worktree);
    f.write(
      "upstream-state.json",
      JSON.stringify({
        updateMode: "thin-fork-merge",
        integrationBase: f.target,
        lastRefreshBranch: "codex/t",
        lastRefreshMerge: merge,
      }),
      worktree,
    );
    f.write(
      CATALOG,
      '{\n  "s": "Scient",\n  "a": "Neu benennen",\n  "b": "Vorschau (Scient)"\n}\n',
      worktree,
    );
    f.commit("Record the alignment", worktree);
    f.git("switch", "-q", "official");
    f.write(CATALOG, '{\n  "a": "Neu benennen",\n  "b": "Vorschau (T3)",\n  "c": "Neu"\n}\n');
    const next = f.commit("fix(web): wording");
    f.git("update-ref", "refs/remotes/upstream/main", next);
    f.git("switch", "-q", "main");
    expect(() => extendAlignment(next.slice(0, 12), { cwd: worktree })).toThrow();
    const { result } = extendAlignment(next, { cwd: worktree });
    expect(result).toMatchObject({ status: "awaiting-review", unmergedPaths: [] });
    expect(JSON.parse(read(worktree, CATALOG))).toEqual({
      s: "Scient",
      a: "Neu benennen",
      b: "Vorschau (T3)",
      c: "Neu",
    });
    expect(NodeFS.readFileSync(result.catalogMergeLog, "utf8")).toContain(
      "- `b`: took incoming (incoming wording wins)",
    );
    expect(driverConfigured(worktree)).toBe(false);
  });

  it("keeps a replaced file deleted in a merge started by hand", () => {
    const f = divergedFixture();
    expect(
      NodeChildProcess.spawnSync("git", ["merge", "--no-ff", "--no-commit", f.target], {
        cwd: f.root,
      }).status,
    ).toBe(1);
    const { keptDeleted, kept, unclassified, changes } = resolveReplaced({ cwd: f.root });
    expect(keptDeleted).toEqual([PDF, PDF_LAYOUT]);
    expect(kept).toEqual([]);
    expect(unclassified).toEqual([PDF_METADATA]);
    expect(changes[0].commits).toHaveLength(2);
    // Without `start` or `extend` the catalogs keep Git's line merge.
    expect(f.git("diff", "--name-only", "--diff-filter=U")).toBe(CATALOG);
  });

  it("never removes a staged file that did not come from the incoming side", () => {
    const f = divergedFixture();
    NodeChildProcess.spawnSync("git", ["merge", "--no-ff", "--no-commit", f.target], {
      cwd: f.root,
    });
    // Listed in `remove`, but in neither parent: a person created it.
    const created = `${FILES}/pdfDocument.ts`;
    f.write(created, "export const document = 1;\n");
    f.git("add", "--", created);
    f.write(created, "export const document = 2;\n");
    // Not listed: never considered.
    const helper = `${FILES}/pdfHelper.ts`;
    f.write(helper, "export const helper = 1;\n");
    f.git("add", "--", helper);
    const { keptDeleted, kept } = resolveReplaced({ cwd: f.root });
    expect(keptDeleted).toEqual([PDF, PDF_LAYOUT]);
    expect(kept).toEqual([{ path: created, reason: "not in the incoming side" }]);
    expect(read(f.root, created)).toBe("export const document = 2;\n");
    expect(read(f.root, helper)).toBe("export const helper = 1;\n");
    expect(f.git("diff", "--cached", "--name-only", "--", created, helper).split("\n")).toEqual([
      created,
      helper,
    ]);
  });

  it("never removes a replaced file edited during conflict resolution", () => {
    const f = divergedFixture();
    NodeChildProcess.spawnSync("git", ["merge", "--no-ff", "--no-commit", f.target], {
      cwd: f.root,
    });
    f.write(PDF, "export const viewer = 2; // ported by hand\n");
    f.write(PDF_LAYOUT, "export const layout = 2;\n");
    const { keptDeleted, kept } = resolveReplaced({ cwd: f.root });
    expect(keptDeleted).toEqual([]);
    expect(kept).toEqual([
      { path: PDF, reason: "edited in the working copy during conflict resolution" },
      { path: PDF_LAYOUT, reason: "edited in the working copy" },
    ]);
    expect(read(f.root, PDF)).toBe("export const viewer = 2; // ported by hand\n");
    expect(read(f.root, PDF_LAYOUT)).toBe("export const layout = 2;\n");
    expect(f.git("diff", "--name-only", "--diff-filter=U").split("\n")).toEqual([PDF, CATALOG]);
    // A staged copy that differs from T3's is kept too.
    f.git("add", "--", PDF_LAYOUT);
    expect(resolveReplaced({ cwd: f.root }).kept).toContainEqual({
      path: PDF_LAYOUT,
      reason: "staged differently from the incoming side",
    });
  });

  it("never removes a replaced file whose type or mode differs from T3's", () => {
    const f = divergedFixture();
    NodeChildProcess.spawnSync("git", ["merge", "--no-ff", "--no-commit", f.target], {
      cwd: f.root,
    });
    // A symlink to T3's exact content, and an executable bit, in the working copy.
    const same = NodePath.join(f.directory, "same.ts");
    NodeFS.writeFileSync(same, "export const viewer = 2;\n");
    NodeFS.rmSync(NodePath.join(f.root, PDF));
    NodeFS.symlinkSync(same, NodePath.join(f.root, PDF));
    NodeFS.chmodSync(NodePath.join(f.root, PDF_LAYOUT), 0o755);
    expect(resolveReplaced({ cwd: f.root }).kept).toEqual([
      { path: PDF, reason: "not a regular file in the working copy during conflict resolution" },
      { path: PDF_LAYOUT, reason: "file mode changed in the working copy" },
    ]);
    expect(NodeFS.lstatSync(NodePath.join(f.root, PDF)).isSymbolicLink()).toBe(true);
    // The executable bit staged instead.
    NodeFS.chmodSync(NodePath.join(f.root, PDF_LAYOUT), 0o644);
    f.git("update-index", "--chmod=+x", "--", PDF_LAYOUT);
    expect(resolveReplaced({ cwd: f.root }).kept).toContainEqual({
      path: PDF_LAYOUT,
      reason: "staged differently from the incoming side",
    });
    expect(read(f.root, PDF_LAYOUT)).toBe("export const layout = 1;\n");
  });
});
