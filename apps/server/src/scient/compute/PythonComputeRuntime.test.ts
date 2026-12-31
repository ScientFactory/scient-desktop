// oxlint-disable effecttsgo/node-builtin-import -- the layouts under test are paths.
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { SCIENT_COMPUTE_BRIDGES } from "../../../scripts/scientServerAssets.ts";
import { ExecutionProcessError, type ExecutionProcessPort } from "@scientfactory/execution";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { computeRuntimeProblem } from "../../telemetry/ComputeFailures.ts";
import {
  BRIDGE_SCRIPT_NAME,
  MAXIMUM_PROBE_STDOUT_BYTES,
  STAGED_BRIDGE_DIRECTORY,
  bridgePathCandidates,
  makeSpawnProbe,
  resolveBridgePath,
} from "./PythonComputeRuntime.ts";

interface ProbeScript {
  readonly stdout?: ReadonlyArray<string>;
  readonly stderr?: ReadonlyArray<string>;
  readonly exitCode?: number;
  /** Never exits, so the probe's own deadline is what ends it. */
  readonly silent?: boolean;
  /** How many starts never exit before one answers. */
  readonly silentStarts?: number;
  /** Exits, but leaves stdout held open, so end-of-file never arrives. */
  readonly outputNeverEnds?: boolean;
  readonly unstartable?: boolean;
  readonly cleanupFails?: boolean;
}

interface FakeProcesses {
  readonly port: ExecutionProcessPort;
  readonly requests: Effect.Effect<ReadonlyArray<Parameters<ExecutionProcessPort["start"]>[0]>>;
  readonly cancelled: Effect.Effect<number>;
}

const fakeProcesses = (script: ProbeScript): Effect.Effect<FakeProcesses> =>
  Effect.gen(function* () {
    const requestsRef = yield* Ref.make<
      ReadonlyArray<Parameters<ExecutionProcessPort["start"]>[0]>
    >([]);
    const cancelledRef = yield* Ref.make(0);
    const port: ExecutionProcessPort = {
      start: (request) =>
        Effect.gen(function* () {
          const { length: started } = yield* Ref.updateAndGet(requestsRef, (requests) => [
            ...requests,
            request,
          ]);
          if (script.unstartable === true) {
            return yield* new ExecutionProcessError({
              operation: "spawn",
              message: "No such file or directory.",
            });
          }
          const written = Stream.fromArray([
            ...(script.stdout ?? []).map((text) => ({ stream: "stdout" as const, text })),
            ...(script.stderr ?? []).map((text) => ({ stream: "stderr" as const, text })),
          ]);
          return {
            output:
              script.outputNeverEnds === true ? Stream.concat(written, Stream.never) : written,
            exitCode:
              script.silent === true || started <= (script.silentStarts ?? 0)
                ? Effect.never
                : Effect.succeed(script.exitCode ?? 0),
            cancel: Ref.update(cancelledRef, (count) => count + 1).pipe(
              Effect.andThen(
                script.cleanupFails
                  ? Effect.fail(
                      new ExecutionProcessError({
                        operation: "cancel",
                        message: "Cleanup unconfirmed.",
                      }),
                    )
                  : Effect.void,
              ),
            ),
          };
        }),
    };
    return {
      port,
      requests: Ref.get(requestsRef),
      cancelled: Ref.get(cancelledRef),
    };
  });

const probeFor = (script: ProbeScript, cwd = "/tmp") =>
  Effect.gen(function* () {
    const processes = yield* fakeProcesses(script);
    const probe = yield* makeSpawnProbe(processes.port, {
      environment: { PATH: "/usr/bin", PYTHONIOENCODING: "utf-8" },
      cwd,
    });
    return { ...processes, probe };
  });

