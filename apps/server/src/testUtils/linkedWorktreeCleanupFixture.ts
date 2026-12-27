import { assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

/** A registered clean checkout for lifecycle tests that control Git but exercise real file removal. */
export const makeLinkedWorktreeCleanupFixture = Effect.fn("makeLinkedWorktreeCleanupFixture")(
  function* (repositoryRoot: string, worktreePath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const commonDir = path.join(yield* fs.realPath(repositoryRoot), ".git");
    const adminDir = path.join(commonDir, "worktrees", path.basename(worktreePath));
    const moves: ReadonlyArray<string>[] = [];
    const removals: string[] = [];
    const setBacklink = (cwd: string) =>
      fs.writeFileString(path.join(adminDir, "gitdir"), `${path.join(cwd, ".git")}\n`);

    yield* fs.makeDirectory(worktreePath, { recursive: true });
    yield* fs.makeDirectory(adminDir, { recursive: true });
    yield* fs.writeFileString(path.join(worktreePath, ".git"), `gitdir: ${adminDir}\n`);
    yield* setBacklink(worktreePath);

    const execute: GitVcsDriver["Service"]["execute"] = Effect.fn("LinkedWorktreeFixture.execute")(
      function* ({ args, cwd, operation }) {
        assert.isFalse(args.includes("--force"));
        let stdout = "";
        if (operation === "StorageCleanup.branchChanged") {
          const gitPaths = [
            "index",
            "reftable",
            "rebase-merge",
            "rebase-apply",
            "MERGE_HEAD",
            "MERGE_AUTOSTASH",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "sequencer",
            "BISECT_LOG",
          ];
          if (args[0] === "symbolic-ref") {
            assert.deepEqual(args, ["symbolic-ref", "--quiet", "HEAD"]);
            stdout = "refs/heads/feature\n";
          } else if (args[1] === "--verify") {
            assert.deepEqual(args, ["rev-parse", "--verify", "--quiet", "refs/heads/feature"]);
            stdout = `${"a".repeat(40)}\n`;
          } else {
            assert.deepEqual(args, [
              "rev-parse",
              ...gitPaths.flatMap((file) => ["--git-path", file]),
            ]);
            stdout = gitPaths
              .map((file) => path.join(repositoryRoot, `fixture-${file}`))
              .join("\n");
          }
        } else if (args[0] === "rev-parse" && args[1] === "--git-common-dir") {
          stdout = `${commonDir}\n`;
        } else if (args[0] === "rev-parse" && args[1] === "--absolute-git-dir") {
          stdout = `${adminDir}\n`;
        } else if (args[1] === "worktree" && args[2] === "move") {
          const source = args[3]!;
          const target = args[4]!;
          assert.equal(args[0], `--git-dir=${commonDir}`);
          assert.equal(cwd, commonDir);
          assert.isFalse(yield* fs.exists(target));
          assert.isTrue(yield* fs.exists(path.join(source, ".git")));
          yield* fs.rename(source, target);
          yield* setBacklink(target);
          moves.push(args.slice(1));
        } else if (args[1] === "worktree" && args[2] === "remove") {
          const target = args.at(-1)!;
          assert.equal(args[0], `--git-dir=${commonDir}`);
          assert.equal(cwd, commonDir);
          assert.isFalse(yield* fs.exists(worktreePath));
          assert.isFalse(yield* fs.exists(target));
          yield* fs.remove(adminDir, { recursive: true });
          removals.push(target);
        } else if (
          operation === "StorageCleanup.cleanupGit" ||
          operation === "StorageCleanup.worktreeAdminDir" ||
          operation === "StorageCleanup.worktreeRepository"
        ) {
          assert.isTrue(args[0] === "ls-files" || args.includes("status"));
        }
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
      Effect.orDie,
    );

    return { execute, moves, removals };
  },
);
