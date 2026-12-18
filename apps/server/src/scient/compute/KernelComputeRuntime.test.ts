// oxlint-disable effecttsgo/node-builtin-import -- Ark's setup writes its program through a promise; kernel paths are host paths.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ExecutionProcessPort } from "@scientfactory/execution";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import { ARK_VERSION, arkProgram } from "./ArkKernel.ts";
import { JULIA_KERNEL_LANGUAGE } from "./JuliaComputeRuntime.ts";
import {
  makeKernelRuntimeBinding,
  replaceDirectory,
  type KernelLanguage,
} from "./KernelComputeRuntime.ts";
import { R_KERNEL_LANGUAGE } from "./RComputeRuntime.ts";
import { RuntimeDiscoveryHostReference } from "./RuntimeDiscovery.ts";
import { fakeDiscoveryHost } from "./RuntimeDiscoveryTestHost.ts";

// Inventory never launches an installation.
const processes: ExecutionProcessPort = { start: () => Effect.die("inventory launched a process") };

const inventory = (
  language: KernelLanguage,
  platform: NodeJS.Platform,
  environment: Record<string, string>,
  host: ReturnType<typeof fakeDiscoveryHost>,
  configuredExecutable: string | null = null,
) =>
  Effect.gen(function* () {
    const binding = yield* makeKernelRuntimeBinding(language, {
      host: {
        bridgePath: "/bridge.py",
        mayHost: () => Effect.succeed(true),
        transport: () => ({ open: () => Effect.die("unused") }),
        executable: () => Effect.die("unused"),
      },
      computeDir: "/compute",
      processes,
      configuredExecutable: () => Effect.succeed(null),
    });
    const rows = yield* binding.adapter.listInstallations!({
      projectRoot: null,
      configuredExecutable,
    });
    return rows.map((row) => [row.executable, row.source, row.problem]);
  }).pipe(
    Effect.scoped,
    Effect.provideService(RuntimeDiscoveryHostReference, host),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provide(FileSystem.layerNoop({})),
  );

describe("kernel language inventory", () => {
  it.effect("finds per-user Windows R and every PATH match without launching", () =>
    Effect.gen(function* () {
      const local = "C:\\Users\\ada\\AppData\\Local";
      expect(
        yield* inventory(
          R_KERNEL_LANGUAGE,
          "win32",
          {
            Path: "C:\\Tools\\R\\bin;D:\\R\\bin",
            LOCALAPPDATA: local,
            ProgramFiles: "C:\\Program Files",
          },
          fakeDiscoveryHost({
            separator: "\\",
            files: [
              "C:\\Tools\\R\\bin\\R.exe",
              "D:\\R\\bin\\R.exe",
              `${local}\\Programs\\R\\R-4.4.1\\bin\\R.exe`,
              "C:\\Program Files\\R\\R-4.3.2\\bin\\R.exe",
            ],
          }),
        ),
      ).toEqual([
        ["C:\\Tools\\R\\bin\\R.exe", "path", null],
        ["D:\\R\\bin\\R.exe", "path", null],
        ["C:\\Program Files\\R\\R-4.3.2\\bin\\R.exe", "conventional", null],
        [`${local}\\Programs\\R\\R-4.4.1\\bin\\R.exe`, "conventional", null],
      ]);
    }),
  );

  it.effect("keeps a missing chosen Julia visible ahead of the installations found", () =>
    Effect.gen(function* () {
      expect(
        yield* inventory(
          JULIA_KERNEL_LANGUAGE,
          "darwin",
          { HOME: "/Users/ada", PATH: "/usr/bin" },
          fakeDiscoveryHost({
            files: ["/Users/ada/Applications/Julia-1.11.app/Contents/Resources/julia/bin/julia"],
          }),
          "/old/julia",
        ),
      ).toEqual([
        ["/old/julia", "configured", expect.stringContaining("not found")],
        [
          "/Users/ada/Applications/Julia-1.11.app/Contents/Resources/julia/bin/julia",
          "conventional",
          null,
        ],
      ]);
    }),
  );
});

