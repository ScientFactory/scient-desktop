import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveCliCommand, resolveRootCliCommand } from "./invocation.ts";

// Scient resolves runnable commands from their arguments; these run what it resolves.
const nativePlatform = HostProcess.Platform.defaultValue();

it.layer(NodeServices.layer)("operational CLI commands", (it) => {
  const fixture = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped();
    const bin = path.join(root, "tools");
    const runtime = path.join(root, "private Node's location", "node");
    yield* fs.makeDirectory(bin);
    yield* fs.makeDirectory(path.dirname(runtime));
    yield* fs.symlink(process.execPath, runtime);
    for (const name of ["scient", "t3", "npx", "npm", "pnpm", "bunx"]) {
      yield* fs.writeFileString(path.join(bin, name), "#!/bin/sh\nexit 70\n", { mode: 0o755 });
    }
    // Emulate sudo's HOME/PATH reset without invoking root or changing a profile.
    yield* fs.writeFileString(
      path.join(bin, "sudo"),
      '#!/bin/sh\nHOME=/synthetic-root\nPATH="$SCIENT_TEST_ROOT_PATH"\nexport HOME PATH\nexec "$@"\n',
      { mode: 0o755 },
    );
    const run = (command: string) =>
      spawner.string(
        ChildProcess.make("/bin/sh", ["-c", command], {
          env: {
            PATH: bin,
            HOME: "/synthetic-user",
            SCIENT_TEST_ROOT_PATH: `${bin}:/usr/bin:/bin`,
          },
          extendEnv: false,
          stdin: "ignore",
        }),
      );
    return { fs, path, root, runtime, run };
  });

  it.effect.skipIf(nativePlatform === "win32")(
    "executes the running global or cached package with private Node and no CLI or npm on PATH",
    () =>
      Effect.gen(function* () {
        const { fs, path, root, runtime, run } = yield* fixture;
        const profile = path.join(root, "Scient profile's data");
        for (const relative of [
          "global/lib/node_modules/t3/dist/bin.mjs",
          "npm/_npx/hash/node_modules/t3/dist/bin.mjs",
          "pnpm/dlx/hash/node_modules/t3/dist/bin.mjs",
          ".bun/install/cache/t3/dist/bin.mjs",
        ]) {
          const entry = path.join(root, "entry's cache", relative);
          yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
          yield* fs.writeFileString(
            entry,
            "console.log(JSON.stringify({entry:process.argv[1],args:process.argv.slice(2),execArgv:process.execArgv,home:process.env.HOME}));",
          );
          const resolve = (args: ReadonlyArray<string>, asRoot = false) =>
            (asRoot ? resolveRootCliCommand(args) : resolveCliCommand(args)).pipe(
              Effect.provideService(HostProcess.ExecutablePath, runtime),
              Effect.provideService(HostProcess.Arguments, [runtime, entry]),
              Effect.provideService(HostProcess.Environment, {}),
              Effect.provideService(HostProcess.IsExecutable, false),
              Effect.provideService(HostProcess.Platform, "linux"),
            );
          const args = ["browser", "setup", "--base-dir", profile];
          const command = yield* resolve(args, true);
          expect(JSON.parse(yield* run(command))).toEqual({
            entry,
            args,
            execArgv: [],
            home: "/synthetic-root",
          });
          const userCommand = yield* resolve(["serve", "--base-dir", profile]);
          expect(JSON.parse(yield* run(userCommand))).toEqual({
            entry,
            args: ["serve", "--base-dir", profile],
            execArgv: [],
            home: "/synthetic-user",
          });
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(nativePlatform === "win32")(
    "executes canonical and legacy packaged launchers instead of an unrelated PATH command",
    () =>
      Effect.gen(function* () {
        const { fs, path, root, runtime, run } = yield* fixture;
        const args = ["browser", "setup", "--base-dir", path.join(root, "profile with spaces")];
        for (const name of ["scient", "t3"]) {
          const shim = path.join(root, "packaged app's bin", name);
          yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
          yield* fs.writeFileString(shim, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
          const command = yield* resolveRootCliCommand(args).pipe(
            Effect.provideService(HostProcess.ExecutablePath, runtime),
            Effect.provideService(HostProcess.Arguments, [runtime, "/not-the-packaged-entry.mjs"]),
            Effect.provideService(HostProcess.Environment, { T3CODE_CLI_PATH: shim }),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "linux"),
          );
          expect((yield* run(command)).trim().split("\n")).toEqual(args);
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(nativePlatform === "win32")(
    "falls back from a stale or unusable launcher and restores Electron Node mode under sudo",
    () =>
      Effect.gen(function* () {
        const { fs, path, root, runtime, run } = yield* fixture;
        const entry = path.join(root, "entry.mjs");
        yield* fs.writeFileString(
          entry,
          "console.log(JSON.stringify({args:process.argv.slice(2),nodeMode:process.env.ELECTRON_RUN_AS_NODE}));",
        );
        const nonExecutable = path.join(root, "not-executable");
        yield* fs.writeFileString(nonExecutable, "not a launcher", { mode: 0o644 });
        for (const shim of [path.join(root, "gone"), root, nonExecutable, "scient"]) {
          const command = yield* resolveRootCliCommand(["browser", "setup"]).pipe(
            Effect.provideService(HostProcess.ExecutablePath, runtime),
            Effect.provideService(HostProcess.Arguments, [runtime, entry]),
            Effect.provideService(HostProcess.Environment, {
              T3CODE_CLI_PATH: shim,
              ELECTRON_RUN_AS_NODE: "1",
            }),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "linux"),
          );
          expect(JSON.parse(yield* run(command))).toEqual({
            args: ["browser", "setup"],
            nodeMode: "1",
          });
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(nativePlatform === "win32")(
    "executes a standalone installation's own binary",
    () =>
      Effect.gen(function* () {
        const { fs, path, root, run } = yield* fixture;
        const executable = path.join(root, "standalone scient");
        yield* fs.writeFileString(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
        const command = yield* resolveRootCliCommand(["browser", "setup"]).pipe(
          Effect.provideService(HostProcess.ExecutablePath, executable),
          Effect.provideService(HostProcess.Arguments, [executable, "not-an-entry-script"]),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.Platform, "linux"),
        );
        expect((yield* run(command)).trim().split("\n")).toEqual(["browser", "setup"]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(nativePlatform !== "win32")(
    "executes direct and packaged commands through native PowerShell with quoted profile paths",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.makeTempDirectoryScoped();
        const entry = path.join(root, "Scient's cache 終", "entry.mjs");
        // Typographic single quotes also end a PowerShell string.
        const profile = path.join(root, "Scient's profile ’終‘");
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
        yield* fs.writeFileString(
          entry,
          "console.log(JSON.stringify({args:process.argv.slice(2),nodeMode:process.env.ELECTRON_RUN_AS_NODE}).replace(/[^\\x00-\\x7f]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));",
        );
        const shim = path.join(root, "Scient's launcher 終.cmd");
        yield* fs.writeFileString(
          shim,
          [
            "@echo off",
            "setlocal EnableExtensions DisableDelayedExpansion",
            `for /f "tokens=2 delims=:." %%c in ('chcp') do set "original_codepage=%%c"`,
            "chcp 65001 >nul",
            `set "ELECTRON_RUN_AS_NODE=1"`,
            `"${process.execPath}" "${entry}" %*`,
            `set "result=%ERRORLEVEL%"`,
            "chcp %original_codepage% >nul",
            "exit /b %result%",
            "",
          ].join("\r\n"),
        );
        const args = ["serve", "--base-dir", profile];
        for (const launcher of [undefined, shim]) {
          const command = yield* resolveCliCommand(args).pipe(
            Effect.provideService(HostProcess.ExecutablePath, process.execPath),
            Effect.provideService(HostProcess.Arguments, [process.execPath, entry]),
            Effect.provideService(HostProcess.Environment, {
              ELECTRON_RUN_AS_NODE: "1",
              ...(launcher ? { T3CODE_CLI_PATH: launcher } : {}),
            }),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "win32"),
          );
          const output = yield* spawner.string(
            ChildProcess.make("powershell.exe", [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              command,
            ]),
          );
          expect(JSON.parse(output)).toEqual({ args, nodeMode: "1" });
        }
      }).pipe(Effect.scoped),
  );
});
