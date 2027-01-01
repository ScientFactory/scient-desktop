import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeDeleteUnusedReleases } from "./managedRelease.ts";

it.layer(NodeServices.layer)("native agent release cleanup", (it) => {
  it.effect.each(["darwin", "win32"] as const)(
    "keeps running and configured releases despite unrelated Node flags on %s",
    (platform) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "scient-agent-releases-" });
        const running = path.join(home, "running");
        const configured = path.join(home, "configured");
        const unused = path.join(home, "unused");
        for (const dir of [running, configured, unused]) yield* fs.makeDirectory(dir);
        const executable = path.join(running, "agy");
        const runner = ProcessRunner.ProcessRunner.of({
          run: ({ command, args }) => {
            // A process started via an alias only has the release path in its mapped executable.
            const stdout =
              platform === "darwin"
                ? command === "lsof"
                  ? `p42\nftxt\nn${executable}\n`
                  : "/usr/bin/node --inspect script.js\n/usr/local/bin/agy\n"
                : `C:\\bin\\node.exe --inspect script.js\nC:\\bin\\agy.exe\n${args.join(" ").includes("ExecutablePath") ? executable.toUpperCase() : ""}\n`;
            return Effect.succeed({
              stdout,
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            });
          },
        });
        const cleanup = yield* makeDeleteUnusedReleases.pipe(
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, { PATH: "" }),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(ProcessRunner.ProcessRunner, runner),
          Effect.provide(
            ServerSettings.layerTest({
              providerInstances: {
                [ProviderInstanceId.make("antigravity")]: {
                  driver: ProviderDriverKind.make("antigravity"),
                  config: { binaryPath: "~/configured/agy" },
                },
              },
            }),
          ),
        );
        const removed: Array<string> = [];
        yield* cleanup([running, configured, unused], (use) =>
          use((dir) =>
            Effect.sync(() => {
              removed.push(dir);
            }),
          ),
        );
        assert.deepEqual(removed, [unused]);
      }),
  );
});
