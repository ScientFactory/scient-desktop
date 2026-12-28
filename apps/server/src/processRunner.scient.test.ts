import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "./processRunner.ts";

// The awaited stdout consumer used by checkpoint enumeration.

function makeHandle(input: {
  readonly stdout?: string | Stream.Stream<Uint8Array>;
  readonly stderr?: string | Stream.Stream<Uint8Array>;
  readonly code?: number;
  readonly stdin?: ChildProcessSpawner.ChildProcessHandle["stdin"];
  readonly exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode>;
}) {
  const exitCode = input.exitCode ?? Effect.succeed(ChildProcessSpawner.ExitCode(input.code ?? 0));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: input.stdin ?? Sink.drain,
    stdout:
      typeof input.stdout === "string"
        ? Stream.encodeText(Stream.make(input.stdout))
        : (input.stdout ?? Stream.empty),
    stderr:
      typeof input.stderr === "string"
        ? Stream.encodeText(Stream.make(input.stderr))
        : (input.stderr ?? Stream.empty),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function makeSpawner(
  f: (
    command: unknown,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle, PlatformError.PlatformError>,
) {
  return ChildProcessSpawner.make((command) => f(command));
}

const runWith =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  (input: ProcessRunner.ProcessRunInput) =>
    Effect.service(ProcessRunner.ProcessRunner).pipe(
      Effect.flatMap((runner) =>
        runner.run({
          ...input,
        }),
      ),
      Effect.provide(
        ProcessRunner.layer.pipe(
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        ),
      ),
    );

describe("streamed stdout consumers", () => {
  it.effect("awaits each consumer before reading the next chunk", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let reads = 0;
      const spawner = makeSpawner(() =>
        Effect.succeed(
          makeHandle({
            stdout: Stream.make(new Uint8Array([1]), new Uint8Array([2])).pipe(
              Stream.tap(() =>
                Effect.sync(() => {
                  reads += 1;
                }),
              ),
            ),
          }),
        ),
      );
      let consumed = 0;
      const running = yield* runWith(spawner)({
        command: "fake",
        args: [],
        outputMode: "truncate",
        maxOutputBytes: 1,
        onStdoutChunkEffect: () =>
          Effect.gen(function* () {
            consumed += 1;
            if (consumed === 1) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
            }
          }),
      }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      expect(reads).toBe(1);
      yield* Deferred.succeed(release, undefined);
      const result = yield* Fiber.join(running);
      expect(reads).toBe(2);
      expect(consumed).toBe(2);
      expect(result.stdoutTruncated).toBe(true);
    }),
  );
});

it.live.each(
  (["failure", "cancellation"] as const).map((mode) => ({
    caseTitle: `reaps the native producer on stdout-consumer ${mode}`,
    mode,
  })),
)("$caseTitle", ({ mode }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<number>();
      const runner = yield* ProcessRunner.ProcessRunner;
      const command = process.execPath;
      const invocation = runner.run({
        command,
        args: ["-e", "process.stdout.write(String(process.pid));setInterval(()=>{},1000)"],
        timeout: "10 seconds",
        onStdoutChunkEffect: (chunk) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, Number(new TextDecoder().decode(chunk)));
            if (mode === "failure")
              return yield* new ProcessRunner.ProcessReadError({
                command,
                argumentCount: 2,
                stream: "stdout",
                cause: "injected consumer refusal",
              });
            return yield* Effect.never;
          }),
      });
      const running = yield* invocation.pipe(Effect.exit, Effect.forkChild);
      const pid = yield* Deferred.await(entered);
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      if (mode === "cancellation") yield* Fiber.interrupt(running);
      else {
        const result = yield* Fiber.join(running);
        expect(result._tag).toBe("Failure");
      }
      const alive = yield* Effect.sync(() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          return false;
        }
      });
      expect(alive).toBe(false);
    }).pipe(
      Effect.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))),
      Effect.timeout("12 seconds"),
    ),
  ),
);