describe("trusting a private kernel only while its files are there", () => {
  const reinstallsOnlyWithoutPayload = (input: {
    readonly executable: string;
    readonly probe: string;
    readonly language: (installed: () => void) => KernelLanguage;
    /** The setup process, for a language whose setup runs one. */
    readonly setup?: (
      fileSystem: FileSystem.FileSystem,
      environment: Readonly<Record<string, string>>,
    ) => Effect.Effect<string>;
    /** Each is removed alone, with the marker kept. */
    readonly payload: (privateDirectory: string) => ReadonlyArray<string>;
    readonly launchesFrom: (argv: ReadonlyArray<string>, privateDirectory: string) => boolean;
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const computeDir = yield* fileSystem.makeTempDirectoryScoped();
      let installs = 0;
      const output = (text: string) => ({
        output: Stream.make({ stream: "stdout" as const, text }),
        exitCode: Effect.succeed(0),
        cancel: Effect.void,
      });
      const binding = yield* makeKernelRuntimeBinding(
        input.language(() => (installs += 1)),
        {
          host: {
            bridgePath: "/bridge.py",
            mayHost: () => Effect.succeed(true),
            transport: () => ({ open: () => Effect.die("unused") }),
            executable: () => Effect.succeed("/managed/python"),
          },
          computeDir,
          processes: {
            start: (request) =>
              Effect.gen(function* () {
                if (request.args.some((arg) => arg.includes("scient-probe")))
                  return output(`scient-probe\t${input.probe}\n`);
                if (input.setup === undefined) return yield* Effect.die("no setup process");
                installs += 1;
                return output(yield* input.setup(fileSystem, request.environment));
              }),
          },
          configuredExecutable: () => Effect.succeed(null),
        },
      );
      const [profile] = yield* binding.adapter.discover({
        projectRoot: null,
        configuredExecutable: null,
      });
      expect(profile?.executable).toBe(input.executable);
      const prepare = Effect.forEach(
        [0, 1],
        () =>
          binding.adapter.prepareLaunch({ profile: profile!, cwd: computeDir, environment: {} }),
        { concurrency: "unbounded" },
      );

      const plans = yield* prepare;
      expect(installs).toBe(1);
      const kernels = NodePath.join(computeDir, "kernels", profile!.languageId);
      const directory = NodePath.join(kernels, (yield* fileSystem.readDirectory(kernels)).join());
      for (const plan of plans) expect(input.launchesFrom(plan.kernel!.argv, directory)).toBe(true);

      yield* fileSystem.writeFileString(`${directory}/kept`, "intact");
      yield* prepare;
      expect(installs).toBe(1);
      expect(yield* fileSystem.readFileString(`${directory}/kept`)).toBe("intact");

      for (const [index, file] of input.payload(directory).entries()) {
        yield* fileSystem.writeFileString(`${directory}/kept`, "intact");
        yield* fileSystem.remove(file);
        expect(yield* fileSystem.exists(`${directory}/scient-kernel.json`)).toBe(true);
        yield* prepare;
        expect(installs, file).toBe(index + 2);
        expect(yield* fileSystem.exists(file)).toBe(true);
        expect(yield* fileSystem.exists(`${directory}/kept`)).toBe(false);
      }
    }).pipe(
      Effect.scoped,
      Effect.provideService(
        RuntimeDiscoveryHostReference,
        fakeDiscoveryHost({ files: [input.executable] }),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: "/usr/bin", HOME: "/home/ada" }),
      Effect.provide(NodeServices.layer),
    );

  it.live("adds Ark again when its program is gone", () =>
    reinstallsOnlyWithoutPayload({
      executable: "/usr/bin/R",
      probe: "4.4.1\taarch64\t/usr/lib/R\t",
      language: (installed) => ({
        ...R_KERNEL_LANGUAGE,
        setup: {
          version: ARK_VERSION,
          add: async ({ directory, platform }) => {
            installed();
            await NodeFSP.mkdir(`${directory}/ark`, { recursive: true });
            await NodeFSP.writeFile(arkProgram(directory, platform), "ark");
          },
        },
      }),
      payload: (directory) => [arkProgram(directory, "linux")],
      launchesFrom: (argv, directory) => argv[0] === arkProgram(directory, "linux"),
    }),
  );

  it.live("adds IJulia again when its source or manifest is gone", () =>
    reinstallsOnlyWithoutPayload({
      executable: "/usr/bin/julia",
      probe: "1.11.2\taarch64\t/usr/bin\t",
      language: () => JULIA_KERNEL_LANGUAGE,
      setup: (fileSystem, environment) =>
        Effect.gen(function* () {
          const source = `${environment.JULIA_DEPOT_PATH}/packages/IJulia/Vbe1m/src`;
          yield* fileSystem.makeDirectory(source, { recursive: true });
          yield* fileSystem.writeFileString(`${source}/IJulia.jl`, "module IJulia end");
          yield* fileSystem.makeDirectory(environment.JULIA_PROJECT!, { recursive: true });
          yield* fileSystem.writeFileString(
            `${environment.JULIA_PROJECT}/Project.toml`,
            '[deps]\nIJulia = "7073ff75-c697-5162-941a-fcdaad2a7d2a"\n',
          );
          yield* fileSystem.writeFileString(
            `${environment.JULIA_PROJECT}/Manifest.toml`,
            '[[deps.IJulia]]\ngit-tree-sha1 = "ad1fd5c4c4e8b11d5b4e1d5c4c4e8b11d5b4e1d5"\n',
          );
          return "\n1.26.0\n";
        }).pipe(Effect.orDie),
      payload: (directory) => [
        NodePath.join(directory, "depot", "packages", "IJulia", "Vbe1m", "src", "IJulia.jl"),
        NodePath.join(directory, "environment", "Manifest.toml"),
      ],
      launchesFrom: (argv, directory) => argv.includes(NodePath.join(directory, "environment")),
    }),
  );
});

