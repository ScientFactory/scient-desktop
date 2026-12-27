import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ExecutionProcess } from "../execution/LocalExecutionProcess.ts";
import { makeLatexArtworkRaster } from "./latexArtworkRaster.ts";

it.effect(
  "bounds a successful process whose output stream never closes and releases its owner",
  () =>
    Effect.gen(function* () {
      let canceled = 0;
      const started = yield* Deferred.make<void>();
      const process = Layer.succeed(
        ExecutionProcess,
        ExecutionProcess.of({
          start: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.as({
                exitCode: Effect.succeed(0),
                output: Stream.never,
                cancel: Effect.sync(() => {
                  canceled++;
                }),
              }),
            ),
        }),
      );
      const renderer = makeLatexArtworkRaster.pipe(
        Effect.provide(
          Layer.mergeAll(
            process,
            Layer.succeed(SpawnExecutableResolution, () => "/synthetic/native-tool"),
            NodeServices.layer,
          ),
        ),
      );
      const rendering = yield* renderer.pipe(
        Effect.flatMap((render) =>
          render({
            pdfPath: "/synthetic/picture.pdf",
            pngPrefix: "/synthetic/pixels",
            cwd: "/synthetic",
            environment: {},
            ratio: 2,
            onRetirementFailure: Effect.die("The fixture process must prove retirement."),
          }),
        ),
        Effect.timeoutOption("4 seconds"),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust("4 seconds");
      const result = yield* Fiber.join(rendering);
      expect(Option.isSome(result)).toBe(true);
      expect(Option.getOrThrow(result)).toBeNull();
      expect(canceled).toBe(1);
    }),
);
