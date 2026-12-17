import * as FetchHttpClient from "effect/http/FetchHttpClient";
// @effect-diagnostics nodeBuiltinImport:off - CLI integration exercises Node HTTP and filesystem boundaries.

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import packageJson from "../package.json" with { type: "json" };
import { makeCli } from "./binCli.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./cloud/serviceProtocol.ts";

const CliRuntimeLayer = Layer.mergeAll(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  NetService.layer,
  FetchHttpClient.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
);
const noConnectCli = makeCli({ cloudEnabled: false });
// Building the command tree loads every subcommand, so a test builds it once per run.
const runCli = (args: ReadonlyArray<string>, command = makeCli()) =>
  Effect.flatMap(command, (cli) => Command.runWith(cli, { version: "0.0.0" })(args));

const captureStdout = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const result = yield* effect;
    const output =
      (yield* TestConsole.logLines).findLast((line): line is string => typeof line === "string") ??
      "";
    return { result, output };
  }).pipe(Effect.provide(Layer.mergeAll(CliRuntimeLayer, TestConsole.layer)));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("bin cli parsing", (it) => {
  it.effect("uses scient in root and nested help, version, and parser errors", () =>
    Effect.gen(function* () {
      for (const args of [["--help"], ["app", "--help"], ["browser", "--help"]]) {
        const { output } = yield* captureStdout(runCli(args));
        assert.include(output, "scient ");
        assert.notMatch(output, /\bt3 (?:<subcommand>|app|browser)\b/);
      }
      const { output } = yield* captureStdout(runCli(["--version"]));
      assert.include(output, "scient v0.0.0");
    }),
  );

  it.effect("exposes the background service lifecycle but not T3's standalone install", () =>
    Effect.gen(function* () {
      const registered = new Set(
        (yield* makeCli()).subcommands
          .flatMap((group) => group.commands)
          .map((command) => command.name),
      );
      for (const command of [
        "service",
        "up",
        "status",
        "update",
        "__service-preflight",
        "__service-launcher",
      ]) {
        assert.isTrue(registered.has(command), command);
      }
      const { output } = yield* captureStdout(runCli(["service", "--help"]));
      for (const subcommand of ["install", "status", "uninstall"]) {
        assert.match(output, new RegExp(`\\b${subcommand}\\b`), subcommand);
      }
      const connect = yield* captureStdout(
        runCli(["connect", "--help"], makeCli({ cloudEnabled: true })),
      );
      assert.include(connect.output, "Same as `scient up --connect`.");

      for (const command of ["install", "uninstall"]) {
        assert.isFalse(registered.has(command), command);
        // The root accepts a positional cwd, so an unknown name alone is a
        // directory argument. --help exercises parsing without starting a server.
        const help = yield* captureStdout(runCli([command, "--help"], noConnectCli));
        assert.include(help.output, "Run the Scient server.", command);
      }
    }),
  );

  it.effect("answers a staged update's service preflight as this Scient release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-service-preflight-" });
      const preflight = (launcherProtocol: number) =>
        captureStdout(
          runCli([
            "__service-preflight",
            "--database-path",
            path.join(baseDir, "statev2.sqlite"),
            "--launcher-protocol",
            String(launcherProtocol),
          ]),
        ).pipe(Effect.map(({ output }) => JSON.parse(output) as Record<string, unknown>));

      assert.deepEqual(yield* preflight(SERVICE_LAUNCHER_PROTOCOL), {
        status: "ready",
        version: packageJson.version,
        launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
      });
      const blocked = yield* preflight(0);
      assert.equal(blocked.status, "blocked");
      assert.include(String(blocked.reason), `Scient ${packageJson.version} requires protocol`);
    }).pipe(Effect.scoped),
  );
});
