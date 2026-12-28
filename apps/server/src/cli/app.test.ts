// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture binds the same platform socket or named pipe as the CLI.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
// SCIENT-FORK: Scient's desktop identity names its home and dev state directory.
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
// SCIENT-FORK: the recovery-advice regression runs the advised commands.
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vite-plus/test";

import { runCliWith } from "../binCli.ts";

// Node reads this variable itself, so the test must set the real process environment.
const setProcessEnv = (name: string, value: string) => {
  const previous = process.env[name];
  process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
};

const runCli = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  runCliWith(args, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
      ),
    ),
  );

const pathExists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  );

async function startFakeDesktop(input: {
  readonly baseDir: string;
  // SCIENT-FORK: Scient names its dev state directory after its identity.
  readonly stateSubdirectory?: string;
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
}) {
  const target = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(input.baseDir, input.stateSubdirectory ?? "userdata"),
    platform: input.platform,
    tempDir: NodeOS.tmpdir(),
    userId: input.userId,
    joinPath: NodePath.join,
  });
  if (target.directory !== null) {
    await NodeFSP.mkdir(target.directory, { recursive: true, mode: 0o700 });
    await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  const received: DesktopAppActivationRequest[] = [];
  const server = NodeNet.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const request = JSON.parse(buffer.slice(0, newline)) as DesktopAppActivationRequest;
      received.push(request);
      const response = {
        version: 1,
        requestId: request.requestId,
        ok: true,
        projectId: "project-1",
        threadId: `thread-${received.length}`,
      };
      socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(target.address, resolve);
  });

  return {
    directory: target.directory,
    received,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (target.directory !== null) {
        await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    },
  };
}

const fakeDesktop = Effect.fn(function* (
  input: Omit<Parameters<typeof startFakeDesktop>[0], "platform" | "userId">,
) {
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  return yield* Effect.acquireRelease(
    Effect.promise(() => startFakeDesktop({ ...input, platform, userId })),
    (server) => Effect.promise(() => server.close()),
  );
});

const withTempDirectory = <A, E, R>(
  prefix: string,
  use: (root: string) => Effect.Effect<A, E, R>,
  tempDir = NodeOS.tmpdir(),
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(tempDir, prefix))),
    use,
    (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
  );

describe("t3 server command safety", () => {
  it.effect("rejects unknown command words without creating a home or project", () =>
    withTempDirectory("t3-cli-unknown-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, "home");
        for (const word of [
          "account",
          "login",
          "clients",
          "conenct",
          "package.json",
          "C:new-project",
        ]) {
          const error = yield* runCli([word, "--base-dir", baseDir]).pipe(
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.flip,
          );
          expect(String(error)).toContain(`Unknown command "${word}"`);
          expect(yield* pathExists(word)).toBe(word === "package.json");
          expect(yield* pathExists(baseDir)).toBe(false);
        }
      }),
    ),
  );

  // SCIENT-FORK:START — regression: 4e6a3772855 fix(cli): bind typo recovery advice to the running installation
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "prints runnable recovery commands for script, packaged, and standalone installations",
    () =>
      withTempDirectory("Scient CLI's recovery-", (root) =>
        Effect.gen(function* () {
          const runtime = NodePath.join(root, "private Node's location", "node");
          const entry = NodePath.join(root, "entry's cache", "bin.mjs");
          const launcher = NodePath.join(root, "Scient's launcher");
          const baseDir = NodePath.join(root, "profile");
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.dirname(runtime), { recursive: true });
            await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
            await NodeFSP.symlink(process.execPath, runtime);
            await NodeFSP.writeFile(entry, "console.log(JSON.stringify(process.argv.slice(2)));\n");
            await NodeFSP.writeFile(launcher, '#!/bin/sh\nprintf \'["%s"]\\n\' "$1"\n', {
              mode: 0o755,
            });
          });
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          for (const installation of ["script", "packaged", "standalone"] as const) {
            const error = yield* runCli(["conenct", "--base-dir", baseDir]).pipe(
              Effect.provideService(HostProcess.WorkingDirectory, root),
              Effect.provideService(HostProcess.Platform, "linux"),
              Effect.provideService(
                HostProcess.ExecutablePath,
                installation === "standalone" ? launcher : runtime,
              ),
              Effect.provideService(HostProcess.Arguments, [runtime, entry]),
              Effect.provideService(HostProcess.IsExecutable, installation === "standalone"),
              Effect.provideService(
                HostProcess.Environment,
                installation === "packaged" ? { T3CODE_CLI_PATH: launcher } : {},
              ),
              Effect.flip,
            );
            const advice =
              /Use "(.*)" for commands or an explicit path such as "(.*)" for a new directory\./.exec(
                String(error),
              );
            expect(advice).not.toBeNull();
            for (const [command, args] of [
              [advice![1]!, ["--help"]],
              [advice![2]!, ["./my-project"]],
            ] as const) {
              const output = yield* spawner.string(
                ChildProcess.make("/bin/sh", ["-c", command], {
                  cwd: root,
                  env: { PATH: "", HOME: root },
                  extendEnv: false,
                  stdin: "ignore",
                }),
              );
              expect(JSON.parse(output)).toEqual(args);
            }
            expect(yield* pathExists(baseDir)).toBe(false);
          }
        }).pipe(
          Effect.scoped,
          Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
  );
  // SCIENT-FORK:END
});