describe("replacing a private kernel", () => {
  const installed = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const parent = yield* fileSystem.makeTempDirectoryScoped();
    const directory = `${parent}/kernel`;
    yield* fileSystem.makeDirectory(directory);
    yield* fileSystem.writeFileString(`${directory}/working`, "yes");
    return { fileSystem, parent, directory };
  });

  it.live("puts the working kernel back when a repair is cancelled", () =>
    Effect.gen(function* () {
      const { fileSystem, parent, directory } = yield* installed;
      const filling = yield* Deferred.make<void>();
      const repair = yield* replaceDirectory(
        fileSystem,
        directory,
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(directory);
          yield* fileSystem.writeFileString(`${directory}/partial`, "no");
          yield* Deferred.succeed(filling, undefined);
          return yield* Effect.never;
        }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(filling);
      yield* Fiber.interrupt(repair);
      expect(yield* fileSystem.readDirectory(directory)).toEqual(["working"]);
      expect(yield* fileSystem.readDirectory(parent)).toEqual(["kernel"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("puts the working kernel back when a repair fails, and keeps a finished one", () =>
    Effect.gen(function* () {
      const { fileSystem, parent, directory } = yield* installed;
      const failed = yield* replaceDirectory(fileSystem, directory, Effect.fail("failed")).pipe(
        Effect.flip,
      );
      expect(failed).toBe("failed");
      expect(yield* fileSystem.readDirectory(directory)).toEqual(["working"]);
      yield* replaceDirectory(
        fileSystem,
        directory,
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(directory);
          yield* fileSystem.writeFileString(`${directory}/new`, "yes");
        }),
      );
      expect(yield* fileSystem.readDirectory(directory)).toEqual(["new"]);
      expect(yield* fileSystem.readDirectory(parent)).toEqual(["kernel"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
