import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import {
  ensurePinnedRuntimeInstalled,
  isPackageInstallFailure,
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  prunePinnedRuntimes,
  runningExecutables,
} from "./pinnedRuntime.ts";

const missing = (path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "readFile",
    pathOrDescriptor: path,
  });

/** What process 7 does after the first pass met it with only its executable readable. */
type Next =
  | "exits"
  | "stays unreadable"
  | "loses its executable, threads running on"
  | "reads, running 1.0.0"
  | "exits, as does process 5, which ran 1.0.0 in the first pass";

/**
 * The real file system, with a Linux `/proc` of a readable process 1 and a process 7 whose
 * executable reads but whose arguments do not, on the first pass over `/proc`; for one case
 * also a readable process 5.
 */
const withProc = (real: FileSystem.FileSystem, next: Next, runtime: string) => {
  let pass = 0;
  const unreadable = () => pass === 1 || next !== "reads, running 1.0.0";
  return FileSystem.FileSystem.of({
    ...real,
    readDirectory: (path, options) => {
      if (path !== "/proc") return real.readDirectory(path, options);
      pass += 1;
      if (next.startsWith("exits")) {
        if (pass > 1) return Effect.succeed(["1", "self"]);
        if (next !== "exits") return Effect.succeed(["1", "self", "5", "7"]);
      }
      return Effect.succeed(["1", "self", "7"]);
    },
    readLink: (path) => {
      if (path === "/proc/1/exe") return Effect.succeed("/usr/lib/systemd/systemd");
      if (path === "/proc/1/cwd" || path === "/proc/5/cwd") return Effect.succeed("/");
      if (path === "/proc/5/exe") return Effect.succeed("/usr/bin/node");
      if (path === "/proc/7/cwd") return Effect.succeed("/");
      if (path === "/proc/7/exe") {
        return pass > 1 && next === "loses its executable, threads running on"
          ? Effect.fail(missing(path))
          : Effect.succeed("/usr/bin/node");
      }
      return real.readLink(path);
    },
    readFileString: (path, encoding) => {
      if (path === "/proc/1/cmdline") return Effect.succeed("/usr/lib/systemd/systemd\0");
      if (path === "/proc/5/cmdline") return Effect.succeed(`node\0${runtime}\0`);
      if (path === "/proc/7/cmdline") {
        return unreadable() ? Effect.fail(missing(path)) : Effect.succeed(`node\0${runtime}\0`);
      }
      return real.readFileString(path, encoding);
    },
  });
};

it.layer(NodeServices.layer)("prunePinnedRuntimes on Linux", (it) => {
  const prune = (next: Next) =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* real.makeTempDirectoryScoped({ prefix: "t3-pinned-proc-" });
      yield* TestClock.setTime(Duration.toMillis(Duration.days(1)));
      for (const version of ["1.0.0", "1.1.0"]) {
        const directory = path.join(baseDir, "runtime", "versions", version);
        yield* real.makeDirectory(directory, { recursive: true });
        yield* real.writeFileString(path.join(directory, "t3"), "");
        const sentinel = path.join(directory, ".install-complete");
        yield* real.writeFileString(sentinel, `${version}\n`);
        yield* real.utimes(sentinel, 0, 0);
      }
      const runtime = path.join(baseDir, "runtime", "versions", "1.0.0", "t3");
      const removed = yield* prunePinnedRuntimes({ baseDir, keep: ["2.0.0"] }).pipe(
        Effect.provideService(FileSystem.FileSystem, withProc(real, next, runtime)),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, { T3CODE_INSTALL_BIN_DIR: baseDir }),
        Effect.provide(ProcessRunner.layer),
      );
      return removed.toSorted();
    });

  it.effect("still prunes when a process exits while the process list is read", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* prune("exits"), ["1.0.0", "1.1.0"]);
    }),
  );

  it.effect("keeps the runtime a process runs once a second pass reads it", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* prune("reads, running 1.0.0"), ["1.1.0"]);
    }),
  );

  it.effect("keeps a runtime an earlier pass found in use", () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* prune("exits, as does process 5, which ran 1.0.0 in the first pass"),
        ["1.1.0"],
      );
    }),
  );

  it.effect("can still identify a native executable when its arguments are unreadable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const binaries = yield* runningExecutables().pipe(
        Effect.provideService(FileSystem.FileSystem, withProc(fs, "stays unreadable", "")),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(ProcessRunner.layer),
      );
      assert.include(Option.getOrThrow(binaries), "/usr/bin/node");
    }),
  );

  it.effect("prunes nothing while a running process cannot be read", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* prune("stays unreadable"), []);
      // Its main thread gone, its executable no longer reads, but it is still listed.
      assert.deepEqual(yield* prune("loses its executable, threads running on"), []);
    }),
  );
});