describe("managed Python probe ownership", () => {
  it.effect("releases usage only after successful process-tree cleanup", () =>
    Effect.gen(function* () {
      const { probe, cancelled } = yield* probeFor({ stdout: ["ready"] });
      let releases = 0;
      const acquire = Effect.succeed(() => {
        releases += 1;
      });
      expect(yield* probe("/managed/python", acquire)).toBe("ready");
      expect(yield* cancelled).toBe(1);
      expect(releases).toBe(1);
    }),
  );

  it.effect("retains usage when process-tree cleanup is unconfirmed", () =>
    Effect.gen(function* () {
      const { probe, cancelled } = yield* probeFor({ stdout: ["ready"], cleanupFails: true });
      let releases = 0;
      yield* probe(
        "/managed/python",
        Effect.succeed(() => {
          releases += 1;
        }),
      );
      expect(yield* cancelled).toBe(1);
      expect(releases).toBe(0);
    }),
  );

  it.effect("releases usage when the process never started", () =>
    Effect.gen(function* () {
      const { probe, cancelled } = yield* probeFor({ unstartable: true });
      let releases = 0;
      yield* Effect.flip(
        probe(
          "/managed/python",
          Effect.succeed(() => {
            releases += 1;
          }),
        ),
      );
      expect(yield* cancelled).toBe(0);
      expect(releases).toBe(1);
    }),
  );

  it.effect("cancels a running probe before releasing usage on interruption", () =>
    Effect.gen(function* () {
      const { probe, cancelled } = yield* probeFor({ silent: true });
      const acquired = yield* Deferred.make<void>();
      let releases = 0;
      const acquire = Deferred.succeed(acquired, undefined).pipe(
        Effect.as(() => {
          releases += 1;
        }),
      );
      const running = yield* Effect.forkChild(probe("/managed/python", acquire));
      yield* Deferred.await(acquired);
      yield* Fiber.interrupt(running);
      expect(yield* cancelled).toBe(1);
      expect(releases).toBe(1);
    }),
  );
});

