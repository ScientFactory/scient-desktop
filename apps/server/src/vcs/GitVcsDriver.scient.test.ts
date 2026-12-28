import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- FileSystem takes string paths; the non-UTF-8 test needs a byte path.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { assert, it } from "@effect/vitest";
import { expect } from "@effect/vitest";

import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";
import { runVcsDriverContractSuite } from "./testing/VcsDriverContractHarness.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-contract-",
});
const layerGitContract = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(layerServerConfig),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const runGit = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    yield* driver.execute({
      operation: "GitVcsDriver.contract.git",
      cwd,
      args,
      timeoutMs: 10_000,
    });
  });

type GitContractError = GitCommandError | PlatformError.PlatformError;

runVcsDriverContractSuite<GitVcsDriver.GitVcsDriver, GitContractError>({
  name: "Git",
  kind: "git",
  layer: layerGitContract,
  fixture: {
    createRepo: (cwd) =>
      Effect.gen(function* () {
        yield* runGit(cwd, ["init"]);
        yield* runGit(cwd, ["config", "user.email", "test@test.com"]);
        yield* runGit(cwd, ["config", "user.name", "Test"]);
      }),
    writeFile: (cwd, relativePath, contents) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const absolutePath = path.join(cwd, relativePath);
        yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
        yield* fileSystem.writeFileString(absolutePath, contents);
      }),
    trackFile: (cwd, relativePath) => runGit(cwd, ["add", relativePath]),
    commit: (cwd, message) => runGit(cwd, ["commit", "-m", message]),
    ignorePath: (cwd, pattern) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), `${pattern}\n`);
      }),
  },
});

const makeCheckpointFixture = Effect.fn("makeCheckpointFixture")(function* (
  driver: Effect.Success<ReturnType<typeof GitVcsDriver.makeVcsDriverShape>>,
  cwd: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = (args: ReadonlyArray<string>) =>
    driver.execute({ operation: "checkpoint-test", cwd, args });
  yield* git(["init"]);
  yield* git(["config", "user.name", "Test"]);
  yield* git(["config", "user.email", "test@test.com"]);
  yield* fileSystem.writeFileString(path.join(cwd, "file.txt"), "initial\n");
  yield* git(["add", "."]);
  yield* git(["commit", "-m", "initial"]);
  const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/test");
  yield* fileSystem.writeFileString(path.join(cwd, "file.txt"), "staged\n");
  yield* git(["add", "."]);
  yield* fileSystem.writeFileString(path.join(cwd, "file.txt"), "unstaged\n");
  return { git, checkpointRef };
});

const makeSubmoduleTree = Effect.fn("makeSubmoduleTree")(function* (
  driver: Effect.Success<ReturnType<typeof GitVcsDriver.makeVcsDriverShape>>,
) {
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    driver.execute({ operation: "test", cwd, args });
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const makeRepository = Effect.fn("makeRepository")(function* (prefix: string) {
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix });
    yield* git(cwd, ["init"]);
    yield* git(cwd, ["config", "user.email", "test@test.com"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
    yield* fileSystem.writeFileString(path.join(cwd, "file.txt"), "original\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial"]);
    return cwd;
  });
  const nested = yield* makeRepository("t3-submodule-nested-");
  const library = yield* makeRepository("t3-submodule-library-");
  const addSubmodule = (cwd: string, url: string, name: string) =>
    git(cwd, ["-c", "protocol.file.allow=always", "submodule", "add", url, name]).pipe(
      Effect.andThen(git(cwd, ["commit", "-m", `add ${name}`])),
    );
  yield* addSubmodule(library, nested, "nested");
  const root = yield* makeRepository("t3-submodule-root-");
  yield* addSubmodule(root, library, "library");
  yield* git(root, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "update",
    "--init",
    "--recursive",
  ]);
  return root;
});

