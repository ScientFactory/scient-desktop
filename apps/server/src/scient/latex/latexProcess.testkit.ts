import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  ProcessRunner,
  ProcessSpawnError,
  type ProcessRunInput,
  type ProcessRunOutput,
} from "../../processRunner.ts";

/** A clean exit with the given stdout, or an explicit probe/command outcome. */
export const processOutput = (
  result: string | Partial<ProcessRunOutput> = {},
): ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
  ...(typeof result === "string" ? { stdout: result } : result),
});

export const spawnFailure = (command: string, argumentCount = 1) =>
  Effect.fail(new ProcessSpawnError({ command, argumentCount, cause: new Error("spawn ENOENT") }));

export const recordingRunner = Effect.fnUntraced(function* (
  respond: ProcessRunner["Service"]["run"],
) {
  const calls = yield* Ref.make<ReadonlyArray<ProcessRunInput>>([]);
  const layer = Layer.succeed(
    ProcessRunner,
    ProcessRunner.of({
      run: (input) =>
        Ref.update(calls, (previous) => [...previous, input]).pipe(Effect.andThen(respond(input))),
    }),
  );
  return { layer, calls };
});
