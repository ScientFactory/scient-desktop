import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeRuntimeProbeCache } from "./RuntimeProbeCache.ts";

describe("runtime probe cache", () => {
  it.effect("does not let a probe begun before a refresh answer or fill it", () =>
    Effect.gen(function* () {
      const cache = makeRuntimeProbeCache<string>();
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const before = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(gate)),
        Effect.as("old"),
      );
      const stale = yield* cache.get("/py", before).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      cache.clear();
      expect(yield* cache.get("/py", Effect.succeed("new"))).toBe("new");
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(stale);
      expect(yield* cache.get("/py", Effect.succeed("probed again"))).toBe("new");
    }),
  );
});