it.effect("refuses an oversized changed file without touching repository objects or refs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const driver = yield* GitVcsDriver.makeVcsDriverShape();
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-checkpoint-size-limit-" });
    const { git, checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
    const originalObjects = (yield* git(["count-objects", "-v"])).stdout;
    const largeFile = path.join(cwd, "large.bin");
    yield* fs.writeFileString(largeFile, "");
    yield* fs.truncate(largeFile, 513 * 1024 * 1024);

    const result = yield* Effect.exit(driver.checkpoints.captureCheckpoint({ cwd, checkpointRef }));
    assert.strictEqual(result._tag, "Failure");
    if (result._tag === "Failure") {
      const error = Cause.findErrorOption(result.cause);
      assert.strictEqual(error._tag, "Some");
      if (error._tag === "Some") assert.match(error.value.message, /size limit/);
    }
    assert.isFalse(yield* driver.checkpoints.hasCheckpointRef({ cwd, checkpointRef }));
    assert.strictEqual((yield* git(["count-objects", "-v"])).stdout, originalObjects);
  }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

it.effect.each(["linux", "win32"] as const)(
  "GitVcsDriver flushes checkpoint objects and refs before publication (%s)",
  (platform) => {
    const observedArgs: ReadonlyArray<string>[] = [];

    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const liveProcess = yield* VcsProcess.VcsProcess;
      const driver = yield* GitVcsDriver.makeVcsDriverShape();
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-checkpoint-fsync-" });
      const { checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
      const captureDriver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: (input) => {
            observedArgs.push(input.args);
            return liveProcess.run(input);
          },
        }),
      );

      yield* captureDriver.checkpoints.captureCheckpoint({ cwd, checkpointRef });

      const writeCommands = ["add", "write-tree", "commit-tree", "update-ref"];
      const writes = observedArgs.filter((args) =>
        writeCommands.some((command) => args.includes(command)),
      );
      assert.strictEqual(writes.length, 4);
      for (const args of writes) {
        const command = args.findIndex((arg) => writeCommands.includes(arg));
        for (const setting of ["core.fsync=objects,reference", "core.fsyncMethod=fsync"]) {
          const index = args.indexOf(setting);
          assert.strictEqual(args[index - 1], "-c", args.join(" "));
          assert.isBelow(index, command);
        }
      }
      for (const args of writes) {
        const methods = args.filter((arg) => arg.startsWith("core.fsyncMethod="));
        assert.deepEqual(
          methods,
          platform === "linux"
            ? ["core.fsyncMethod=fsync"]
            : ["core.fsyncMethod=fsync", "core.fsyncMethod=batch"],
        );
      }
      assert.isTrue(writes.at(-1)?.includes("update-ref"));
      assert.isTrue(yield* driver.checkpoints.hasCheckpointRef({ cwd, checkpointRef }));
    }).pipe(
      Effect.scoped,
      Effect.provide(layerGitContract),
      Effect.provideService(HostProcess.Platform, platform),
    );
  },
);

it.effect("captures external and dangling symlinks without counting their targets", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const driver = yield* GitVcsDriver.makeVcsDriverShape();
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "scient-checkpoint-links-" });
    const cwd = path.join(parent, "repo");
    yield* fs.makeDirectory(cwd);
    const { git, checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
    yield* git(["config", "core.symlinks", "true"]);
    const target = path.join(parent, "large.bin");
    yield* fs.writeFileString(target, "");
    yield* fs.truncate(target, 513 * 1024 * 1024);
    for (const name of ["link-a", "link-b", "link-c"]) {
      yield* fs.symlink(target, path.join(cwd, name));
    }
    yield* fs.symlink("missing-target", path.join(cwd, "dangling"));
    const originalIndex = yield* fs.readFile(path.join(cwd, ".git", "index"));
    yield* driver.checkpoints.captureCheckpoint({ cwd, checkpointRef });
    expect((yield* git(["ls-tree", checkpointRef, "--", "link-a"])).stdout).toMatch(
      /^120000 blob /,
    );
    expect((yield* git(["show", `${checkpointRef}:link-a`])).stdout).toBe(target);
    expect((yield* git(["show", `${checkpointRef}:dangling`])).stdout).toBe("missing-target");
    expect(yield* fs.readFile(path.join(cwd, ".git", "index"))).toEqual(originalIndex);
  }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

it.effect(
  "bounds only paths staged from a nested workspace and resolves them from the repository root",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.makeVcsDriverShape();
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-checkpoint-subdir-" });
      const { git, checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
      const nested = path.join(cwd, "nested");
      yield* fs.makeDirectory(nested);
      yield* fs.writeFileString(path.join(nested, "small.txt"), "small");
      const outside = path.join(cwd, "outside.bin");
      yield* fs.writeFileString(outside, "");
      yield* fs.truncate(outside, 513 * 1024 * 1024);
      yield* driver.checkpoints.captureCheckpoint({ cwd: nested, checkpointRef });
      expect((yield* git(["show", `${checkpointRef}:nested/small.txt`])).stdout).toBe("small");
      expect((yield* git(["ls-tree", checkpointRef, "--", "outside.bin"])).stdout).toBe("");
      yield* fs.rename(outside, path.join(nested, "inside.bin"));
      const refusedRef = CheckpointRef.make("refs/t3/checkpoints/refused");
      const result = yield* Effect.result(
        driver.checkpoints.captureCheckpoint({ cwd: nested, checkpointRef: refusedRef }),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "VcsCheckpointUnavailableError", reason: "size-limit" },
      });
      expect(yield* driver.checkpoints.hasCheckpointRef({ cwd, checkpointRef: refusedRef })).toBe(
        false,
      );
    }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

