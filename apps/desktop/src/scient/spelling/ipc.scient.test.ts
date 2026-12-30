import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as WindowsStartup from "../startupTiming/WindowsStartup.ts";
import { scheduleSuggestionWarmup } from "./ipc.ts";

it.effect.each([true, false])(
  "defers Windows dictionaries through a slow first window and hydration (connected: %s)",
  (connected) =>
    Effect.gen(function* () {
      const startup = yield* WindowsStartup.WindowsStartup;
      let loads = 0;
      yield* scheduleSuggestionWarmup(() => {
        loads++;
      });
      yield* startup.mark("backend-ready");
      yield* TestClock.adjust("1 minute");
      assert.equal(loads, 0);
      yield* startup.mark("window-shown");
      yield* TestClock.adjust("1 second");
      assert.equal(loads, 0);
      if (connected) yield* startup.mark("workspace-ready");
      yield* TestClock.adjust("1 second");
      assert.equal(loads, connected ? 1 : 0);
      yield* TestClock.adjust("1 minute");
      assert.equal(loads, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        WindowsStartup.layer(
          Tracer.make({ span: (input) => new Tracer.NativeSpan(input) }),
          Effect.succeed("launch"),
        ),
      ),
    ),
);
