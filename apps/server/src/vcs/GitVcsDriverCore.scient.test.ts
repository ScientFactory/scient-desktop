// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";

import { GitCommandError } from "@t3tools/contracts";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-driver-test-",
});
const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeTmpDir = (
  prefix = "git-vcs-driver-test-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped({ prefix }));
  });

const writeTextFile = (
  cwd: string,
  relativePath: string,
  contents: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const filePath = pathService.join(cwd, relativePath);
    yield* fileSystem.makeDirectory(pathService.dirname(filePath), { recursive: true });
    yield* fileSystem.writeFileString(filePath, contents);
  });

const git = (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv,
): Effect.Effect<string, GitCommandError, GitVcsDriver.GitVcsDriver> =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "GitVcsDriver.test.git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });

const initRepoWithCommit = (cwd: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    yield* git(cwd, ["init"]);
    yield* fileSystem.writeFileString(
      pathService.join(cwd, ".git", "config"),
      "[user]\n\temail = test@test.com\n\tname = Test\n[maintenance]\n\tauto = false\n",
      { flag: "a" },
    );
    yield* writeTextFile(cwd, "README.md", "# test\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial commit"]);
  });

// regression: 9fcc80891c0 kept the review index's racy-clean safeguards.
it.layer(layerTest)("GitVcsDriver core integration (Scient)", (it) => {
  it.effect(
    "retains racily clean tracked edits when adding untracked files to the review index",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // Model a filesystem where same-size edits share the cached stat timestamp.
        yield* git(cwd, ["config", "core.trustctime", "false"]);
        yield* git(cwd, ["config", "core.checkStat", "minimal"]);
        const timestamp = 1_577_836_800;
        const trackedPath = path.join(cwd, "tracked.txt");
        yield* writeTextFile(cwd, "tracked.txt", "before\n");
        yield* fs.utimes(trackedPath, timestamp, timestamp);
        yield* git(cwd, ["add", "tracked.txt"]);
        yield* git(cwd, ["commit", "-m", "add tracked fixture"]);
        const indexPath = path.resolve(
          cwd,
          (yield* git(cwd, ["rev-parse", "--git-path", "index"])).trim(),
        );
        yield* fs.utimes(indexPath, timestamp, timestamp);
        const indexBefore = yield* fs.readFile(indexPath);
        const indexMtimeBefore = (yield* fs.stat(indexPath)).mtime;
        yield* writeTextFile(cwd, "tracked.txt", "after!\n");
        yield* fs.utimes(trackedPath, timestamp, timestamp);
        yield* writeTextFile(cwd, "untracked.txt", "new\n");

        const preview = yield* driver.getReviewDiffPreview({ cwd });
        const dirty = preview.sources.find((source) => source.kind === "working-tree")!;
        assert.deepStrictEqual(dirty.files, [
          {
            path: "tracked.txt",
            previousPath: null,
            changeType: "change",
            additions: 1,
            deletions: 1,
          },
          {
            path: "untracked.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ]);
        assert.include(dirty.diff, "-before");
        assert.include(dirty.diff, "+after!");
        assert.deepStrictEqual(yield* fs.readFile(indexPath), indexBefore);
        assert.deepStrictEqual((yield* fs.stat(indexPath)).mtime, indexMtimeBefore);
      }),
  );
});

it.layer(layerTest)("branch change totals", (it) => {
  // Git ends a porcelain fetch with `maintenance run --auto`, detached by default: outside the
  // server's process group, it survives a quit, and on some Git versions several repack one
  // repository at once. The repository below would repack on its next fetch (two packs, limit
  // one), with maintenance in the foreground so Git's trace shows it.
  it.effect("automatic ref refreshes start no Git maintenance", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (cwd: string, args: ReadonlyArray<string>) =>
        driver.execute({ operation: "GitVcsDriver.test.git", cwd, args, timeoutMs: 10_000 });
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-fetch-maintenance-" });
      const origin = path.join(root, "origin.git");
      const cwd = path.join(root, "work");
      yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
      yield* git(root, ["init", "--quiet", "--initial-branch=main", cwd]);
      yield* git(cwd, ["config", "user.email", "test@test.com"]);
      yield* git(cwd, ["config", "user.name", "Test"]);
      yield* git(cwd, ["remote", "add", "origin", origin]);
      for (const name of ["first", "second"]) {
        yield* fs.writeFileString(path.join(cwd, name), `${name}\n`);
        yield* git(cwd, ["add", name]);
        yield* git(cwd, ["-c", "maintenance.auto=false", "commit", "--quiet", "-m", name]);
        yield* git(cwd, ["-c", "maintenance.auto=false", "repack", "-d", "-q"]);
      }
      yield* git(cwd, ["push", "--quiet", "origin", "main"]);
      yield* git(cwd, ["config", "gc.autoPackLimit", "1"]);
      yield* git(cwd, ["config", "maintenance.autoDetach", "false"]);
      yield* git(cwd, ["config", "gc.autoDetach", "false"]);

      const trace = path.join(root, "trace2.jsonl");
      const env = yield* HostProcess.Environment;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = env.GIT_TRACE2_EVENT;
          env.GIT_TRACE2_EVENT = trace;
          return previous;
        }),
        (previous) =>
          Effect.sync(() => {
            if (previous === undefined) delete env.GIT_TRACE2_EVENT;
            else env.GIT_TRACE2_EVENT = previous;
          }),
      );

      assert.isNotNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "origin/main" }));
      yield* driver.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch: "main" });

      const events = (yield* fs.readFileString(trace))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event?: string; argv?: ReadonlyArray<string> });
      const fetches = events.filter(
        (event) => event.event === "start" && event.argv?.includes("fetch"),
      );
      const maintenance = events.filter(
        (event) =>
          (event.event === "start" || event.event === "child_start") &&
          event.argv?.some((arg) => ["maintenance", "gc", "repack"].includes(arg)),
      );
      assert.isAtLeast(fetches.length, 2);
      assert.deepStrictEqual(
        maintenance.map((event) => event.argv),
        [],
      );
    }),
  );
});