it.effect("tolerates a changed file deleted between enumeration and metadata lookup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const liveProcess = yield* VcsProcess.VcsProcess;
    const driver = yield* GitVcsDriver.makeVcsDriverShape();
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-checkpoint-deletion-" });
    const { git, checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
    const vanished = path.join(cwd, "vanished.txt");
    yield* fs.writeFileString(vanished, "deleted during scan");
    const captureDriver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
      Effect.provideService(VcsProcess.VcsProcess, {
        run: (input) =>
          liveProcess
            .run(input)
            .pipe(
              Effect.tap(() =>
                input.args.includes("--porcelain=v1") ? fs.remove(vanished) : Effect.void,
              ),
            ),
      }),
    );
    yield* captureDriver.checkpoints.captureCheckpoint({ cwd, checkpointRef });
    expect((yield* git(["ls-tree", checkpointRef, "--", "vanished.txt"])).stdout).toBe("");
    expect((yield* git(["show", `${checkpointRef}:file.txt`])).stdout).toBe("unstaged\n");
  }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

it.effect(
  "captures complete streaming enumeration even when the diagnostic buffer is truncated",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const liveProcess = yield* VcsProcess.VcsProcess;
      const driver = yield* GitVcsDriver.makeVcsDriverShape();
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-checkpoint-path-limit-" });
      const { checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
      const captureDriver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: (input) =>
            liveProcess
              .run(input)
              .pipe(
                Effect.map((result) =>
                  input.args.includes("--porcelain=v1")
                    ? { ...result, stdoutTruncated: true }
                    : result,
                ),
              ),
        }),
      );
      yield* captureDriver.checkpoints.captureCheckpoint({ cwd, checkpointRef });
      expect(yield* driver.checkpoints.hasCheckpointRef({ cwd, checkpointRef })).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

it.effect("a submodule capture cut off keeps no earlier ref of that checkpoint", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    let blockCwd: string | undefined;
    const blocked = yield* Deferred.make<void>();
    const driver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
      Effect.provideService(
        VcsProcess.VcsProcess,
        VcsProcess.VcsProcess.of({
          run: (input) =>
            blockCwd !== undefined &&
            input.cwd === blockCwd &&
            input.operation === VcsProcess.CHECKPOINT_CAPTURE_OPERATION
              ? Deferred.succeed(blocked, undefined).pipe(Effect.andThen(Effect.never))
              : vcsProcess.run(input),
        }),
      ),
    );
    const git = (cwd: string, args: ReadonlyArray<string>) =>
      driver.execute({ operation: "test", cwd, args });
    const root = yield* makeSubmoduleTree(driver);
    const library = path.join(root, "library");
    const nested = path.join(library, "nested");
    const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/recaptured");
    yield* driver.checkpoints.captureCheckpoint({ cwd: root, checkpointRef });
    for (const cwd of [root, library, nested])
      assert.notStrictEqual((yield* git(cwd, ["for-each-ref", "refs/t3"])).stdout, "");

    yield* fileSystem.writeFileString(path.join(library, "file.txt"), "newer\n");
    blockCwd = library;
    const recapture = yield* driver.checkpoints
      .captureCheckpoint({ cwd: root, checkpointRef })
      .pipe(Effect.forkChild);
    yield* Deferred.await(blocked);
    yield* Fiber.interrupt(recapture);
    blockCwd = undefined;

    assert.notStrictEqual((yield* git(root, ["for-each-ref", "refs/t3"])).stdout, "");
    for (const cwd of [library, nested])
      assert.strictEqual((yield* git(cwd, ["for-each-ref", "refs/t3"])).stdout, "");
  }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);

// Streamed changed-path listing, including non-UTF-8 names.
it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "captures a changed file whose name is not valid UTF-8",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const driver = yield* GitVcsDriver.makeVcsDriverShape();
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-checkpoint-latin1-" });
      const { git, checkpointRef } = yield* makeCheckpointFixture(driver, cwd);
      // "café.txt" in Latin-1, as an extracted archive can leave it; Linux accepts
      // any bytes but "/" and NUL in a name, and Git lists them unquoted with -z.
      NodeFS.writeFileSync(
        Buffer.concat([Buffer.from(`${cwd}/caf`), Buffer.from([0xe9]), Buffer.from(".txt")]),
        "latin-1\n",
      );

      yield* driver.checkpoints.captureCheckpoint({ cwd, checkpointRef });
      assert.include(
        (yield* git(["ls-tree", "-r", "--name-only", checkpointRef])).stdout,
        '"caf\\351.txt"',
      );
    }).pipe(Effect.scoped, Effect.provide(layerGitContract)),
);