// Scient installs the runtime as an npm package, not a release archive.
const decodeUnknownJsonString = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const successfulRunner = (fs: FileSystem.FileSystem, path: Path.Path) =>
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        const prefixIndex = input.args.indexOf("--prefix");
        const stagingDir = input.args[prefixIndex + 1];
        if (stagingDir === undefined) return yield* Effect.die("missing npm --prefix");
        const installPolicy = decodeUnknownJsonString(
          yield* fs.readFileString(path.join(stagingDir, "package.json")).pipe(Effect.orDie),
        ) as { readonly allowScripts?: Record<string, boolean> };
        assert.deepEqual(installPolicy.allowScripts, {
          "node-pty@1.1.0": true,
          "msgpackr-extract@3.0.4": true,
        });
        const entry = path.join(stagingDir, "node_modules", "t3", "dist", "bin.mjs");
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true }).pipe(Effect.orDie);
        yield* fs.writeFileString(entry, "export {};\n").pipe(Effect.orDie);
        return {
          stdout: "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });

it.layer(NodeServices.layer)("ensurePinnedRuntimeInstalled (Scient npm install)", (it) => {
  it.effect("installs through pnpm when its Node runtime has no npm executable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-pnpm-" });
      const commands: Array<ProcessRunner.ProcessRunInput> = [];
      const install = successfulRunner(fs, path);
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version: "1.2.3",
        fs,
        path,
        runner: ProcessRunner.ProcessRunner.of({
          run: (input) => {
            commands.push(input);
            return input.command === "npm"
              ? Effect.fail(
                  new ProcessRunner.ProcessSpawnError({
                    command: "npm",
                    argumentCount: input.args.length,
                    cause: PlatformError.systemError({
                      _tag: "NotFound",
                      module: "ChildProcess",
                      method: "spawn",
                    }),
                  }),
                )
              : install.run(input);
          },
        }),
        validate: (staging) =>
          fs.exists(staging.entryPath).pipe(
            Effect.flatMap((exists) => (exists ? Effect.void : Effect.die("missing runtime"))),
            Effect.orDie,
          ),
      });
      assert.deepEqual(
        commands.map((command) => command.command),
        ["npm", "pnpm"],
      );
      assert.deepEqual(commands[1]!.args, ["--package=npm@11", "dlx", "npm", ...commands[0]!.args]);
      assert.equal(yield* fs.readFileString(paths.sentinelPath), "1.2.3\n");
    }),
  );

  it.effect("does not try a different installer for npm permission failures", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-permission-" });
      const commands: string[] = [];
      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version: "1.2.3",
        fs,
        path,
        runner: ProcessRunner.ProcessRunner.of({
          run: (input) => {
            commands.push(input.command);
            return Effect.fail(
              new ProcessRunner.ProcessSpawnError({
                command: input.command,
                argumentCount: input.args.length,
                cause: PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "ChildProcess",
                  method: "spawn",
                }),
              }),
            );
          },
        }),
        validate: () => Effect.die("must not validate a failed install"),
      }).pipe(Effect.flip);
      assert.deepEqual(commands, ["npm"]);
    }),
  );

  it.effect("validates a staging tree before atomically publishing it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-test-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, "1.2.3");
      let validatedDirectory = "";

      const installed = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version: "1.2.3",
        fs,
        path,
        runner: successfulRunner(fs, path),
        validate: (staging) =>
          Effect.gen(function* () {
            validatedDirectory = staging.versionDir;
            assert.isFalse(yield* fs.exists(finalPaths.versionDir));
            assert.isTrue(yield* fs.exists(staging.entryPath));
          }).pipe(Effect.orDie),
      });

      assert.notEqual(validatedDirectory, finalPaths.versionDir);
      assert.deepEqual(installed, finalPaths);
      assert.isTrue(yield* fs.exists(finalPaths.entryPath));
      assert.equal(yield* fs.readFileString(finalPaths.sentinelPath), "1.2.3\n");
    }),
  );

  it.effect("removes staging and leaves no final runtime when validation fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-test-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, "1.2.3");

      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version: "1.2.3",
        fs,
        path,
        runner: successfulRunner(fs, path),
        validate: () =>
          Effect.fail(new PinnedRuntimeInstallError({ step: "validating the staged runtime" })),
      }).pipe(Effect.flip);

      assert.isFalse(yield* fs.exists(finalPaths.versionDir));
      assert.deepEqual(
        (yield* fs.readDirectory(path.dirname(finalPaths.versionDir))).filter((entry) =>
          entry.startsWith(".staging-"),
        ),
        [],
      );
    }),
  );

  it.effect("replaces an incomplete pinned runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-repair-" });
      const finalPaths = pinnedRuntimePaths(path, baseDir, "1.2.3");
      yield* fs.makeDirectory(finalPaths.versionDir, { recursive: true });
      yield* fs.writeFileString(path.join(finalPaths.versionDir, "partial"), "incomplete\n");

      yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version: "1.2.3",
        fs,
        path,
        runner: successfulRunner(fs, path),
        validate: () => Effect.void,
      });

      assert.isFalse(yield* fs.exists(path.join(finalPaths.versionDir, "partial")));
      assert.isTrue(yield* fs.exists(finalPaths.entryPath));
    }),
  );

  it.effect("installs the server package from a policy mirror laid out as a release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-runtime-mirror-" });
      const installs: Array<ReadonlyArray<string>> = [];
      const install = successfulRunner(fs, path);
      const runner = (code: number) =>
        ProcessRunner.ProcessRunner.of({
          run: (input) => {
            installs.push(input.args);
            return code === 0
              ? install.run(input)
              : Effect.succeed({
                  stdout: "",
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(code),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                });
          },
        });
      const ensure = (code: number) =>
        ensurePinnedRuntimeInstalled({
          baseDir,
          version: "1.2.3",
          fs,
          path,
          // A signed mirror URL keeps its query on the file it serves.
          releaseBaseUrl: "https://updates.example.com/scient/?token=abc",
          runner: runner(code),
          validate: () => Effect.void,
        });

      assert.isTrue(isPackageInstallFailure(yield* ensure(1).pipe(Effect.flip)));
      yield* ensure(0);
      assert.deepEqual(
        installs.map((args) => args.at(-1)),
        [
          "https://updates.example.com/scient/v1.2.3/scient-server-1.2.3.tgz?token=abc",
          "https://updates.example.com/scient/v1.2.3/scient-server-1.2.3.tgz?token=abc",
        ],
      );
    }),
  );
});
