// oxlint-disable effecttsgo/node-builtin-import -- kernel folders are host paths.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ExecutionProcessPort } from "@scientfactory/execution";
import {
  ManagedRuntimeMutationLockLostError,
  makeRuntimeFilesystem,
  tryAcquireManagedRuntimeMutationLock,
  type ManagedRuntimeMutationLock,
} from "@scientfactory/provider-runtime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import { privateKernelDirectory } from "./KernelSpecs.ts";
import { makePythonPrivateKernels } from "./PythonPrivateKernel.ts";

const kernels = (tryLock?: (lockPath: string) => Promise<ManagedRuntimeMutationLock | undefined>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const computeDir = yield* fileSystem.makeTempDirectoryScoped();
    let installs = 0;
    const processes: ExecutionProcessPort = {
      start: (request) =>
        Effect.gen(function* () {
          installs += 1;
          const target = request.args[request.args.indexOf("--target") + 1]!;
          yield* fileSystem.makeDirectory(`${target}/ipykernel`, { recursive: true });
          for (const file of ["__init__.py", "kernelapp.py"])
            yield* fileSystem.writeFileString(
              `${target}/ipykernel/${file}`,
              `# install ${String(installs)}`,
            );
          return { output: Stream.empty, exitCode: Effect.succeed(0), cancel: Effect.void };
        }).pipe(Effect.orDie),
    };
    const { ensure } = makePythonPrivateKernels({
      computeDir,
      processes,
      environment: {},
      uv: () => Promise.resolve("/uv"),
      ...(tryLock === undefined ? {} : { tryLock }),
    });
    return {
      fileSystem,
      directory: privateKernelDirectory(computeDir, "python", "/usr/bin/python3", "3.12.4"),
      ensure: Effect.forEach(
        [0, 1],
        () => ensure("/usr/bin/python3", "/usr/bin/python3", "3.12.4"),
        { concurrency: "unbounded" },
      ),
      installs: () => installs,
    };
  });

describe("Python private kernel", () => {
  it.live("installs once, reuses an intact kernel and replaces one whose files are gone", () =>
    Effect.gen(function* () {
      const { fileSystem, directory, ensure, installs } = yield* kernels();
      expect(yield* ensure).toEqual([directory, directory]);
      expect(installs()).toBe(1);

      yield* fileSystem.writeFileString(`${directory}/kept`, "intact");
      yield* ensure;
      expect(installs()).toBe(1);
      expect(yield* fileSystem.readFileString(`${directory}/kept`)).toBe("intact");

      yield* fileSystem.remove(`${directory}/ipykernel/kernelapp.py`);
      yield* ensure;
      expect(installs()).toBe(2);
      expect(yield* fileSystem.readFileString(`${directory}/ipykernel/kernelapp.py`)).toBe(
        "# install 2",
      );
      expect(yield* fileSystem.exists(`${directory}/kept`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Windows refuses to rename a folder while a file in it is open, as antivirus keeps the files
  // uv just wrote open for a moment. On Windows the first move fails and the retry succeeds.
  it.live("publishes a kernel once Windows lets go of the files uv just wrote", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const computeDir = yield* fileSystem.makeTempDirectoryScoped();
      let scanning: number | null = null;
      const finishScan = () => {
        if (scanning !== null) NodeFS.closeSync(scanning);
        scanning = null;
      };
      yield* Effect.addFinalizer(() => Effect.sync(finishScan));
      let retried = false;
      const { ensure } = makePythonPrivateKernels({
        computeDir,
        processes: {
          start: (request) =>
            Effect.sync(() => {
              const target = request.args[request.args.indexOf("--target") + 1]!;
              NodeFS.mkdirSync(NodePath.join(target, "ipykernel"), { recursive: true });
              for (const file of ["__init__.py", "kernelapp.py"])
                NodeFS.writeFileSync(NodePath.join(target, "ipykernel", file), "# kernel");
              scanning = NodeFS.openSync(NodePath.join(target, "ipykernel", "kernelapp.py"), "r");
              return { output: Stream.empty, exitCode: Effect.succeed(0), cancel: Effect.void };
            }),
        },
        environment: {},
        uv: () => Promise.resolve("/uv"),
        filesystem: makeRuntimeFilesystem({
          sleep: async () => {
            retried = true;
            finishScan();
          },
        }),
      });
      const directory = yield* ensure("/usr/bin/python3", "/usr/bin/python3", "3.12.4");
      expect(yield* fileSystem.readDirectory(NodePath.join(directory, "ipykernel"))).toHaveLength(
        2,
      );
      expect(retried).toBe(NodeProcess.platform === "win32");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("waits while another server publishes and keeps its kernel", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attempted = Promise.withResolvers<void>();
      let otherServerPublishing = true;
      const { directory, ensure, installs } = yield* kernels((lockPath) => {
        if (!otherServerPublishing) return tryAcquireManagedRuntimeMutationLock(lockPath);
        attempted.resolve();
        return Promise.resolve(undefined);
      });
      // What an interrupted earlier install left behind.
      yield* fileSystem.makeDirectory(`${directory}/ipykernel`, { recursive: true });
      const waiting = yield* Effect.forkChild(ensure);
      const first = yield* Effect.raceFirst(
        Effect.as(
          Effect.promise(() => attempted.promise),
          "waited",
        ),
        Effect.as(Fiber.await(waiting), "published"),
      );
      expect(first).toBe("waited");
      expect(yield* fileSystem.readDirectory(`${directory}/ipykernel`)).toEqual([]);

      for (const file of ["__init__.py", "kernelapp.py"])
        yield* fileSystem.writeFileString(`${directory}/ipykernel/${file}`, "# other server");
      otherServerPublishing = false;
      expect(yield* Fiber.join(waiting)).toEqual([directory, directory]);
      expect(installs()).toBe(1);
      expect(yield* fileSystem.readFileString(`${directory}/ipykernel/kernelapp.py`)).toBe(
        "# other server",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("moves nothing once another server has taken the lock over", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { directory, ensure } = yield* kernels(async (lockPath) => {
        const held = await tryAcquireManagedRuntimeMutationLock(lockPath);
        return (
          held && {
            signal: AbortSignal.abort(new ManagedRuntimeMutationLockLostError()),
            release: held.release,
          }
        );
      });
      yield* fileSystem.makeDirectory(`${directory}/ipykernel`, { recursive: true });
      yield* fileSystem.writeFileString(`${directory}/ipykernel/__init__.py`, "# other server");

      const failure = yield* Effect.flip(ensure);
      expect(failure.message).toContain("Another owner took over");
      expect(yield* fileSystem.readDirectory(`${directory}/ipykernel`)).toEqual(["__init__.py"]);
      expect(yield* fileSystem.readDirectory(NodePath.dirname(directory))).toEqual([
        NodePath.basename(directory),
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