describe("t3 app", () => {
  it.live.each(["permissions", "owner", "symlink", "missing owner"] as const)(
    "rejects unsafe %s on the socket directory before sending",
    (unsafe) =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        if (platform === "win32") return;
        yield* withTempDirectory(
          "t3-app-unsafe-",
          (root) =>
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => setProcessEnv("TMPDIR", root)),
                (restore) => Effect.sync(restore),
              );
              // SCIENT-FORK: exercise the directory Scient actually checks.
              const baseDir = NodePath.join(root, SCIENT_DESKTOP_IDENTITY.baseDirName);
              const userId = yield* HostProcess.UserId;
              assert(userId !== undefined);
              const expectedUserId =
                unsafe === "missing owner" ? undefined : unsafe === "owner" ? userId + 1 : userId;
              const desktop = yield* fakeDesktop({ baseDir }).pipe(
                Effect.provideService(HostProcess.UserId, expectedUserId),
              );
              const directory = desktop.directory;
              assert(directory !== null);
              if (unsafe === "permissions") {
                yield* Effect.promise(() => NodeFSP.chmod(directory, 0o755));
              } else if (unsafe === "symlink") {
                const moved = NodePath.join(root, "moved");
                yield* Effect.promise(() => NodeFSP.rename(directory, moved));
                yield* Effect.promise(() => NodeFSP.symlink(moved, directory));
              }
              const result = yield* runCli(["app"]).pipe(
                Effect.provideService(HostProcess.HomeDirectory, root),
                Effect.provideService(HostProcess.UserId, expectedUserId),
                Effect.result,
              );
              expect(desktop.received).toEqual([]);
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: { _tag: "DesktopAppUnreachableError" },
              });
              // The directory problem keeps its cause in the report, not only "start the desktop app".
              assert(result._tag === "Failure");
              expect(CliError.getUserMessage(result.failure)).toBeUndefined();
            }).pipe(Effect.scoped),
          "/tmp",
        );
      }),
  );

  it.effect("uses T3CODE_HOME or --base-dir and sends the default or explicit path", () =>
    withTempDirectory("t3-app-command-test-", (root) =>
      Effect.gen(function* () {
        const baseDir = NodePath.join(root, "t3-home");
        const explicitPath = NodePath.join(root, "project");
        const platform = yield* HostProcess.Platform;
        const workingDirectory = yield* HostProcess.WorkingDirectory;
        const desktop = yield* fakeDesktop({ baseDir });

        yield* runCli(["app"], { SCIENT_NEXT_HOME: baseDir });
        yield* runCli(["app", explicitPath, "--base-dir", baseDir]);

        expect(desktop.received.map((request) => request.workspaceRoot)).toEqual([
          workingDirectory,
          explicitPath,
        ]);
        expect(desktop.received.every((request) => request.platform === platform)).toBe(true);
      }).pipe(Effect.scoped),
    ),
  );

  // SCIENT-FORK:START — the safety envelope never reaches T3's desktop through T3CODE_HOME.
  it.effect("ignores ambient T3 state inside the Scient safety envelope", () =>
    withTempDirectory("t3-app-safety-envelope-test-", (root) =>
      Effect.gen(function* () {
        const scientBaseDir = NodePath.join(root, SCIENT_DESKTOP_IDENTITY.baseDirName);
        const legacyBaseDir = NodePath.join(root, ".t3");
        const development = yield* fakeDesktop({
          baseDir: scientBaseDir,
          stateSubdirectory: SCIENT_DESKTOP_IDENTITY.developmentUserDataDirName,
        });
        const legacy = yield* fakeDesktop({ baseDir: legacyBaseDir });

        yield* runCli(["app"], { T3CODE_HOME: legacyBaseDir });

        expect(development.received).toHaveLength(1);
        expect(legacy.received).toHaveLength(0);
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, root), Effect.scoped),
    ),
  );
  // SCIENT-FORK:END
});
