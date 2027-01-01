import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { makeOmpExecutableGate, OmpExecutableGate } from "../../provider/omp/OmpExecutableGate.ts";
import { runProviderPluginCommand, runScientAgentPluginCommand } from "./ProviderPluginCommand.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
describe("Scient Agent plugin process source gate", () => {
  it.effect("preserves structured stdout on nonzero exit only when the caller opts in", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const args = [
          "-e",
          'console.log(JSON.stringify({error:{kind:"signed-out"}}));process.exitCode=1',
        ];
        expect(
          (yield* runProviderPluginCommand(process.execPath, {}, root, args).pipe(Effect.result))
            ._tag,
        ).toBe("Failure");
        const output = yield* runProviderPluginCommand(process.execPath, {}, root, args, {
          acceptNonZeroExit: true,
        });
        expect(JSON.parse(output)).toEqual({ error: { kind: "signed-out" } });
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("overrides inherited sources only after identifying a supported runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const env = yield* HostProcess.Environment;
        const root = yield* fs.makeTempDirectoryScoped();
        const gate = yield* makeOmpExecutableGate();
        for (const [version, expected] of [
          ["0.1.2", ""],
          ["0.1.3", "claude-plugins,codex-plugins"],
        ] as const) {
          const executable = path.join(root, `agent-${version}`);
          const info = {
            product: "scient-agent",
            version,
            upstream: { name: "oh-my-pi", version: "18.3.1" },
            rpcProtocolVersions: [2],
          };
          yield* fs.writeFileString(
            executable,
            `#!${process.execPath}\nif(process.argv.includes('--runtime-info')) console.log(${encode(encode(info))}); else console.log(process.env.SCIENT_AGENT_ENABLE_SOURCES || '');\n`,
          );
          yield* fs.chmod(executable, 0o700);
          const output = yield* runScientAgentPluginCommand(
            executable,
            { PATH: env.PATH, SCIENT_AGENT_ENABLE_SOURCES: "untrusted" },
            root,
            ["plugin", "list", "--json"],
          ).pipe(Effect.provideService(OmpExecutableGate, gate));
          expect(output.trim()).toBe(expected);
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