describe("python bridge location", () => {
  // regression: 908a782aac fix(compute): use physical paths for packaged runtimes
  it.each(["app.asar", "server.asar"])("uses physical bridge files beside %s", (archive) => {
    const directory = NodePath.join("/installed", archive, "apps/server/dist");
    expect(bridgePathCandidates(directory)).toEqual([
      NodePath.join(
        "/installed",
        `${archive}.unpacked`,
        "apps/server/dist/bridge",
        BRIDGE_SCRIPT_NAME,
      ),
      NodePath.join(
        "/installed",
        `${archive}.unpacked`,
        "apps/server/dist",
        STAGED_BRIDGE_DIRECTORY,
        BRIDGE_SCRIPT_NAME,
      ),
    ]);
    expect(
      bridgePathCandidates(
        directory.replace(`${archive}${NodePath.sep}`, `${archive}.unpacked${NodePath.sep}`),
      ),
    ).toEqual(bridgePathCandidates(directory));
  });

  // Build scripts duplicate the staged bridge path to avoid importing runtime dependencies. Guard
  // both constants together: the publish gate checks only its own spelling and could miss a broken
  // runtime lookup.
  it("agrees with the build about where a packaged bridge goes", () => {
    expect(SCIENT_COMPUTE_BRIDGES.map((bridge) => bridge.asset)).toContain(
      `dist/${STAGED_BRIDGE_DIRECTORY}/${BRIDGE_SCRIPT_NAME}`,
    );
  });

  it.effect("finds a staged bridge when there is no source tree to read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-compute-staged-",
      });
      const staged = NodePath.join(directory, STAGED_BRIDGE_DIRECTORY);
      yield* fileSystem.makeDirectory(staged, { recursive: true });
      yield* fileSystem.writeFileString(NodePath.join(staged, BRIDGE_SCRIPT_NAME), "");

      expect(yield* resolveBridgePath(directory)).toBe(NodePath.join(staged, BRIDGE_SCRIPT_NAME));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("python interpreter probe", () => {
  it.effect("runs isolated, in one place, with exactly the environment it was given", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* probeFor({ stdout: ["{}"] }, "/var/folders/tmp");
      yield* probe("/usr/bin/python3");

      const [request] = yield* requests;
      expect(request?.executable).toBe("/usr/bin/python3");
      expect(request?.args.slice(0, 2)).toEqual(["-I", "-c"]);
      expect(request?.cwd).toBe("/var/folders/tmp");
      // The launch policy is only a policy if the process layer is told not to
      // put back what the policy took out.
      expect(request?.extendEnv).toBe(false);
      expect(request?.environment).toEqual({ PATH: "/usr/bin", PYTHONIOENCODING: "utf-8" });
    }),
  );

  it.effect("stops reading once a leaked descendant is all that holds the pipe open", () =>
    Effect.gen(function* () {
      // The interpreter answered and exited; something it left behind still has
      // stdout, so end-of-file never comes. The answer is already in hand, and
      // waiting for a file that will not end would hold discovery open forever.
      const { probe } = yield* probeFor({
        stdout: ['{"version":"3.12.0"}\n'],
        outputNeverEnds: true,
      });

      const running = yield* Effect.forkChild(probe("/usr/bin/python3"));
      yield* TestClock.adjust("30 seconds");

      expect(yield* Fiber.join(running)).toBe('{"version":"3.12.0"}\n');
    }),
  );

  it.effect("stops an interpreter that never answers, rather than waiting on it", () =>
    Effect.gen(function* () {
      const { probe, requests, cancelled } = yield* probeFor({ silent: true });

      const running = yield* Effect.forkChild(probe("/usr/bin/python3"));
      yield* TestClock.adjust("60 seconds");
      const failure = yield* Effect.flip(Fiber.join(running));

      expect(failure.message).toContain("did not answer");
      expect(computeRuntimeProblem(failure)).toBe("probe-timeout");
      expect(yield* requests).toHaveLength(2);
      // Killed as a tree: an interpreter with nothing to say may still have
      // started something that does.
      expect(yield* cancelled).toBe(2);
    }),
  );

  it.effect("tries a silent interpreter once more, after stopping the first try", () =>
    Effect.gen(function* () {
      const { probe, requests, cancelled } = yield* probeFor({
        stdout: ["ready"],
        silentStarts: 1,
      });
      let held = 0;
      const acquire = Effect.sync(() => {
        held += 1;
        return () => {
          held -= 1;
        };
      });

      const running = yield* Effect.forkChild(probe("/managed/python", acquire));
      yield* TestClock.adjust("19 seconds");
      expect(yield* requests).toHaveLength(1);
      expect(yield* cancelled).toBe(0);
      yield* TestClock.adjust("1 second");

      expect(yield* Fiber.join(running)).toBe("ready");
      expect(yield* requests).toHaveLength(2);
      expect(held).toBe(0);
    }),
  );

  it.effect("does not try again beside a silent interpreter it could not stop", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* probeFor({ silent: true, cleanupFails: true });
      let releases = 0;
      const acquire = Effect.succeed(() => {
        releases += 1;
      });

      const running = yield* Effect.forkChild(probe("/managed/python", acquire));
      yield* TestClock.adjust("60 seconds");
      const failure = yield* Effect.flip(Fiber.join(running));

      expect(failure.message).toContain("could not be stopped");
      expect(computeRuntimeProblem(failure)).toBe("probe-timeout");
      expect(yield* requests).toHaveLength(1);
      expect(releases).toBe(0);
    }),
  );

  it.effect.each([
    ["an exit code", { exitCode: 1 }],
    ["a Python that cannot start", { unstartable: true }],
  ] as const)("does not try again after %s", ([, script]) =>
    Effect.gen(function* () {
      const { probe, requests } = yield* probeFor(script);
      yield* Effect.flip(probe("/usr/bin/python3"));
      expect(yield* requests).toHaveLength(1);
    }),
  );

  it.effect("stops a probe as soon as its stdout exceeds the aggregate limit", () =>
    Effect.gen(function* () {
      const { probe, cancelled } = yield* probeFor({
        stdout: ["x".repeat(MAXIMUM_PROBE_STDOUT_BYTES), "overflow"],
        silent: true,
      });

      const failure = yield* Effect.flip(probe("/project/.venv/bin/python"));

      expect(failure.message).toContain("probe output limit");
      expect(yield* cancelled).toBe(1);
    }),
  );
});
